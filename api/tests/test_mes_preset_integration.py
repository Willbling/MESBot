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
from apps.chat.models.chat_model import ChatFinishStep, ChatLog, ChatRecord, OperationEnum


@pytest.mark.parametrize("keywords,mode", [(False,"query"), (True,"query"), (True,"table"),
                                           (False,"quick"), (False,"chart"), (False,"empty")])
def test_fixed_mes_prompt_and_execution(table_environment, monkeypatch, keywords, mode):
    original = run_preset(table_environment, monkeypatch, keywords, mode, "preset")
    assert original == run_preset(table_environment, monkeypatch, keywords, mode, "preset_roles")


@pytest.mark.parametrize("flag, table, include", [("Y", "vector_beta", True), ("N", "vector_beta", False),
                                                  ("Y", "hidden_table", False)])
def test_report_sections_reach_sql_and_log(table_environment, monkeypatch, flag, table, include):
    from types import SimpleNamespace

    database, _, _ = table_environment
    main = "SELECT id AS summary_key FROM sales_alpha"
    detail = f"SELECT COUNT(*) AS extra_count FROM {table}"
    row = SimpleNamespace(payload=dict(REPORT_ID="R", REPORT_NAME="sales", MASTER_DETAIL=flag,
                                       REPORT_SQL=main, DETAIL_SQL=detail, REPORT_SQL_NOTE="main_binding",
                                       DETAIL_SQL_NOTE="extra_binding", BUSINESS_CATEGORY="quality_tag",
                                       MAPPED_TABLES=f"sales_alpha,{table}"))
    monkeypatch.setattr("apps.reports.retrieval.retrieve", lambda *_: [(row, "test")])
    requests, *_ = run_preset(table_environment, monkeypatch, False, "query", "preset_roles")
    prompt = str(requests[-1])
    assert main in prompt and (detail in prompt) == include
    assert "main_binding" in prompt and ("extra_binding" in prompt) == include
    assert "quality_tag" in prompt
    with Session(database) as session:
        log = session.exec(select(ChatLog).where(ChatLog.operate == OperationEnum.MATCH_REPORT)).one()
        entry, = log.messages
        assert entry["查询"] == (["REPORT_SQL", "DETAIL_SQL"] if include else ["REPORT_SQL"])
        assert (table in entry["关联表"]) == include
        assert ("DETAIL_SQL" in entry["跳过原因"]) != include


def test_optional_modules_off(table_environment, monkeypatch):
    database, client, _ = table_environment
    assert save(client, [{"pkey": "workflow." + key, "pval": False}
                         for key in ("business_rules", "details")]).status_code == 200
    run_preset(table_environment, monkeypatch, False, "table", "preset_roles")
    with Session(database) as session:
        record = session.exec(select(ChatRecord).order_by(ChatRecord.id.desc())).first()
        assert "rule_usage" not in record.execution_meta
        steps = session.exec(select(ChatLog).where(ChatLog.pid == record.id).order_by(ChatLog.step_index)).all()
        assert not any(step.tool_name in ("rule_lookup", "report_details", "detail_click") for step in steps)
        assert [step.tool_name for step in steps][-2:] == ["execute_sql", "build_result_schema"]


def test_guidance_reaches_sql_and_audit(table_environment, monkeypatch):
    from apps.reports.guidance import GuidanceSet
    database, _, ds_id = table_environment
    GuidanceSet.__table__.create(database)
    with Session(database) as session:
        session.add(GuidanceSet(oid=1, version=2, rules=[
            dict(name="Regions", text="Include visible regions", sources=[ds_id], keywords=["sales"]),
            dict(name="Inactive", text="Do not include me", sources=[ds_id], enabled=False)]))
        session.commit()
    requests, *_ = run_preset(table_environment, monkeypatch, False, "quick", "preset_roles")
    prompt = str(requests[-1])
    assert "Include visible regions" in prompt and "Do not include me" not in prompt
    with Session(database) as session:
        latest = session.exec(select(ChatRecord).order_by(ChatRecord.id.desc())).first()
        assert [r["status"] for r in latest.execution_meta["rule_usage"]] == ["prompt", "disabled"]


