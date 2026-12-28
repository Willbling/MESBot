"""Synthetic local tables only. No production or question-bank inputs."""
import asyncio
from io import BytesIO
import sqlite3
from types import SimpleNamespace as NS
from unittest.mock import Mock, patch

import pytest
import sqlbot_xpack  # noqa: F401
from openpyxl import load_workbook

from apps.agent.tools.report_details import pack_details, plan_details, visible_report
from apps.agent.tools.builtin import report_details
from apps.agent.cancellation import QuestionStopped
from apps.chat.api.chat import export_excel

SQL = """SELECT s.month, COUNT(*) AS total FROM events s
LEFT JOIN dim a ON a.id=s.current_id LEFT JOIN dim b ON b.id=s.next_id
WHERE s.site='A' GROUP BY s.month ORDER BY s.month"""


def table(name, fields):
    return NS(schema="main", table=NS(table_name=name, table_comment=None, custom_comment=None, id=len(name)),
              fields=[NS(field_name=f, field_type="TEXT", field_comment=None, custom_comment=None, id=i)
                      for i, f in enumerate(fields)])


TABLES = {"events": table("events", ["month","site","current_id","next_id","password"]),
          "dim": table("dim", ["id","name"])}
PRIMARY = [{"month":"01","total":2},{"month":"02","total":1}]


def execute(sql):
    with sqlite3.connect(":memory:") as db:
        db.row_factory = sqlite3.Row
        db.executescript("""
        CREATE TABLE events(month,site,current_id,next_id,password);
        CREATE TABLE dim(id,name);
        INSERT INTO dim VALUES(1,'000123'),(2,'=1+2');
        INSERT INTO events VALUES('01','A',1,2,'hidden'),('01','A',1,2,'hidden'),
                                 ('02','A',2,0,'hidden'),('03','B',2,1,'excluded');
        """)
        return [dict(row) for row in db.execute(sql)]


def test_field_order_and_legacy_projection():
    from apps.agent.tools.report_details import restore_columns
    t = table("events", ["val", "id"])
    tables = {"events": t}
    sql = "SELECT id FROM events WHERE id=1"
    previous = plan_details(sql, "sqlite", tables, 1, "auto")
    saved = pack_details(previous, [{"val":"first", "id":1}], [])
    saved["groups"][0].pop("table")
    previous.sql = 'SELECT events.val AS val, events.id AS id FROM events'
    for c in saved["columns"]:
        c.pop("raw")
    t.fields[0].field_index = 2
    t.fields[1].field_index = 1
    t.fields[1].custom_comment = "编号"
    new = plan_details(sql, "sqlite", tables, 1, "auto")
    assert [c["raw"] for c in new.columns] == ["ID", "VAL"]
    assert new.columns[0]["zh"] == "编号"
    restored = restore_columns(saved, previous.sql, "sqlite", tables)
    assert restored["rows"] == [[1,"first"]]
    assert [c["raw"] for c in restored["columns"]] == ["ID","VAL"]
    assert saved["rows"] == [["first",1]]


def test_joined_snapshot():
    assert execute(SQL) == PRIMARY
    plan = plan_details(SQL,"sqlite",TABLES,2,"auto")
    assert "password" not in plan.sql and "LIMIT 101" in plan.sql
    report = pack_details(plan,execute(plan.sql),PRIMARY)
    assert len(report["groups"]) == 3 and report["count"] == 3
    assert "EVENTS.CURRENT_ID → DIM.ID" in report["groups"][1]["title"]
    assert "EVENTS.NEXT_ID → DIM.ID" in report["groups"][2]["title"]
    assert report["rows"][0] == ["01","A",1,2,1,"000123",2,"=1+2"]
    assert report["rows"][2][-2:] == [None,None]
    assert pack_details(plan,execute(plan.sql)*34,PRIMARY)["truncated"]
    assert pack_details(plan,execute(plan.sql)*34,PRIMARY)["count"] == 3
    single = plan_details("SELECT month FROM events WHERE site='A'", "sqlite",TABLES,3,"auto")
    assert not single.aggregate and len(execute(single.sql)) == 3
    assert not plan_details(SQL.replace("COUNT(*)","COUNT(DISTINCT s.current_id)"),
                            "sqlite", TABLES, 2, "auto").count_key


