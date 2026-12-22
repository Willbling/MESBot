"""Selection over synthetic, permission-projected catalogs."""
import unittest
from types import SimpleNamespace
from unittest.mock import Mock, patch

import sqlbot_xpack  # noqa: F401

from apps.agent.selection import plan, report_edges
from apps.agent.workflow import MESQuestionService, MissingSchema
from apps.chat.models.chat_model import HumanPromptMessage


def table(name, *fields):
    return dict(table_name=name, id=name, fields=[
        dict(field_id=j, field_name=k, custom_comment=v) for j, (k, v) in enumerate(fields)
    ])


class SelectionTests(unittest.TestCase):
    def setUp(self):
        self.fact = table("bookings", ("ref", "流水号"), ("owner", "会员编号"))
        self.bridge = table("members", ("uid", "会员编号"), ("zone", "属地编号"))
        self.dim = table("regions", ("key", "属地编号"), ("title", "属地名称"))
        self.noise = table("schedules", ("start", "开始时间"))
        self.pool = [self.fact, self.noise, self.dim, self.bridge]
        self.sql = ("select b.ref from ac.bookings b join ac.members m on b.owner=m.uid "
                    "join ac.regions r on r.key=m.zone")

    def choose(self, **kwargs):
        return plan(self.pool, self.pool[:2], self.pool[:3], "按属地统计 bookings", "", 3,
                    schema="ac", db_type="oracle", **kwargs)

    def test_report_two_hops_replace_unrelated_candidate(self):
        result = self.choose(reports=[self.sql])
        self.assertEqual(result.trace()["selected"], ["bookings", "regions", "members"])
        self.assertEqual(result.reasons["members"], "path")
        self.assertEqual(result.attributes["regions"], ["title"])
        self.assertIn("group", result.operations)
        self.assertEqual(len(result.links), 2)

    def test_scopes_and_hidden_columns_are_rejected(self):
        self.bridge["fields"].pop()
        for sql in (self.sql, self.sql.replace("ac.members", "other.members"), "not a query"):
            result = self.choose(reports=[sql])
            self.assertNotIn("members", result.reasons)
            self.assertFalse(result.links)
        self.assertFalse(report_edges("delete from t", "mysql", "ac", {}))

    def test_configured_edges_require_authorized_endpoints(self):
        def edge(a, x, b, y):
            return dict(shape="edge", source=dict(cell=a, port=x), target=dict(cell=b, port=y))
        edges = [edge("bookings", 1, "members", 0), edge("members", 1, "regions", 0)]
        self.assertIn("members", self.choose(relations=edges).reasons)
        edges[1]["source"]["port"] = 99
        self.assertNotIn("members", self.choose(relations=edges).reasons)

    def test_diagnostic_is_data_not_sql(self):
        for reason in ("need regions", "need title"):
            result = plan(self.pool, [], [], "query", "", 2, existing=["bookings"],
                          diagnostic=reason+"; select secret from unknown", reports=[self.sql],
                          schema="ac", db_type="oracle")
            self.assertEqual(result.trace()["selected"], ["regions", "members"])
            self.assertNotIn("secret", str(result.trace()))

    def test_explicit_table_preserved_and_shared_id_not_a_join(self):
        dim = table("branches", ("branch_id", ""), ("branch_name", ""))
        self.fact["fields"].append(dict(field_name="branch_id"))
        result = plan([self.fact, dim], [self.fact], [], "branches", "", 1)
        self.assertEqual(result.tables, [dim])
        self.assertFalse(result.links)
        self.assertIn("bookings", result.omitted)

    def test_hidden_names_and_fields_never_projected(self):
        result = plan([self.fact, table("empty")], [], [], "empty", "", 5,
                      existing=["bookings"], diagnostic="missing empty.title")
        self.assertFalse(result.tables)
        self.assertNotIn("empty", str(result.trace()))

    def test_retry_replaces_original_schema_and_drops_stale_diagnosis(self):
        s = object.__new__(MESQuestionService)
        s.ds = SimpleNamespace(type="oracle", oid=1)
        s.current_user = SimpleNamespace(oid=1)
        s.clarification_context = ""
        s.sql_message = [HumanPromptMessage(content="obsolete")]
        s.workflow_state.schema_index = 0
        s.change_title = False
        s.enable_sql_row_limit = True
        s.chat_question = Mock()
        s.chat_question.sql_sys_question.return_value = {"schema": "updated structure"}
        attempts = []

        def attempt(*args):
            attempts.append([m.content for m in s.sql_message])
            if len(attempts) == 1:
                raise MissingSchema("obsolete diagnosis")
            yield "ok"

        with patch.object(s, "sql_attempt", attempt), patch.object(s, "supplement_schema", return_value="added"):
            self.assertEqual(list(s.run_sql_attempts(None, True, True, None, {})), ["ok"])
        self.assertNotIn("obsolete", str(attempts[1]))
        self.assertEqual(attempts[1].count("updated structure"), 1)
