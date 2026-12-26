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

    def test_preset_detail_projection_and_stream(self):
        import json
        from apps.agent.tracing import ExecutionTrace

        s = self.service
        s.execution_trace = ExecutionTrace()
        msgs = [{"type": "system", "content": "template", "private": "omit"},
                {"type": "human", "content": "input"}]
        log = s._start_step(session=self.session, record_id=2, operate=OperationEnum.COMPLETE_QUESTION,
                            full_message=msgs)
        for text in ("one", "two"):
            s._emit_step(log, "delta", reasoning=text)
        s._end_step(session=self.session, log=log, full_message=msgs + [
            {"type": "ai", "content": "partial", "completion": {"reason": "model_error", "question": "input"}}
        ], reasoning_content="onetwo", token_usage={"summary": "timeout"})
        s._step_error(self.session, log)
        event = [json.loads(x[5:]) for x in s.chunk_list]
        self.assertEqual([e["reasoning"] for e in event if e["phase"] == "delta"], ["one", "two"])
        self.assertNotIn("private", str(event))
        s.finish(self.session)
        result = get_chat_log_history(self.session, 2, self.user, public=True)
        fields = result.steps[0].preset_details
        self.assertEqual(fields, event[-1]["preset_details"])
        self.assertEqual(fields["inputs"][0], {"role": "system", "content": "template"})
        self.assertEqual(fields["reasoning"], "onetwo")
        self.assertEqual(fields["output"], "partial")
        self.assertEqual(fields["effective_question"], "input")
        self.assertEqual(fields["note"], "timeout")
        self.assertFalse(get_chat_log_history(self.session, 2, self.user, True).steps)
        record = self.session.get(ChatRecord, 2)
        record.execution_mode = "hybrid"
        self.session.commit()
        hidden = get_chat_log_history(self.session, 2, self.user, public=True).steps[0]
        self.assertIsNone(hidden.preset_details)
        self.assertIsNone(hidden.reasoning_content)
        self.assertIsNone(hidden.message)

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

    def test_timeout_preserves_partial_usage_without_replaying_query(self):
        import json

        service = self.service
        service.chat_question = SimpleNamespace(chat_id=1, question="test", ai_modal_id=None,
                                                regenerate_record_id=None)
        for enabled in (False, True):
            service.trace_steps = enabled
            service.chunk_list = []
            record = service.init_record(self.session)

            def fail(session):
                log = service._start_step(session=session, record_id=record.id, operate=OperationEnum.GENERATE_SQL)
                log.token_usage = {"total_tokens": 17}
                raise TimeoutError()

            with patch("apps.chat.task.llm.session_maker", return_value=self.session), \
                    patch.object(service, "complete_question", side_effect=fail) as call, \
                    patch("apps.chat.task.llm.traceback.print_exc"):
                list(service.run_task(in_chat=True, stream=True))
                call.assert_called_once()
            result = get_chat_log_history(self.session, record.id, self.user, public=True)
            self.assertEqual(result.execution_status, "timeout")
            self.assertEqual(result.steps[0].status, "timeout")
            self.assertEqual(result.total_tokens, 17)
            events = [json.loads(x.removeprefix("data:")) for x in service.chunk_list]
            self.assertEqual([e["phase"] for e in events], ["start", "error"] if enabled else [])

    def test_fixed_question_preserves_prompt_order_and_finish_boundaries(self):
        from contextlib import ExitStack
        from apps.agent.tracing import ExecutionTrace

        s = self.service
        from apps.agent.config import PresetConfig
        s.preset = PresetConfig(auto_chart=True)
        s.chat_question.chat_id = 1
        s.out_ds_instance = None
        for stop in (ChatFinishStep.GENERATE_SQL, ChatFinishStep.QUERY_DATA, ChatFinishStep.GENERATE_CHART):
            with self.subTest(stop=stop), ExitStack() as stack:
                s.execution_trace = ExecutionTrace()
                s.execution_status = None
                s.sql_message = []
                order = []
                stack.enter_context(patch("apps.chat.task.llm.session_maker", return_value=self.session))
                for name in ("complete_question", "prepare_keywords", "filter_terminology_template",
                             "filter_training_template", "filter_custom_prompts", "init_messages",
                             "validate_history_ds"):
                    stack.enter_context(patch.object(s, name, side_effect=lambda *a, op=name: order.append(op)))
                stack.enter_context(patch("apps.chat.task.llm.check_connection", return_value=True))
                stack.enter_context(patch("apps.chat.task.llm.is_normal_user", return_value=False))
                stack.enter_context(patch("apps.chat.task.llm.get_table_schema", return_value=("schema", ["T"])))
                s.current_logs[OperationEnum.GENERATE_SQL] = s._end_step(
                    session=self.session, log=s._start_step(session=self.session, record_id=2,
                                                          operate=OperationEnum.GENERATE_SQL), full_message=[])
                generate = stack.enter_context(patch.object(s, "generate_sql", return_value=iter([
                    {"content": '{"success":true,"sql":"SELECT N FROM T","tables":["T"]}'}])))
                stack.enter_context(patch.object(s, "check_save_sql", return_value="SELECT N FROM T"))
                execute = stack.enter_context(patch("apps.chat.task.llm.exec_sql",
                                                    return_value={"fields": ["N"], "data": [{"N": 1}]}))
                save = stack.enter_context(patch.object(s, "save_sql_data"))
                chart = stack.enter_context(patch.object(s, "generate_chart", return_value=iter([{"content": "{}"}])))
                stack.enter_context(patch.object(s, "check_save_chart", return_value={"type": "table"}))
                events = list(s.run_task(finish_step=stop))
                self.assertIn('"finish"', events[-1], events)
                self.assertEqual(order, ["complete_question", "prepare_keywords", "filter_terminology_template",
                                         "filter_training_template", "filter_custom_prompts", "init_messages",
                                         "validate_history_ds"])
                generate.assert_called_once_with(self.session)
                self.assertEqual(execute.call_count, int(stop != ChatFinishStep.GENERATE_SQL))
                self.assertEqual(save.call_count, execute.call_count)
                self.assertEqual(chart.call_count, int(stop == ChatFinishStep.GENERATE_CHART))
                if execute.called:
                    self.assertEqual(execute.call_args.kwargs["sql"], "SELECT N FROM T")
                    self.assertEqual(save.call_args.kwargs["data_obj"]["data"], [{"N": 1}])

    def test_catalog_uses_original_pipeline_without_sql(self):
        from contextlib import ExitStack

        service = self.service
        service.chat_question = SimpleNamespace(chat_id=1, question="有哪些报表", ai_modal_id=None,
                                                regenerate_record_id=None)
        record = service.init_record(self.session)
        self.assertEqual(record.execution_status, "running")
        order = []
        with ExitStack() as stack:
            maker = stack.enter_context(patch("apps.chat.task.llm.session_maker", return_value=self.session))
            for name in ("complete_question", "prepare_keywords", "filter_terminology_template",
                         "filter_training_template", "filter_custom_prompts", "init_messages", "validate_history_ds"):
                stack.enter_context(patch.object(service, name, side_effect=lambda *args, op=name: order.append(op)))
            check = stack.enter_context(patch("apps.chat.task.llm.check_connection"))
            query = stack.enter_context(patch.object(service, "run_sql_attempts"))
            output = list(service.run_task(in_chat=True, stream=True))
            check.assert_not_called()
            query.assert_not_called()
            maker.remove.assert_called_once()
        self.assertEqual(order, ["complete_question", "prepare_keywords", "filter_terminology_template",
                                 "filter_training_template", "filter_custom_prompts", "init_messages",
                                 "validate_history_ds"])
        self.assertIn("report-catalog", "".join(output))
        result = get_chat_log_history(self.session, record.id, self.user)
        self.assertEqual(result.execution_route, "report_catalog")
        self.assertEqual(result.execution_status, "success")
        self.assertEqual(result.execution_meta["sql_execution_count"], 0)

    def test_trace_identity_recovery_usage_and_scope(self):
        import json
        from apps.agent.tracing import ExecutionTrace

        self.service.execution_trace = ExecutionTrace()
        ran = self.run_attempts("SELECT N FROM T", "ORA-00933: syntax error")
        self.assertEqual(len(ran), 2)
        self.service.finish(self.session)
        history = get_chat_log_history(self.session, 2, self.user, public=True)
        self.assertEqual(history.execution_mode, "preset")
        self.assertEqual(history.execution_status, "success")
        self.assertEqual(history.execution_meta, {"trace_version": 2, "retry_count": 1, "sql_execution_count": 2, "rule_usage": []})
        self.assertEqual([s.step_index for s in history.steps], [1, 2, 3, 4])
        self.assertEqual([s.attempt_no for s in history.steps], [1, 1, 2, 2])
        self.assertEqual([s.status for s in history.steps], ["success", "failed", "success", "success"])
        self.assertEqual(history.steps[-1].recovered_from, [history.steps[1].id])
        self.assertEqual(history.steps[-1].row_count, 1)
        self.assertEqual(history.steps[1].error_kind, "syntax")
        self.assertTrue(all(s.stage == "query" and s.message is None for s in history.steps))
        events = [json.loads(x.removeprefix("data:")) for x in self.service.chunk_list]
        ends = [x for x in events if x["phase"] != "start"]
        self.assertEqual([x["id"] for x in ends], [s.id for s in history.steps])
        self.assertEqual([x["status"] for x in ends], [s.status for s in history.steps])
        self.assertNotIn("SELECT BAD", str(events))
        for user in (SimpleNamespace(id=9, oid=2, language="en"), SimpleNamespace(id=8, oid=1, language="en")):
            with self.assertRaises(SingleMessageError):
                get_chat_log_history(self.session, 2, user)
        for data in (True, False):
            row = get_chat_with_records(self.session, 1, self.user, None, data).records[0]
            self.assertEqual(row["execution_meta"], history.execution_meta)

    def test_trace_disabled_still_records_and_tracks_failed_cost(self):
        from apps.agent.tracing import ExecutionTrace

        service = self.service
        service.execution_trace = ExecutionTrace()
        service.trace_steps = False
        for op, usage in [(OperationEnum.COMPLETE_QUESTION, 100),
                          (OperationEnum.EXTRACT_KEYWORDS, {"total_tokens": 200}),
                          (OperationEnum.MATCH_REPORT, {"total_tokens": 300})]:
            log = service._start_step(session=self.session, record_id=2, operate=op,
                                      local_operation=op == OperationEnum.MATCH_REPORT)
            service._end_step(session=self.session, log=log, full_message=[], token_usage=usage)
            if op == OperationEnum.COMPLETE_QUESTION:
                service._step_error(self.session, log)
        service.execution_trace.route = "report_catalog"
        service.finish(self.session)
        self.assertFalse(service.chunk_list)
        for summary in (True, False):
            history = get_chat_log_history(self.session, 2, self.user, summary)
            self.assertEqual(history.total_tokens, 300)
            self.assertFalse(history.usage_partial)
            self.assertEqual(history.execution_route, "report_catalog")
        self.assertEqual(history.steps[0].status, "failed")
        self.assertEqual(history.execution_status, "success")
        self.assertEqual(get_chat_with_records(self.session, 1, self.user, None, True).records[0]["total_tokens"], 300)

    def test_legacy_log_uses_db_id_and_preserves_unknown_state(self):
        from apps.chat.models.chat_model import TypeEnum

        self.assertFalse(get_chat_log_history(self.session, 2, self.user).steps)
        self.session.add(ChatLog(id=9007199254740993, type=TypeEnum.CHAT, pid=2,
                                 operate=OperationEnum.GENERATE_SQL, start_time=datetime.now(),
                                 messages=[{"content": "old"}]))
        self.session.commit()
        history = get_chat_log_history(self.session, 2, self.user, public=True)
        step = history.steps[0]
        self.assertEqual(step.id, "9007199254740993")
        self.assertIsNone(step.attempt_no)
        self.assertIsNone(step.trace_version)
        self.assertEqual(step.status, "unfinished")
        self.assertTrue(history.usage_partial)
        self.assertEqual(step.message, [{"content": "old"}])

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


    def test_model_sql_runs_before_configured_lookup_and_history(self):
        import orjson
        from contextlib import ExitStack
        from unittest.mock import Mock
        from apps.agent.config import PresetConfig
        from apps.agent.tracing import ExecutionTrace
        from apps.chat.curd.chat import get_chart_data_with_user, format_json_data
        from apps.reports.rules import Rule
        from apps.reports.actions import Action

        s = self.service
        s.preset = PresetConfig(details=False)
        s.execution_trace = ExecutionTrace()
        s.execution_status = None
        s.chat_question.chat_id = 1
        s.chat_question.question = "按批次汇总到货数量"
        s.out_ds_instance = None
        s.ds.oid, s.ds.enabled = 1, True
        s.record.datasource = s.ds.id
        self.session.commit()
        rule = Rule(kind="lookup",name="批次名称",field="LOT_ID",output="LOT_NAME",
                    path=[dict(table="LOTS",key="LOT_ID",value="LOT_NAME")])
        catalog = Mock()
        catalog.source.return_value = "TEST.LOTS"
        catalog.stamp.return_value = "scope"
        events = []

        def generate(session):
            events.append("model")
            self.assertIn("LOT_ID", str(s.sql_message))
            log = s._start_step(session=session, record_id=2, operate=OperationEnum.GENERATE_SQL)
            s.current_logs[OperationEnum.GENERATE_SQL] = s._end_step(session=session,log=log,
                token_usage={"total_tokens":123}, full_message=[])
            yield {"content": orjson.dumps({"success": True, "sql":"SELECT LOT_ID, COUNT(*) AS qty FROM T GROUP BY LOT_ID",
                "tables":["T"],"chart-type":"table"}).decode()}

        def execute(**kwargs):
            events.append("main")
            return {"fields":["lot_id","qty"],"data":[{"lot_id":"X","qty":4}]}

        def dimension(**kwargs):
            events.append("lookup")
            self.assertEqual(kwargs["bind_values"],{"k0":"X"})
            return {"data":[{"source_key":"X","mapped_value":"甲","issue":0}]}

        with ExitStack() as stack:
            for method in ("complete_question","prepare_keywords","filter_terminology_template",
                           "filter_training_template","filter_custom_prompts","init_messages","validate_history_ds"):
                stack.enter_context(patch.object(s,method,return_value=None))
            stack.enter_context(patch.object(s,"generate_sql",generate))
            for path,value in [("apps.chat.task.llm.session_maker",self.session),
                               ("apps.chat.task.llm.check_connection",True),
                               ("apps.chat.task.llm.is_normal_user",False),
                               ("apps.reports.actions.load_knowledge",[Action(rule,1,["LOTS"])]),
                               ("apps.reports.actions.Catalog.load",catalog),
                               ("apps.datasource.crud.datasource.get_ds",s.ds)]:
                stack.enter_context(patch(path,return_value=value))
            stack.enter_context(patch("apps.chat.task.llm.exec_sql",execute))
            stack.enter_context(patch("apps.db.db.exec_sql",dimension))
            chunks=list(s.run_task(finish_step=ChatFinishStep.GENERATE_CHART))
            self.assertIn('"finish"',chunks[-1],chunks)
            self.assertEqual(events,["model","main","lookup"])
            data=get_chart_data_with_user(self.session,self.user,2)
            self.assertEqual(format_json_data(data,self.session,self.user)["data"][0]["lot_name"],"甲")
            chart=orjson.loads(self.session.get(ChatRecord,2).chart)
            self.assertEqual(chart["columns"][-1]["name"],"批次名称")
            catalog.stamp.return_value="changed"
            self.assertEqual(format_json_data(data,self.session,self.user)["data"],[])