def test_oracle_dictionary_order_and_safe_star(monkeypatch):
    from apps.agent.tools import report_details as module
    t = table("EVENTS", ["SECOND", "FIRST"])
    t.schema = "MAIN"
    tables = {"events": t}
    sql = "SELECT FIRST FROM MAIN.EVENTS WHERE SECOND=1"
    physical = ["FIRST", "SECOND"]
    monkeypatch.setattr(module, "physical_columns", lambda *args: {"events":physical})
    plan = plan_details(sql,"oracle",tables,1,"auto",NS())
    assert [c["raw"] for c in plan.columns] == physical
    assert "*" in plan.sql and "d0" not in plan.sql
    assert pack_details(plan,[{"second":1,"first":0}],[])["rows"] == [[0,1]]
    physical.append("PASSWORD")
    safe = plan_details(sql,"oracle",tables,1,"auto",NS())
    assert "*" not in safe.sql and "PASSWORD" not in safe.sql


def test_oracle_fetch():
    sql = SQL.replace("events s", '"main"."events" "s"').replace("s.", '"s".')
    plan = plan_details(sql+" FETCH FIRST 1000 ROWS ONLY","oracle",TABLES,2,"auto")
    assert "101" in plan.sql and "1000" not in plan.sql and "GROUP BY" not in plan.sql
    assert "site" in plan.sql and "next_id" in plan.sql


@pytest.mark.parametrize("sql", [SQL+" LIMIT 2",SQL+" OFFSET 1",SQL+"; SELECT 1",
    SQL.replace("ORDER BY","HAVING count(*) > 1 ORDER BY"), SQL.replace("events","other.events"),
    SQL.replace("events","hidden"),"SELECT * FROM (SELECT * FROM events) t",
    "SELECT month FROM events", "SELECT COUNT(*) FROM events UNION SELECT 1"])
def test_unsupported_is_not_widened(sql):
    assert plan_details(sql,"sqlite",TABLES,2,"auto") is None


def context(monkeypatch):
    monkeypatch.setattr("apps.datasource.crud.datasource.get_table_obj_by_ds",lambda *args:list(TABLES.values()))
    monkeypatch.setattr("apps.datasource.crud.permission.get_row_permission_filters",lambda *args,**kw:[])
    s = Mock(current_assistant=None,executed_sql=SQL,table_name_list=list(TABLES),
             preset=NS(mode="preset_roles",headers="auto"),ds=NS(type="sqlite",id=7,enabled=True,oid=2),
             current_user=NS(oid=2,id=1))
    monkeypatch.setattr("apps.datasource.crud.datasource.get_ds",lambda *args:s.ds)
    s.execute_sql.side_effect = lambda sql: {"data":execute(sql)}
    return NS(service=s,session=Mock())


def test_wrapped_oracle_aggregate():
    sql = """SELECT "t"."part","t"."net" FROM (
        SELECT "d"."name" AS "part", SUM("s"."current_id")-SUM("s"."next_id") AS "net"
        FROM "main"."events" "s", "main"."dim" "d"
        WHERE "s"."current_id"="d"."id" AND "s"."site"='A'
        GROUP BY "d"."name" ORDER BY "d"."name") "t" FETCH FIRST 1000 ROWS ONLY"""
    plan = plan_details(sql, "oracle", TABLES, 1, "auto")
    assert plan.aggregate and plan.names == ["dim", "events"]
    assert "EVENTS.CURRENT_ID → DIM.ID" in plan.groups[1]["title"]
    assert '"s"."site"' in plan.sql and "101" in plan.sql
    assert all(word not in plan.sql for word in ["password", "SUM(", "GROUP BY", "1000"])


@pytest.mark.parametrize("source,reason", [
    (f"SELECT * FROM ({SQL}) t WHERE total > 1", "外层"),
    (f"SELECT * FROM ({SQL} LIMIT 1) t", "内层"),
    (f"SELECT * FROM ({SQL}) t LIMIT 2", "限制"),
    (f"SELECT SUM(total) FROM ({SQL}) t", "计算"),
    (f"SELECT * FROM ({SQL}) t JOIN events e ON t.month=e.month", "外层"),
    (f"WITH a AS ({SQL}), b AS ({SQL}) SELECT * FROM a", "公共表"),
    ("SELECT * FROM events WHERE month IN (SELECT id FROM dim)", "子查询"),
    ("SELECT ROW_NUMBER() OVER (ORDER BY month) FROM events", "窗口"),
    (f"SELECT * FROM ({SQL} UNION ALL {SQL}) t", "集合"),
])
def test_unsafe_wrapper_is_not_executed(monkeypatch, source, reason):
    ctx = context(monkeypatch)
    ctx.service.executed_sql = source
    assert reason in report_details(ctx, rows=PRIMARY)["notice"]
    ctx.service.execute_sql.assert_not_called()
    assert ctx.service.executed_sql == source


