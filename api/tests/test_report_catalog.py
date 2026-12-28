import asyncio
import os
import unittest
from io import BytesIO
from pathlib import Path
from types import SimpleNamespace
from unittest.mock import patch

from apps.reports.catalog import COLUMNS, DATASOURCE_COLUMN, export_reports, match_reports, read_reports, report_template, search_text


def example(key, name, enabled=True):
    data = dict.fromkeys(COLUMNS, "")
    data.update(REPORT_ID=key, REPORT_NAME=name, ENABLED="Y" if enabled else "N", REPORT_SQL="SELECT 1")
    return SimpleNamespace(id=int(key), report_id=key, payload=data, enabled=enabled, search_text=search_text(data))


class ReportTests(unittest.TestCase):
    def test_round_trip_and_duplicate(self):
        rows = [example("100001", "生产过站"), example("100002", "维修记录", False)]
        rows[0].payload["REPORT_DESC"] = "=test"
        raw = read_reports(export_reports(rows))
        self.assertEqual(raw[0]["REPORT_DESC"], "=test")
        self.assertEqual(raw[1]["MESBOT_ENABLED"], "N")
        with self.assertRaises(ValueError):
            read_reports(export_reports([rows[0], rows[0]]))

    def test_compound_and_explicit(self):
        rows = [example("100001","生产过站"), example("100002","维修记录")]
        hits = match_reports(rows, "统计过站并统计维修", "过站,维修", {}, 2)
        self.assertEqual({r.report_id for r,_ in hits}, {"100001","100002"})
        self.assertEqual(match_reports(rows, "查报表编号100003的维修", "维修", {}, 2), [])
        self.assertEqual(match_reports(rows, "查报表编号100001", "", {}, 2)[0][1], "编号")

    def test_legacy_and_declared_report_roles_round_trip(self):
        from openpyxl import Workbook
        from apps.reports.retrieval import report_hit

        for flag in (None, "", "N", "Y"):
            book = Workbook()
            sheet = book.active
            sheet.title = "报表示例"
            headers = ["REPORT_ID", "REPORT_NAME", "REPORT_SQL", "DETAIL_SQL",
                       "REPORT_SQL_TABLES", "DETAIL_SQL_TABLES"]
            values = ["000017", "过站记录", "SELECT ID FROM A", "SELECT ID FROM B", "A", "B"]
            if flag is not None:
                headers.append("MASTER_DETAIL")
                values.append(flag)
            sheet.append(headers)
            sheet.append(values)
            content = BytesIO()
            book.save(content)
            row, = read_reports(content.getvalue())
            hit = report_hit(row, "", "oracle", {})
            expected = {"REPORT_SQL": ["A"]}
            if flag == "Y":
                expected["DETAIL_SQL"] = ["B"]
            self.assertEqual(hit.parts, expected)
            self.assertEqual(row["DETAIL_SQL"], values[3])

    def test_downloaded_template_accepts_values_and_defaults(self):
        from openpyxl import load_workbook
        book = load_workbook(BytesIO(report_template()))
        self.assertEqual(next(book["报表示例"].values)[:2], ("生效数据源", "是否启用"))
        book["报表示例"].append(["生产MES_Oracle_SAJET", "", "000017", "过站记录", *([""] * 12), "SELECT 1"])
        content = BytesIO()
        book.save(content)
        row, = read_reports(content.getvalue())
        self.assertEqual(row["REPORT_SQL"], "SELECT 1")
        self.assertEqual(row["REPORT_ID"], "000017")
        self.assertEqual(row["ENABLED"], "Y")
        self.assertEqual(row[DATASOURCE_COLUMN], "生产MES_Oracle_SAJET")

    @unittest.skipUnless(os.getenv("MES_REPORT_PG_TEST") == "1", "requires PostgreSQL")
    def test_pg_import_search_export_isolated(self):
        import sqlbot_xpack
        from fastapi import FastAPI, Request, UploadFile
        from fastapi.testclient import TestClient
        from sqlmodel import Session
        from sqlalchemy import text
        from common.core.db import engine
        from common.core.embedding_config import load_embedding_config
        from dataclasses import replace
        from apps.reports.routes import router, upload, reports, set_state, scoped
        from apps.reports.retrieval import retrieve
        from apps.system.schemas.permission import RequestContextMiddleware
        from common.core.deps import get_session
        from fastapi import HTTPException
        rows = [example("100001","生产过站"), example("100002","维修记录",False)]
        data = export_reports(rows)
        user = SimpleNamespace(oid=9001, weight=1, isAdmin=False)
        with engine.connect() as connection, connection.begin() as tx:
            for table in ("core_datasource", "core_table", "core_field", "mes_schema_inspection"):
                connection.execute(text(f"CREATE TEMP TABLE {table} ON COMMIT DROP AS SELECT * FROM public.{table} WITH NO DATA"))
            connection.execute(text(
                "INSERT INTO pg_temp.core_datasource (id, oid, name, type, configuration) "
                "VALUES (42,9001,'生产MES_Oracle_SAJET','oracle','fixture'),"
                "(43,9002,'other-workspace','oracle','fixture'),(44,9001,'other-source','oracle','fixture')"))
            connection.execute(text("CREATE TEMP TABLE mes_report_example (LIKE public.mes_report_example INCLUDING IDENTITY INCLUDING DEFAULTS, CONSTRAINT uq_mes_report_source UNIQUE(oid,datasource,report_id)) ON COMMIT DROP"))
            with Session(bind=connection, join_transaction_mode="create_savepoint") as session, patch("apps.reports.routes.fill_report_embeddings"):
                def load(preview):
                    return asyncio.run(upload.__wrapped__(session,user,42,UploadFile(BytesIO(data)),preview))
                self.assertEqual(load(True)["created"],2)
                self.assertEqual(asyncio.run(reports.__wrapped__(session,user,42)),[])
                self.assertEqual(load(False)["created"],2)
                self.assertEqual(load(False)["updated"],2)
                config = replace(load_embedding_config(session), enabled=False)
                self.assertEqual(len(retrieve(session,9001,42,"报表100001","",config)),1)
                self.assertEqual(retrieve(session,9001,42,"报表100002","",config),[])
                self.assertEqual(retrieve(session,9002,42,"报表100001","",config),[])
                asyncio.run(set_state.__wrapped__(session,user,42,"100001",False))
                self.assertEqual(retrieve(session,9001,42,"报表100001","",config),[])
                with self.assertRaises(HTTPException):
                    scoped(session,user,43)
                app = FastAPI()
                app.add_middleware(RequestContextMiddleware)
                app.include_router(router)
                app.dependency_overrides[get_session] = lambda: session

                @app.middleware("http")
                async def test_identity(request: Request, call_next):
                    request.state.current_user = user
                    return await call_next(request)

                with TestClient(app) as client:
                    def send(payload, **params):
                        return client.post("/mes/reports/import", params=params,
                                           files={"file": ("reports.xlsx", payload)})

                    def submit(payload):
                        return client.post("/mes/reports/uploadExcel", files={"file": ("reports.xlsx", payload)})

                    sample = example("100003", "维修汇总")
                    sample.payload.update(REPORT_TYPE_NAME="类别一", BUSINESS_CATEGORY="维修、品质",
                                          REPORT_SQL_NOTE="主说明", DETAIL_SQL_NOTE="补充说明",
                                          RP_ID="QUERY", FUN_TYPE="Repair", FUN_IDX="2",
                                          REPORT_SQL="SELECT * FROM SAJET.G_REPAIR",
                                          DETAIL_SQL="SELECT * FROM SAJET.G_PART",
                                          MAPPED_TABLES="SAJET.G_REPAIR, SAJET.G_SN")
                    named = export_reports([dict(payload=sample.payload, enabled=True, datasource_name="other-source")])
                    preview = send(named)
                    self.assertEqual(preview.status_code, 200, preview.text)
                    self.assertEqual(preview.json()["sources"], ["other-source"])
                    self.assertEqual(preview.json()["created"], 1)
                    self.assertEqual(len(client.get("/mes/reports").json()), 2)
                    self.assertEqual(submit(named).status_code, 200)
                    self.assertEqual(submit(named).json()["updated"], 1)
                    tags = {"original": "类别一", "business": "品质"}
                    page = client.get("/mes/reports/page/1/1", params=tags).json()
                    self.assertEqual(page["total_count"], 1)
                    self.assertEqual(page["categories"]["business"], ["品质", "维修"])
                    self.assertEqual(page["data"][0]["REPORT_SQL_NOTE"], "主说明")
                    self.assertEqual(client.get("/mes/reports/page/1/1", params={"business": "品"}).json()["total_count"], 0)
                    payload, = read_reports(client.get("/mes/reports/export", params=tags).content)
                    self.assertEqual(payload["FUN_TYPE"], "Repair")
                    self.assertEqual(payload["DETAIL_SQL_NOTE"], "补充说明")
                    filtered = client.get("/mes/reports/page/1/1", params={"keyword": "维修", "ds_list": 44}).json()
                    self.assertEqual(filtered["total_count"], 1)
                    self.assertEqual(filtered["data"][0]["REPORT_ID"], "100003")
                    self.assertEqual(filtered["data"][0]["health"]["status"], "pending")
                    tables = filtered["data"][0]["health"]["tables"]
                    self.assertCountEqual(tables, ["SAJET.G_REPAIR", "SAJET.G_PART", "SAJET.G_SN"])
                    self.assertEqual(client.get("/mes/reports/tables").json(), sorted(tables))
                    scope = dict(with_counts=True, keyword="维修", enabled=True, health="pending", ds_list=[42, 44])
                    options = client.get("/mes/reports/tables", params=scope).json()
                    self.assertEqual(options, [{"name": name, "count": 1} for name in sorted(tables)])
                    for other in (dict(ds_list=[42]), dict(ds_list=[43]), dict(enabled=False),
                                  dict(health="abnormal"), dict(keyword="不存在的报表")):
                        self.assertEqual(client.get("/mes/reports/tables", params={**scope, **other}).json(), [])
                    filters = {"table_name": ["SAJET.G_REPAIR", "SAJET.G_SN"], "health": "pending"}
                    path = "/mes/reports/page/1/1"
                    self.assertEqual(client.get(path, params=filters).json()["total_count"], 1)
                    # Table names selected from the checklist are exact, not partial matches.
                    self.assertEqual(client.get(path, params={"table_name": "SAJET.G"}).json()["total_count"], 0)
                    excluded = {"table_name": tables, "exclude_tables": True}
                    self.assertEqual(client.get(path, params=excluded).json()["total_count"], 0)
                    self.assertEqual(client.get(path, params=dict(filters, exclude_tables=True)).json()["total_count"], 1)
                    exported = read_reports(client.get("/mes/reports/export", params=filters).content)
                    self.assertEqual([row["REPORT_ID"] for row in exported], ["100003"])
                    with patch("apps.reports.routes.inspect_report_tables"):
                        check = client.post("/mes/reports/checkDependencies", params=filters)
                        self.assertEqual(check.json()["count"], 1)
                    pending = client.get("/mes/reports/page/1/1", params={"ds_list": 44, "health": "pending"})
                    self.assertEqual(pending.json()["total_count"], 1)
                    normal = client.get("/mes/reports/page/1/1", params={"ds_list": 44, "health": "normal"})
                    self.assertEqual(normal.json()["total_count"], 0)
                    denied = export_reports([
                        dict(payload=example("100004", "维修明细").payload, enabled=True, datasource_name="other-source"),
                        dict(payload=sample.payload, enabled=True, datasource_name="other-workspace"),
                    ])
                    self.assertEqual(submit(denied).status_code, 400)
                    result = client.get("/mes/reports").json()
                    self.assertEqual(len(result), 3)
                    self.assertEqual(client.post("/mes/reports/uploadExcel", data={"bad": "field"}).status_code, 422)
                    row = next(item for item in result if item["REPORT_ID"] == "100003")
                    edit = {"id": row["id"], "datasource": "44", "enabled": False,
                            "payload": dict(sample.payload, REPORT_NAME="维修报表")}
                    self.assertEqual(client.put("/mes/reports", json=dict(edit, datasource=43)).status_code, 404)
                    self.assertEqual(client.put("/mes/reports", json=edit).status_code, 200)
                    self.assertEqual(client.get(f"/mes/reports/{row['id']}/enable/true").json(), True)
                    self.assertEqual(client.get(f"/mes/reports/{row['id']}/enable/false").json(), False)
                    with patch("apps.reports.routes.inspect_report_tables") as inspect:
                        single = client.post(f"/mes/reports/{row['id']}/checkDependencies")
                        self.assertEqual(single.json()["status"], "pending")
                        self.assertEqual(inspect.await_args.args[2][0]["REPORT_ID"], "100003")
                    refreshed = read_reports(client.get("/mes/reports/export").content)
                    saved = next(item for item in refreshed if item["REPORT_ID"] == "100003")
                    self.assertEqual((saved["REPORT_NAME"], saved["MESBOT_ENABLED"]), ("维修报表", "N"))
                    self.assertEqual(client.request("DELETE", "/mes/reports", json=[row["id"], "99999"]).status_code, 404)
                    self.assertEqual(client.request("DELETE", "/mes/reports", json=[row["id"]]).json(), 1)
                    cases = [
                        ("120011", "维修明细", False, "other-source"),
                        ("120012", "维修汇总", False, "other-source"),
                        ("120013", "维修统计", True, "other-source"),
                        ("120014", "产出统计", False, "other-source"),
                        ("120015", "维修事件", False, "生产MES_Oracle_SAJET"),
                    ]
                    reports_to_check = [dict(payload=example(key, name, enabled).payload,
                                             enabled=enabled, datasource_name=source)
                                        for key, name, enabled, source in cases]
                    self.assertEqual(submit(export_reports(reports_to_check)).status_code, 200)
                    params = {"keyword": "维修", "ds_list": 44, "health": "pending", "enabled": "false"}
                    first = client.get("/mes/reports/page/1/1", params=params).json()
                    self.assertEqual((first["total_count"], len(first["data"])), (2, 1))
                    with patch("apps.reports.routes.inspect_report_tables") as inspect:
                        batch = client.post("/mes/reports/checkDependencies", params=params)
                        self.assertEqual(batch.json(), {"count": 2})
                        inspect.assert_awaited_once()
                        source, payloads = inspect.await_args.args[1:3]
                        self.assertEqual(source.id, 44)
                        self.assertEqual({item["REPORT_ID"] for item in payloads}, {"120011", "120012"})
                        none = client.post("/mes/reports/checkDependencies", params=dict(params, ds_list=43))
                        self.assertEqual(none.json(), {"count": 0})
                        inspect.assert_awaited_once()
                    workbook = os.getenv("MES_REPORT_WORKBOOK")
                    if workbook:
                        real = submit(Path(workbook).read_bytes())
                        self.assertEqual(real.status_code, 200, real.text)
                        self.assertEqual(real.json()["success_count"], 457)
                        self.assertEqual(real.json()["sources"], ["生产MES_Oracle_SAJET"])
                        exported = read_reports(client.get("/mes/reports/export", params={"ds_list": 42}).content)
                        imported = {row["REPORT_ID"]: row for row in read_reports(Path(workbook).read_bytes())}
                        self.assertEqual({row["REPORT_ID"]: row["MESBOT_ENABLED"] for row in exported if row["REPORT_ID"] in imported},
                                         {key: row["ENABLED"] for key,row in imported.items()})
            tx.rollback()
