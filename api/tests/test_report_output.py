import asyncio
from io import BytesIO
from types import SimpleNamespace
from unittest.mock import Mock, patch

import pytest
import sqlbot_xpack  # noqa: F401
from openpyxl import load_workbook
from test_embedding_parameters import parameter_client, save, values  # noqa: F401

from apps.agent.cancellation import QuestionRun
from apps.agent.retrieval import guarded_chunks, PreprocessLimit
from apps.agent.tools.result_schema import collect_comments, direct_comments, result_schema
from apps.chat.api.chat import export_excel


def test_verified_aliases_aggregates_and_missing_fields():
    pool = {}
    collect_comments(pool, [{"table_name": "T", "fields": [
        {"field_name": "WORK_ORDER", "custom_comment": "工单号", "field_comment": "工单"},
        {"field_name": "QTY", "field_comment": "单笔数量"}]}])
    sql = 'SELECT a.WORK_ORDER AS "wo", SUM(a.QTY) AS "qty" FROM T a GROUP BY a.WORK_ORDER'
    comments = direct_comments(sql, None, pool)
    assert comments == {"wo": ("工单号", "custom_comment")}
    data = {"columns": [{"value": "QTY", "name": "总数量"}, {"value": "wo", "name": "其他"},
                        {"value": "extra", "name": "多余"}, {"value": "invalid", "name": "=无效"},
                        {"value": "other", "name": "总数量"}]}
    keys = ["wo", "qty", "other", "unknown", "invalid"]
    schema = result_schema(keys, data, comments, "auto")
    assert [item["value"] for item in schema["columns"]] == keys
    assert [item["name"] for item in schema["columns"]] == ["工单号", "总数量", "总数量 (2)", "UNKNOWN", "INVALID"]
    assert result_schema(["wo"], data, comments, "raw")["columns"][0]["name"] == "WO"
    assert result_schema(["qty"], data, comments, "comments")["columns"][0]["name"] == "QTY"
    assert direct_comments("SELECT work_order FROM T JOIN U ON T.id=U.id", None, pool) == {}
    assert direct_comments("SELECT (", None, pool) == {}
    assert result_schema(["empty"], {"columns": None}, {}, "auto")["columns"][0]["name"] == "EMPTY"


@pytest.mark.parametrize("chart,expected", [
    ({"type":"table", "columns":[{"value":"wo","name":"工单号"}]}, ("工单号", "qty", "info")),
    ({"type":"line", "axis":{"x":{"value":"wo","name":"工单号"}, "y":{"value":"qty","name":"数量"}}},
     ("工单号", "数量", "info")),
    ({"schema_version":1, "columns":[{"value":"qty","name":"总数"}, {"value":"wo","name":"工单"}],
      "axis":{"y":{"value":"qty","name":"旧名称"}}}, ("工单", "总数", "info")),
    ({}, ("wo", "qty", "info")),
    (None, ("wo", "qty", "info")),
    ({"axis": [], "columns": [None, {"value": "wo", "name": 42}]}, ("wo", "qty", "info")),
])
def test_workbook_headers_match_table_without_losing_data(chart, expected):
    async def download():
        response = await export_excel.__wrapped__(Mock(), Mock(), 1, 2, Mock())
        return b"".join([part async for part in response.body_iterator])

    row = {"wo": "000123", "qty": 7, "info": "=1+2"}
    with patch("apps.chat.api.chat.get_chat_record_for_user", return_value=SimpleNamespace(predict_record_id=None)), \
         patch("apps.chat.api.chat.get_chat_chart_data", return_value={"data": [row]}), \
         patch("apps.chat.api.chat.get_chart_config", return_value=chart):
        sheet = load_workbook(BytesIO(asyncio.run(download()))).active
        assert list(sheet.values) == [expected, tuple(row.values())]
        assert sheet["C2"].data_type == "s"


def test_parameter_snapshot_and_validation(parameter_client):
    client = parameter_client
    before = values(client)
    assert before["workflow.auto_chart"] == "false"
    for name, value in (("mode", "react"), ("attempts", 4), ("completion_seconds", 0),
                        ("headers", "bad"), ("keywords_output", -1), ("bypass", True)):
        assert save(client, [{"pkey":"workflow.auto_chart","pval":True},
                             {"pkey":"workflow."+name,"pval":value}]).status_code == 400
    assert values(client)["workflow.auto_chart"] == "false"
    assert save(client, [{"pkey":"workflow.auto_chart","pval":True},
                         {"pkey":"workflow.headers","pval":"comments"}]).status_code == 200
    after = values(client)
    assert after["workflow.auto_chart"] == "true"
    assert after["workflow.headers"] == "comments"
    assert after["embedding.table_count"] == before["embedding.table_count"]


def test_preprocess_independent_estimates():
    from time import monotonic
    parts = [{"reasoning_content": "思考"}, {"content": "abcd"}]
    assert list(guarded_chunks(parts, monotonic(), thinking=2, output=1)) == parts
    with pytest.raises(PreprocessLimit):
        list(guarded_chunks(parts, monotonic(), thinking=1))
    with pytest.raises(PreprocessLimit):
        list(guarded_chunks([{"content":"abcde"}], monotonic(), output=1))


@pytest.mark.asyncio
async def test_preprocess_deadline_closes_stalled_stream():
    closed = asyncio.Event()

    async def waiting(**kwargs):
        try:
            await asyncio.sleep(15)
            yield {}
        finally:
            closed.set()

    run = QuestionRun(asyncio.get_running_loop())
    with pytest.raises(TimeoutError):
        await asyncio.wait_for(asyncio.to_thread(list, run.stream(SimpleNamespace(astream=waiting), timeout=.2)), 3)
    assert closed.is_set()
    assert not run.stopping.is_set()