def test_failure_and_stop(monkeypatch):
    ctx = context(monkeypatch)
    s = ctx.service
    s.execute_sql.side_effect = ValueError("unavailable")
    assert "notice" in report_details(ctx,rows=PRIMARY)
    s._step_error.assert_called_once()
    s.execute_sql.side_effect = QuestionStopped()
    with pytest.raises(QuestionStopped):
        report_details(ctx,rows=PRIMARY)
    assert s.executed_sql == SQL
    s.preset.mode = "preset"
    assert report_details(ctx,rows=PRIMARY) == {}
    assert s.execute_sql.call_count == 2


def test_no_click_endpoints():
    from apps.chat.api.chat import router
    assert not any(route.path.endswith("/details") or "/links/" in route.path for route in router.routes)


@pytest.mark.parametrize("source", [
    SQL,
    f"SELECT x.month,x.total FROM (SELECT * FROM ({SQL}) q) x LIMIT 1000",
    f"WITH src AS ({SQL}) SELECT * FROM src",
])
def test_worksheet_and_scope(monkeypatch, source):
    monkeypatch.setattr('apps.agent.config.load_preset',lambda _:NS(details=True, mode='preset_roles'))
    ctx = context(monkeypatch)
    ctx.service.executed_sql = source
    user = ctx.service.current_user
    report = {"version":1,"reached":True,"total":23,**report_details(ctx,rows=PRIMARY)}
    assert ctx.service.executed_sql == source
    ctx.service.execute_sql.assert_called_once()
    assert report["count"] == len(report["rows"]) == 3
    assert "rows" in visible_report(report,ctx.session,user)
    assert "scope" not in visible_report(report,ctx.session,user)
    assert "rows" not in visible_report(report,ctx.session,NS(oid=3,id=1))

    async def download():
        resp = await export_excel.__wrapped__(ctx.session,user,1,2,Mock())
        return b"".join([part async for part in resp.body_iterator])

    with patch("apps.chat.api.chat.get_chat_record_for_user",return_value=NS(predict_record_id=None)), \
         patch("apps.chat.api.chat.get_chat_chart_data",return_value={"data":PRIMARY,"report":report}), \
         patch("apps.chat.api.chat.get_chart_config",return_value=None):
        book = load_workbook(BytesIO(asyncio.run(download())))
        assert "共匹配 23 行" in book["Sheet1"]["A1"].comment.text
        assert book.sheetnames == ["Sheet1","全部关联字段","EVENTS","DIM","DIM_2"]
        assert book["全部关联字段"]["H2"].value == "=1+2"
        assert book["全部关联字段"]["H2"].data_type == "s"
        assert book["DIM"]["B2"].value == "000123"
        assert book["DIM_2"]["B2"].data_type == "s"
        assert book["EVENTS"]["D4"].value == 0
        monkeypatch.setattr("apps.datasource.crud.permission.get_row_permission_filters",lambda *a,**k:[{}])
        assert len(load_workbook(BytesIO(asyncio.run(download()))).sheetnames) == 1


def test_disabled_details_preserve_authorized_snapshots(monkeypatch):
    ctx = context(monkeypatch)
    user = ctx.service.current_user
    report = {"version": 1, **report_details(ctx, rows=PRIMARY)}
    monkeypatch.setattr("apps.agent.config.load_preset", lambda _: NS(details=False, mode="preset_roles"))
    saved = visible_report(report, ctx.session, user)
    assert saved["rows"] == report["rows"]
    assert saved["groups"] == report["groups"]
    assert "scope" not in saved
    ctx.service.execute_sql.assert_called_once()
    assert "rows" not in visible_report(report, ctx.session, NS(oid=3, id=1))
    monkeypatch.setattr("apps.datasource.crud.permission.get_row_permission_filters", lambda *a, **k: [{}])
    assert "rows" not in visible_report(report, ctx.session, user)


def test_export_main_only_excludes_rule_columns():
    async def download():
        response = await export_excel.__wrapped__(Mock(), Mock(), 1, 2, Mock(), main_only=True)
        return b"".join([part async for part in response.body_iterator])

    saved = {"data": [{"job": "001", "sku": "A"}],
             "report": {"version": 1, "added": [{"value": "sku"}]}}
    with patch("apps.chat.api.chat.get_chat_record_for_user", return_value=NS(predict_record_id=None)), \
         patch("apps.chat.api.chat.get_chat_chart_data", return_value=saved), \
         patch("apps.chat.api.chat.get_chart_config", return_value={"columns": [{"value": "job", "name": "工单号"}]}):
        book = load_workbook(BytesIO(asyncio.run(download())))
        assert book.sheetnames == ["Sheet1"]
        assert list(book.active.values) == [("工单号",), ("001",)]
