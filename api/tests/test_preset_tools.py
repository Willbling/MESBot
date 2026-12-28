"""Tool contracts and real preset adapters on synthetic data only."""
import unittest
from contextlib import ExitStack
from types import SimpleNamespace
from unittest.mock import Mock, patch

import sqlbot_xpack  # noqa: F401
from pydantic import ValidationError

from apps.agent.cancellation import QuestionStopped
from apps.agent.tools.builtin import registry
from apps.agent.tools.executor import ToolContext, ToolExecutor
from apps.agent.tools.registry import ToolRegistry
from apps.agent.tracing import ExecutionTrace
from apps.agent.workflow import MESQuestionService
from apps.agent.workflows.preset import PresetWorkflow
from apps.chat.models.chat_model import OperationEnum
from apps.datasource.models.datasource import CoreDatasource


class ToolTests(unittest.TestCase):
    def setUp(self):
        s = self.service = object.__new__(MESQuestionService)
        s.ds = CoreDatasource(id=34, oid=7, type="oracle")
        s.current_user = SimpleNamespace(id=5, oid=7)
        s.current_assistant = None
        s.record = SimpleNamespace(id=90)
        s.embedding_config = SimpleNamespace(keyword_enabled=True, enabled=False, table_enabled=False)
        s.question_completion = SimpleNamespace(text="resolved")
        s.chat_question = SimpleNamespace(chat_id=10, question="original", extracted_keywords="kw", expanded_keywords="kw,ext")
        s.execution_trace = ExecutionTrace()
        s.current_logs = {}
        s.chunk_list = []
        s.trace_steps = False
        self.session = Mock()
        self.flow = PresetWorkflow(s, self.session)
        self.tools = self.flow.tools

    def test_registry_is_internal_and_parameters_are_strict(self):
        with self.assertRaises(KeyError):
            self.tools.call("unknown")
        with self.assertRaises(PermissionError):
            ToolExecutor(registry, ToolContext(self.service, self.session, "react")).call("search_terms")
        with self.assertRaises(ValidationError):
            self.tools.call("search_reports", question="q", intent="q", keywords=None, workspace_id=7)
        with self.assertRaises(ValidationError):
            self.tools.call("get_report_detail", index="1")
        with self.assertRaises(PermissionError):
            self.tools.call("execute_sql", candidate="sql")
        self.service.current_user.oid = 2
        with self.assertRaises(PermissionError):
            self.tools.call("search_terms")
        with self.assertRaises(PermissionError):
            list(self.tools.stream("execute_sql", candidate="sql"))
        self.session.execute.assert_not_called()

    def test_ranker_uses_the_session_and_workspace_of_this_task(self):
        s = self.service
        with patch.object(s, "table_ranker", return_value=[]) as rank:
            self.flow.rank([], "q", session=object(), oid=999, config=None, keywords="kw", retrieval_question="intent")
            rank.assert_called_once_with([], "q", session=self.session, oid=7, config=s.embedding_config,
                                         keywords="kw", retrieval_question="intent")
        with self.assertRaises(ValidationError):
            self.tools.call("rank_tables", tables=[], question="q", keywords=None, intent=None, options={"oid": 999})

    def test_stop_between_retrieval_steps_blocks_following_tools(self):
        s = self.service
        s.prepare_keywords = Mock()
        s.filter_terminology_template = Mock()
        s.filter_training_template = Mock()
        s.check_stop = Mock(side_effect=[None, QuestionStopped()])
        with self.assertRaises(QuestionStopped):
            self.flow.prepare()
        s.filter_terminology_template.assert_called_once()
        s.filter_training_template.assert_not_called()
        self.assertIsNone(s.execution_trace.active_tool)

    def test_stream_keeps_scope_until_close_and_never_restarts(self):
        s = self.service
        reg = ToolRegistry()
        events = []

        @reg.register("test", operation="GENERATE_SQL")
        def stream(ctx):
            try:
                events.append("start")
                yield "chunk"
            finally:
                events.append("closed")

        with self.assertRaises(ValueError):
            reg.register("test")(stream)
        executor = ToolExecutor(reg, ToolContext(s, self.session))
        it = executor.stream("test")
        self.assertEqual(next(it), "chunk")
        self.assertEqual(s.execution_trace.active_tool.name, "test")
        it.close()
        self.assertIsNone(s.execution_trace.active_tool)
        s.check_stop = Mock(side_effect=QuestionStopped())
        with self.assertRaises(QuestionStopped):
            list(executor.stream("test"))
        self.assertEqual(events, ["start", "closed"])

    def test_knowledge_scope_prompt_and_report_dependencies(self):
        s = self.service
        s._start_step = Mock(return_value=Mock())
        s._end_step = Mock()
        s.filter_custom_prompts = Mock()
        s.init_messages = Mock()
        row = SimpleNamespace(payload={"REPORT_ID": "1", "REPORT_NAME": "sample", "REPORT_SQL": "SELECT A FROM T", "MASTER_DETAIL": "Y", "DETAIL_SQL": "SELECT COUNT(*) FROM U"})
        with ExitStack() as stack:
            def stub(path, value):
                return stack.enter_context(patch(path, return_value=value))
            extract = stack.enter_context(patch.object(s, "extract_keywords", return_value=(False, "kw")))
            expand = stub("apps.chat.task.llm.expand_with_terminology", "kw,ext")
            save = stub("apps.chat.task.llm.save_extracted_keywords", None)
            reports = stub("apps.reports.retrieval.retrieve", [(row, "match")])
            stub("apps.datasource.schema_health.report_status_context", ("fixture",))
            health = stub("apps.datasource.schema_health.report_health", {"issues": []})
            terms = stub("apps.chat.task.llm.get_terminology_template", ("terms", [{"name": "kw"}]))
            examples = stub("apps.chat.task.llm.get_training_template",
                            ("examples", [{"question": "q", "suggestion-answer": "SELECT A FROM V"}]))
            self.flow.prepare()
            extract.assert_called_once_with(self.session)
            self.assertEqual(expand.call_args.args, ("kw", self.session, 7))
            save.assert_called_once_with(self.session, 90, expanded_keywords="kw,ext", extracted_keywords="kw")
            reports.assert_called_once_with(self.session, 7, 34, "original resolved", "kw", s.embedding_config)
            health.assert_called_once_with(row.payload, "fixture")
            terms.assert_called_once_with(self.session, "kw", 7, 34, config=s.embedding_config)
            examples.assert_called_once_with(self.session, "resolved", 7, 34, config=s.embedding_config)
            self.assertEqual(s.chat_question.question, "original")
            self.assertEqual(s.chat_question.terminologies, "terms")
            self.assertEqual(s.report_hits[0].dependencies, ["T", "U"])
            self.assertEqual(s.chat_question.data_training.count("SELECT COUNT(*) FROM U"), 1)
            messages = s._end_step.call_args_list[0].kwargs["full_message"]
            self.assertEqual(len(messages), 1)
            self.assertEqual(messages[0]["查询"], ["REPORT_SQL", "DETAIL_SQL"])
            self.assertEqual(messages[0]["分段依赖"], {"REPORT_SQL": ["T"], "DETAIL_SQL": ["U"]})
            self.assertEqual(s.reference_tables, {"V"})
            self.assertTrue(s.chat_question.data_training.startswith("examples"))
            self.assertEqual(s.chat_question.data_training.count("SELECT A FROM T"), 1)
            self.assertEqual([c.kwargs["operate"] for c in s._start_step.call_args_list],
                             [OperationEnum.MATCH_REPORT, OperationEnum.FILTER_TERMS, OperationEnum.FILTER_SQL_EXAMPLE])
            self.assertEqual(s._end_step.call_count, 3)
            s.init_messages.assert_called_once_with(self.session)

    def test_repair_keeps_model_operation_and_logs_one_step(self):
        s = self.service
        def generate(session):
            yield s.execution_trace.start(OperationEnum.GENERATE_SQL, False)
        s.generate_sql = generate
        for attempt, name in ((1, "generate_sql"), (2, "repair_sql")):
            s.workflow_state.attempt = s.execution_trace.attempt = attempt
            step, = self.flow.generate()
            self.assertEqual(step["tool_name"], name)
            self.assertEqual(step["step_type"], "model")
            self.assertEqual(step["step_index"], attempt)
            self.assertEqual(step["attempt_no"], attempt)
            self.assertEqual(step["step_meta"]["invoked_by"], "preset")
            self.assertIsNone(s.execution_trace.active_tool)
