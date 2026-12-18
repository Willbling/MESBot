"""Isolated integration checks for shared history and bounded MES retries."""
import unittest
from datetime import datetime
from types import SimpleNamespace
from unittest.mock import patch

import sqlbot_xpack  # initialize runtime extensions before importing routers
from sqlalchemy import select
from sqlmodel import Session, create_engine

from apps.chat.curd.chat import delete_chat_with_user, get_chat_with_records, get_chat_log_history, list_generate_sql_logs
from apps.chat.models.chat_model import Chat, ChatRecord, ChatLog, ChatFinishStep, OperationEnum
from apps.datasource.models.datasource import CoreTable
from common.error import SingleMessageError
from apps.agent.workflow import MESQuestionService, PENDING


class RecoveryTests(unittest.TestCase):
    def setUp(self):
        db = create_engine("sqlite://")
        self.addCleanup(db.dispose)
        compiler = db.dialect.type_compiler_instance
        compiler.visit_JSONB = lambda *args, **kwargs: "JSON"
        compiler.visit_BIGINT = lambda *args, **kwargs: "INTEGER"
        for table in (Chat, ChatRecord, ChatLog, CoreTable):
            table.__table__.create(db)
        session = self.session = Session(db)
        self.addCleanup(session.close)
        self.user = SimpleNamespace(id=9, oid=1, weight=2, isAdmin=True, language="en")
        session.add(Chat(id=1, oid=1, create_by=9, engine_type="oracle", brief="测试会话", create_time=datetime.now()))
        session.add(ChatRecord(id=2, chat_id=1, question="工单次数", create_by=9, create_time=datetime.now()))
        session.commit()
        service = self.service = object.__new__(MESQuestionService)
        service.current_user = self.user
        service.record = session.get(ChatRecord, 2)
        service.current_assistant = None
        service.ds = SimpleNamespace(type="oracle", id=1)
        service.sql_message = []
        service.chunk_list = []
        service.current_logs = {}
        service.change_title = False
        service.trace_steps = True
        service.clarification_context = ""
        service.table_name_list = ["T"]
        service.chat_question = SimpleNamespace(question="工单次数", sql="")

    def run_attempts(self, second, error_message):
        import json

        service = self.service
        sqls = iter(['SELECT BAD FROM T', second])
        executions = []

        def generate(session):
            sql = next(sqls)
            log = service._start_step(session=session, record_id=2, operate=OperationEnum.GENERATE_SQL)
            service.current_logs[OperationEnum.GENERATE_SQL] = service._end_step(
                session=session, log=log, full_message=[])
            yield {"content": json.dumps({"success": True, "sql": sql, "tables": ["T"]})}

        def execute(ds, sql, origin_column):
            executions.append(sql)
            if len(executions) == 1:
                raise ValueError(error_message)
            return {"data": [{"n": 1}]}

        with patch.object(service, "generate_sql", generate), patch("apps.chat.task.llm.exec_sql", execute), \
                patch("apps.chat.task.llm.is_normal_user", return_value=False):
            list(service.run_sql_attempts(self.session, True, True, ChatFinishStep.QUERY_DATA, {}))
        return executions

    def test_step_usage(self):
        import json
        service = self.service
        service.chunk_list = []
        log = SimpleNamespace(id=1, pid=2, operate=OperationEnum.GENERATE_SQL,
                              start_time=datetime(2026, 1, 1), finish_time=datetime(2026, 1, 1, 0, 0, 2),
                              token_usage={"total_tokens": 123, "summary": "internal"})
        for phase in ("start", "done", "error"):
            service._emit_step(log, phase)
        start, done, error = [json.loads(line.removeprefix("data:")) for line in service.chunk_list]
        self.assertNotIn("total_tokens", start)
        for event in (done, error):
            self.assertEqual(event["total_tokens"], 123)
            self.assertEqual(event["duration"], 2)
            self.assertNotIn("summary", event)

    def test_corrected_result_shares_one_record_and_delete_cleans_steps(self):
        ran = self.run_attempts("SELECT N FROM T", "ORA-00933: syntax error")
        self.assertEqual(len(ran), 2)
        for with_data in (True, False):
            chat = get_chat_with_records(self.session, 1, self.user, None, with_data)
            self.assertEqual(len(chat.records), 1)
            self.assertEqual(chat.records[0]["sql"].split(), ran[-1].split())
            self.assertFalse(chat.records[0]["error"])
        self.assertEqual(len(list_generate_sql_logs(self.session, 1)), 1)
        log = get_chat_log_history(self.session, 2, self.user)
        self.assertEqual(len(log.steps), 4)
        self.assertEqual(log.steps[1].message["sql"], ran[0])
        self.assertTrue(log.steps[1].error)
        with self.assertRaises(Exception):
            delete_chat_with_user(self.session, SimpleNamespace(id=99, oid=1), 1)
        delete_chat_with_user(self.session, self.user, 1)
        for cls in (Chat, ChatRecord, ChatLog):
            self.assertEqual(self.session.execute(select(cls)).all(), [])

    def test_corrected_sql_still_checks_allowed_tables(self):
        with patch("apps.agent.workflow.get_table_obj_by_ds", return_value=[]), \
                self.assertRaisesRegex(SingleMessageError, "unauthorized tables"):
            self.run_attempts("SELECT N FROM PRIVATE_DATA", "ORA-00933: syntax error")

    def test_available_table_can_be_added_but_other_schema_cannot(self):
        service = self.service
        candidate = SimpleNamespace(schema="SAJET", table=SimpleNamespace(table_name="SYS_PROCESS"),
                                    fields=[SimpleNamespace(field_name="PROCESS_ID")])
        service.recovered_schemas = {}
        with patch("apps.agent.workflow.get_table_obj_by_ds", return_value=[candidate]), \
                patch("apps.agent.workflow.snapshot_for", return_value={"names": ["SYS_PROCESS"]}), \
                patch("apps.agent.workflow.get_table_schema", return_value=("authorized", ["T", "SYS_PROCESS"])):
            service.candidate_sql = "SELECT PROCESS_ID FROM OTHER.SYS_PROCESS"
            self.assertIsNone(service.rejected_table_evidence(self.session, {"SYS_PROCESS"}))
            service.candidate_sql = "SELECT PROCESS_ID FROM SAJET.SYS_PROCESS"
            self.assertIn("SYS_PROCESS", service.rejected_table_evidence(self.session, {"SYS_PROCESS"}))
            self.assertEqual(service.table_name_list, ["T", "SYS_PROCESS"])

    def test_missing_field_requests_clarification(self):
        with patch.object(self.service, "schema_evidence", return_value=None) as evidence:
            with self.assertRaisesRegex(SingleMessageError, PENDING):
                self.run_attempts("", 'ORA-00904: "BAD": invalid identifier')
            evidence.assert_called_once_with(self.session, "BAD")

    def test_database_permission_error_ends_immediately(self):
        with patch.object(self.service, "diagnose_unknown") as model, \
                self.assertRaisesRegex(SingleMessageError, "ORA-01031"):
            self.run_attempts("", "ORA-01031: insufficient privileges")
        model.assert_not_called()

    def test_oracle_missing_group_by_uses_rule_and_retries(self):
        with patch.object(self.service, "diagnose_unknown") as model:
            ran = self.run_attempts("SELECT N FROM T", "ORA-00937: not a single-group group function")
        self.assertEqual(len(ran), 2)
        model.assert_not_called()
        self.assertIn("再对结果限行", self.service.sql_message[-1].content)

    def test_unknown_database_error_allows_one_model_diagnosis(self):
        with patch.object(self.service, "diagnose_unknown",
                          return_value=("revise_sql", "结构有误", "核对表达式")) as model:
            ran = self.run_attempts("SELECT N FROM T", "ORA-00920: invalid relational operator")
        self.assertEqual(len(ran), 2)
        model.assert_called_once_with("ORA-00920: invalid relational operator")

    def test_model_stop_exposes_raw_error_and_explanation(self):
        import json

        with patch.object(self.service, "diagnose_unknown",
                          return_value=("stop", "需要检查运算符", "请检查表达式")):
            with self.assertRaises(SingleMessageError) as caught:
                self.run_attempts("", "ORA-00920: invalid relational operator")
        result = json.loads(self.service.format_task_error(caught.exception, str(caught.exception)))
        self.assertEqual(result["message"], "ORA-00920: invalid relational operator")
        self.assertEqual(result["analysis"], "需要检查运算符")
        self.assertEqual(result["advice"], "请检查表达式")

    def test_field_recovery_uses_authorized_schema_and_updates_attempt(self):
        column = SimpleNamespace(field_name="BAD")
        table = SimpleNamespace(table=SimpleNamespace(table_name="REPAIR"), fields=[column])
        with patch("apps.agent.workflow.get_table_obj_by_ds", return_value=[table]), \
                patch("apps.agent.workflow.get_table_schema", return_value=("repair schema", ["T", "REPAIR"])) as schema:
            ran = self.run_attempts("SELECT BAD FROM REPAIR", 'ORA-00904: "BAD": invalid identifier')
        self.assertEqual(len(ran), 2)
        self.assertEqual(schema.call_args.kwargs["table_list"], ["T", "REPAIR"])
        self.assertIn("repair schema", self.service.sql_message[-1].content)

    def test_repeated_sql_does_not_execute_again(self):
        with self.assertRaisesRegex(SingleMessageError, "相同的失败 SQL"):
            self.run_attempts("SELECT BAD FROM T", "ORA-00933: syntax error")

    def test_clarification_survives_reopening_the_session(self):
        first = self.session.get(ChatRecord, 2)
        first.error = PENDING + "请确认工单字段"
        self.session.add(first)
        self.session.add(ChatRecord(id=3, chat_id=1, create_by=9, question="用 WO_ID"))
        self.session.commit()
        self.service.record = self.session.get(ChatRecord, 3)
        self.service.chat_question.question = "用 WO_ID"
        with patch("apps.agent.workflow.LLMService.complete_question",
                   side_effect=lambda session: self.service.chat_question.question):
            context = self.service.complete_question(self.session)
        self.assertIn("工单次数", context)
        self.assertIn("请确认工单字段", context)
        self.assertIn("用 WO_ID", context)
        self.assertEqual(self.service.chat_question.question, "用 WO_ID")
