"""Exercise the real MES workflow against the isolated PostgreSQL question fixtures."""
import json
from datetime import datetime
from unittest.mock import Mock
from test_embedding_parameters import save

import pytest
from langchain_core.messages import AIMessageChunk
from sqlmodel import Session, select
from test_embedding_parameters_integration import knowledge_environment, pytestmark  # noqa: F401
import test_table_parameters_integration as questions
from test_table_parameters_integration import table_environment  # noqa: F401

from apps.agent.workflow import MESQuestionService
from apps.chat.models.chat_model import ChatFinishStep, ChatLog, ChatRecord


@pytest.mark.parametrize("keywords,mode", [(False,"query"), (True,"query"), (True,"table"),
                                           (False,"quick"), (False,"chart"), (False,"empty")])
def test_fixed_mes_prompt_and_execution(table_environment, monkeypatch, keywords, mode):
    class FixedTime(datetime):
        @classmethod
        def now(cls, tz=None):
            return cls(2026, 1, 15, 12, 30, tzinfo=tz)

    # Make the <current-time> supplied to SQL generation identical across revisions.
    monkeypatch.setattr("apps.chat.task.llm.datetime", FixedTime)
    database, client, ds_id = table_environment
    questions.configure(client, enabled=False, table_enabled=True, keyword_enabled=keywords, table_count=3)
    monkeypatch.setattr(questions, "LLMService", MESQuestionService)
    quick = mode == "quick"
    if quick:
        assert save(client, [{"pkey": "workflow."+key, "pval":False}
                             for key in ("completion","terms","reports","examples","history")]).status_code == 200
    if mode == "chart":
        assert save(client, [{"pkey":"workflow.auto_chart", "pval":True}]).status_code == 200
    service = questions.task(database, ds_id, question="sales_alpha")
    service.trace_steps = True
    service.chunk_list = []
    requests = []
    sql = "SELECT id FROM sales_alpha"

    if mode == "table":
        # A later save must not change a question already in progress.
        assert save(client, [{"pkey":"workflow.auto_chart", "pval": True}]).status_code == 200

    def stream(messages, **options):
        requests.append([(m.type, m.content) for m in messages])
        if not quick and len(requests) == 1:
            answer = json.dumps({"question": "sales by region"})
        elif keywords and len(requests) == 2:
            answer = "sales"
        else:
            if mode == "chart" and len(requests) == 3:
                answer = json.dumps({"type":"line", "title":"图表标题", "axis":{"x":{"value":"id","name":"测试"}}})
            else:
                answer = json.dumps({"success": True, "sql": sql, "tables": ["sales_alpha"],
                                     "result_title":"测试明细", "columns":[{"value":"ID","name":"编号"}]})
        yield AIMessageChunk(content=answer)

    service.llm = Mock(stream=stream)
    driver = Mock(return_value={"fields": ["id"], "data": [] if mode == "empty" else [{"id": 42}]})
    monkeypatch.setattr("apps.chat.task.llm.exec_sql", driver)
    stop = ChatFinishStep.QUERY_DATA if mode == "query" else ChatFinishStep.GENERATE_CHART
    result = list(service.run_task(in_chat=True, stream=True, finish_step=stop))
    assert '"finish"' in result[-1], result
    assert len(requests) == 2 + int(keywords) - int(quick) + int(mode == "chart")
    if not quick:
        assert json.loads(requests[0][-1][-1])["current"]["question"] == "sales_alpha"
    if keywords:
        assert requests[1][-1][-1] == "sales by region"
    assert "hidden_table" not in service.chat_question.db_schema
    assert "sales_alpha" in service.chat_question.db_schema
    driver.assert_called_once_with(ds=service.ds, sql=sql, origin_column=False)
    with Session(database) as session:
        record = session.get(ChatRecord, service.record.id)
        steps = session.exec(select(ChatLog).where(ChatLog.pid == record.id).order_by(ChatLog.step_index)).all()
        names = [step.operate.name for step in steps]
        assert record.question == "sales_alpha"
        assert record.execution_status == "success"
        assert names.count("COMPLETE_QUESTION") == names.count("MATCH_REPORT") == int(not quick)
        assert names.count("GENERATE_CHART") == int(mode == "chart")
        assert names.count("BUILD_RESULT_SCHEMA") == int(mode != "query")
        if quick:
            assert not {"FILTER_TERMS","FILTER_SQL_EXAMPLE"}.intersection(names)
        if mode != "query":
            schema = json.loads(record.chart)
            assert schema["type"] == ("line" if mode == "chart" else "table")
            assert schema["title"] == "测试明细"
            assert schema["columns"][0]["value"] == "id"
            assert schema["columns"][0]["name"] == "编号"
            assert record.execution_meta["preset"]["auto_chart"] == (mode == "chart")
            assert len([event for event in result if '"type":"chart"' in event]) == 1
        assert names.count("EXTRACT_KEYWORDS") == int(keywords)
        assert names.count("CHOOSE_TABLE") == names.count("GENERATE_SQL") == names.count("EXECUTE_SQL") == 1
        assert all(step.finish_time for step in steps)
        events = [json.loads(line[5:]) for line in service.chunk_list]
        assert [event["id"] for event in events if event.get("phase") == "start"] == [str(step.id) for step in steps]
