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


PROCESS_SQL = """
SELECT n."PROCESS_NAME" AS "qty", p."PROCESS_NAME" AS "wo"
FROM "SAJET"."G_SN_STATUS" s
LEFT JOIN "SAJET"."SYS_PROCESS" p ON s.PROCESS_ID=p.PROCESS_ID
LEFT JOIN "SAJET"."SYS_PROCESS" n ON n.PROCESS_ID=s.NEXT_PROCESS
"""


def process_schema(version):
    from apps.agent.tools.builtin import build_result_schema
    service = Mock(executed_sql=PROCESS_SQL)
    service.ds.type = "oracle"
    service.preset.mode = version
    service.preset.headers = "auto"
    service.workflow_state.comments = {("sys_process", "process_name"): ("工序名称", "custom_comment")}
    service.workflow_state.proposal = {}
    return build_result_schema(Mock(service=service), keys=["wo", "qty", "info"])


def test_process_schema_and_modes():
    old = process_schema("preset")["columns"]
    new = process_schema("preset_roles")["columns"]
    assert [c["name"] for c in old] == ["工序名称", "工序名称 (2)", "INFO"]
    assert [c["name"] for c in new] == ["当前工序名称", "下一工序名称", "INFO"]
    assert new[1]["via"] == "G_SN_STATUS.NEXT_PROCESS"
    assert new[1]["origin"] == "SYS_PROCESS.PROCESS_NAME"
    for mode in ("comments", "raw"):
        args = (["QTY"], {}, {"qty": ("工序名称", "field_comment")}, mode)
        assert result_schema(*args, role_sql=PROCESS_SQL) == result_schema(*args)
    assert result_schema(["QTY"], {}, {}, "auto", role_sql=PROCESS_SQL)["columns"][0]["name"] == "下一工序名称"
    assert result_schema(["qty", "QTY"], {}, {}, "auto", role_sql=PROCESS_SQL)["columns"][0]["source"] == "raw"


@pytest.mark.parametrize("sql,key,expected", [
    (PROCESS_SQL.replace('"qty"', '"下站"'), "下站", "下站"),
    (PROCESS_SQL.replace('"qty"', '"current_process_name"'), "current_process_name", "CURRENT_PROCESS_NAME"),
    (PROCESS_SQL + " AND n.PROCESS_ID=s.PROCESS_ID", "qty", "QTY"),
    (PROCESS_SQL + " OR s.id=1", "qty", "QTY"),
    (PROCESS_SQL.replace('"wo"', '"qty"'), "qty", "QTY"),
    ("SELECT (", "qty", "QTY"),
    ("WITH x AS (SELECT * FROM sys_process) SELECT x.process_name AS next_process_name FROM x",
     "next_process_name", "NEXT_PROCESS_NAME"),
    ("SELECT MAX(process_name) AS next_process_name FROM sys_process", "next_process_name", "NEXT_PROCESS_NAME"),
    ("SELECT process_name AS next_process_name FROM sys_process", "next_process_name", "下一工序名称"),
    ("SELECT e.emp_name AS a FROM t, sys_emp e WHERE t.test_emp_id=e.emp_id", "a", "测试人员"),
    ("SELECT b.part_no AS a FROM t JOIN sys_part b ON b.part_id=t.item_part_id", "a", "组件料号"),
])
def test_role_evidence(sql, key, expected):
    assert result_schema([key], {}, {}, "auto", role_sql=sql, dialect="oracle")["columns"][0]["name"] == expected


def test_distinct_suggestions_only_for_repeated_sources():
    sql = "SELECT a.name AS x, b.name AS y FROM t JOIN d a ON a.id=t.a JOIN d b ON b.id=t.b"
    comments = {k: ("名称", "field_comment") for k in ("x", "y")}
    for label, expected in [("目的地", "出发地"), ("出发地", "名称"), ("名称 (2)", "名称"), ("=表达式", "名称")]:
        proposal = {"columns": [{"value":"y", "name":label}, {"value":"x", "name":"出发地"}]}
        columns = result_schema(["x","y"], proposal, comments, "auto", role_sql=sql)["columns"]
        assert columns[0]["name"] == expected


@pytest.mark.parametrize("chart,expected", [
    (process_schema("preset_roles"), ("当前工序名称", "下一工序名称", "INFO")),
    (process_schema("preset"), ("工序名称", "工序名称 (2)", "INFO")),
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
         patch("apps.chat.api.chat.get_chat_chart_data", return_value={"data": [row, {"wo":"000234","qty":0,"info":None}]}), \
         patch("apps.chat.api.chat.get_chart_config", return_value=chart):
        sheet = load_workbook(BytesIO(asyncio.run(download()))).active
        assert list(sheet.values) == [expected, tuple(row.values()), ("000234", 0, None)]
        assert sheet["C2"].data_type == "s"


def test_parameter_snapshot_and_validation(parameter_client):
    client = parameter_client
    before = values(client)
    assert before["workflow.mode"] == "preset_roles"
    for version in ("preset", "preset_roles"):
        assert save(client, [{"pkey":"workflow.mode","pval":version}]).status_code == 200
        assert values(client)["workflow.mode"] == version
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