def run_preset(table_environment, monkeypatch, keywords, mode, version):
    class FixedTime(datetime):
        @classmethod
        def now(cls, tz=None):
            return cls(2026, 1, 15, 12, 30, tzinfo=tz)

    # Make the <current-time> supplied to SQL generation identical across revisions.
    monkeypatch.setattr("apps.chat.task.llm.datetime", FixedTime)
    database, client, ds_id = table_environment
    questions.configure(client, enabled=False, table_enabled=True, keyword_enabled=keywords, table_count=3)
    monkeypatch.setattr(questions, "LLMService", MESQuestionService)
    assert save(client, [{"pkey":"workflow.mode", "pval":version},
                         {"pkey":"workflow.auto_chart", "pval":False}]).status_code == 200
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
        other = "preset" if version == "preset_roles" else "preset_roles"
        assert save(client, [{"pkey":"workflow.auto_chart", "pval": True},
                             {"pkey":"workflow.mode", "pval":other}]).status_code == 200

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
            assert record.execution_meta["preset"]["mode"] == version
            assert record.execution_meta["preset"]["auto_chart"] == (mode == "chart")
            assert len([event for event in result if '"type":"chart"' in event]) == 1
        assert names.count("EXTRACT_KEYWORDS") == int(keywords)
        assert names.count("CHOOSE_TABLE") == names.count("GENERATE_SQL") == names.count("EXECUTE_SQL") == 1
        assert all(step.finish_time for step in steps)
        events = [json.loads(line[5:]) for line in service.chunk_list]
        assert [event["id"] for event in events if event.get("phase") == "start"] == [str(step.id) for step in steps]
        data = json.loads(record.data)
        report = data.pop("report", None)
        assert bool(report) == (version == "preset_roles" and mode != "query")
        return requests, names, driver.call_args.kwargs["sql"], data


@pytest.mark.parametrize("capped", [False, True])
@pytest.mark.parametrize("wrapped", [False, True])
def test_detail_roundtrip(table_environment, monkeypatch, capped, wrapped):
    import sqlite3
    from apps.chat.curd.chat import get_chat_with_records_with_data
    from apps.datasource.models.datasource import CoreField

    database, client, ds_id = table_environment
    questions.configure(client, enabled=False, table_enabled=True, keyword_enabled=False, table_count=3)
    monkeypatch.setattr(questions, "LLMService", MESQuestionService)
    service = questions.task(database, ds_id, question="sales_alpha")
    service.chunk_list = []
    service.trace_steps = True
    sql = "SELECT id, COUNT(*) AS total FROM sales_alpha WHERE id > 0 GROUP BY id"
    if wrapped:
        sql = f"SELECT t.id, t.total FROM ({sql}) t"
    if capped:
        service.preset = service.preset.model_copy(update={"main_rows":1, "detail_rows":2})
        service.enable_sql_row_limit = True
        sql += " ORDER BY id LIMIT 1"
    answers = iter([{"question":"sales_alpha"}, {"success":True,"sql":sql,"tables":["sales_alpha"]}])

    def stream(*args, **kw):
        yield AIMessageChunk(content=json.dumps(next(answers)))

    queries = []

    def execute(ds, sql, origin_column):
        queries.append(sql)
        with sqlite3.connect(":memory:") as db:
            db.row_factory = sqlite3.Row
            db.executescript("CREATE TABLE sales_alpha(id); INSERT INTO sales_alpha VALUES (0),(1),(1),(2);")
            rows = [dict(row) for row in db.execute(sql)]
            return {"fields":list(rows[0]),"data":rows}

    service.llm = Mock(stream=stream)
    monkeypatch.setattr("apps.chat.task.llm.exec_sql", execute)
    monkeypatch.setattr("apps.db.db.exec_sql", execute)
    list(service.run_task(in_chat=True,stream=True,finish_step=ChatFinishStep.GENERATE_CHART))
    with Session(database) as session:
        record = session.get(ChatRecord,service.record.id)
        saved = json.loads(record.data)
        assert record.execution_status == "success"
        if capped:
            assert saved["data"] == [{"id":1,"total":2}]
            assert saved["report"]["total"] == 2, saved["report"]
            assert saved["report"]["truncated"] and len(saved["report"]["rows"]) == 2
            assert len(queries) == 3 and queries[0] == sql and service.executed_sql == sql
            assert "COUNT(*) AS result_total" in queries[1]
            return
        assert saved["data"] == [{"id":1,"total":2},{"id":2,"total":1}]
        assert saved["report"]["rows"] == [[1],[1],[2]], saved["report"]
        assert len(queries) == 2 and queries[0] == sql and service.executed_sql == sql
        log = session.exec(select(ChatLog).where(ChatLog.pid == record.id,
                                                 ChatLog.tool_name == "report_details")).one()
        assert log.step_meta["stage"] == "details"
        mapping = session.exec(select(ChatLog).where(ChatLog.pid == record.id,
                                                     ChatLog.tool_name == "build_result_schema")).one()
        assert mapping.step_index < log.step_index
        def history():
            chat = get_chat_with_records_with_data(session,record.chat_id,service.current_user,None)
            return chat.records[-1]["data"]["report"]
        assert history()["count"] == 3
        assert "scope" not in history()
        for field in session.exec(select(CoreField)).all():
            field.checked = False
        session.commit()
        assert "rows" not in history()
        assert len(queries) == 2
