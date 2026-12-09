import unittest
from types import SimpleNamespace
from unittest.mock import Mock, patch

import sqlbot_xpack

from api_mesbot.report_routes import inspect_report_tables
from api_mesbot.schema_health import report_health, sql_dependencies, structure_status


class SchemaHealthTests(unittest.TestCase):
    def test_sql_dependencies_keep_schema_and_skip_cte_and_optional_filters(self):
        sql = "WITH r AS (SELECT ID FROM sajet.repair WHERE 1=1 [ AND ID=:ID ]) SELECT ID FROM r"
        self.assertEqual(sql_dependencies(sql, "oracle"), {"SAJET.REPAIR"})

    def test_missing_detail_table_does_not_implicate_main_query(self):
        payload = {
            "REPORT_SQL": "SELECT ID FROM SAJET.REPAIR",
            "DETAIL_SQL": "SELECT ID FROM SAJET.REPAIR_DETAIL",
            "MAPPED_TABLES": "SAJET.REPAIR、SAJET.REPAIR_DETAIL",
        }
        snapshot = {"schema": "SAJET", "names": ["REPAIR"], "fields": {}}
        result = report_health(payload, snapshot, {"REPAIR": "normal", "REPAIR_DETAIL": "missing_table"}, "oracle")
        self.assertEqual(result["issues"], [
            {"code": "missing_table", "part": "DETAIL_SQL", "table": "SAJET.REPAIR_DETAIL"},
        ])

    def test_distinguishes_pending_disabled_and_other_schema(self):
        payload = {"REPORT_SQL": "SELECT ID FROM OTHER.REPAIR"}
        self.assertEqual(report_health(payload, {}, {}, "oracle")["status"], "pending")
        snapshot = {"schema": "SAJET", "names": ["REPAIR"], "fields": {}}
        self.assertEqual(report_health(payload, snapshot, {"REPAIR": "normal"}, "oracle")["code"], "unconfigured_table")
        payload["REPORT_SQL"] = "SELECT ID FROM SAJET.REPAIR"
        self.assertEqual(report_health(payload, snapshot, {"REPAIR": "disabled_table"}, "oracle")["code"], "disabled_table")

    def test_solder_receive_report_uses_same_results_as_datasource_tables(self):
        report = {
            "REPORT_SQL": "SELECT reel_no FROM SAJET.LCT_SOLDER_RECEIVE_T JOIN sajet.sys_emp ON 1=1",
            "REPORT_SQL_TABLES": "SAJET.LCT_SOLDER_RECEIVE_T, SAJET.SYS_EMP",
            "MAPPED_TABLES": "lct_solder_receive_t, sys_emp",
        }
        snapshot = {"schema": "sajet", "names": ["LCT_SOLDER_RECEIVE_T", "SYS_EMP"]}
        tables = {"LCT_SOLDER_RECEIVE_T": "normal", "SYS_EMP": "normal"}
        self.assertEqual(report_health(report, snapshot, tables, "oracle")["status"], "normal")
        tables["SYS_EMP"] = "pending"
        pending = report_health(report, snapshot, tables, "oracle")
        self.assertEqual(pending["status"], "pending")
        self.assertEqual(pending["issues"], [{"code": "pending", "table": "SAJET.SYS_EMP", "part": "REPORT_SQL"}])
        tables["SYS_EMP"] = "field_issue"
        self.assertEqual(report_health(report, snapshot, tables, "oracle")["code"], "field_issue")

    def test_table_status_summarizes_missing_and_changed_columns(self):
        session = Mock()
        session.scalars.side_effect = [[SimpleNamespace(id=9, table_name="REPAIR")], [
            SimpleNamespace(id=1, table_id=9, field_name="ID", field_type="NUMBER"),
            SimpleNamespace(id=2, table_id=9, field_name="REPAIR_TIME", field_type="DATE"),
            SimpleNamespace(id=3, table_id=9, field_name="WORK_ORDER", field_type="VARCHAR2"),
        ]]
        snapshot = {"names": ["REPAIR"], "fields": {"REPAIR": {"ID": "number", "REPAIR_TIME": "TIMESTAMP"}}}
        with patch("api_mesbot.schema_health.snapshot_for", return_value=snapshot):
            table = structure_status(session, SimpleNamespace(id=42))["tables"]["9"]
        self.assertEqual(table["code"], "field_issue")
        self.assertEqual({key: item["code"] for key, item in table["fields"].items()},
                         {"1": "normal", "2": "changed_type", "3": "missing_field"})


class ReportInspectionTests(unittest.IsolatedAsyncioTestCase):
    async def test_only_checks_configured_tables_used_by_requested_report(self):
        session = Mock()
        session.execute.return_value = [(42, "LCT_SOLDER_RECEIVE_T"), (43, "SYS_EMP"), (44, "OTHER")]
        datasource = SimpleNamespace(id=7, type="oracle")
        report = {"REPORT_SQL": "SELECT reel_no FROM sajet.lct_solder_receive_t",
                  "MAPPED_TABLES": "lct_solder_receive_t, sys_emp, OTHER_SCHEMA.OTHER"}
        with patch("api_mesbot.report_routes.datasource_schema", return_value="SAJET"), \
                patch("api_mesbot.report_routes.inspect_schema") as check:
            await inspect_report_tables(session, datasource, [report], 6)
        check.assert_called_once_with(7, 6, table_ids=[42, 43])
