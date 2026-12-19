import unittest
from time import monotonic
from types import SimpleNamespace
from unittest.mock import patch

import sqlbot_xpack
from apps.agent.retrieval import PreprocessLimit, guarded_chunks, keywords, rank_tables
from apps.agent.workflow import MESQuestionService, MissingSchema
from apps.chat.models.chat_model import OperationEnum
from common.error import SingleMessageError


QUESTION = "按工单号统计每个月的维修次数"


class RetrievalTests(unittest.TestCase):
    def test_three_formats_use_the_same_literal_and_vector_input(self):
        expected = "工单号,维修次数,月份"
        for raw in [expected, "工单号，维修次数、月份", '["工单号","维修次数","月份"]']:
            terms = keywords(raw)
            self.assertEqual(terms, expected)
            with patch("apps.agent.retrieval.calc_table_embedding") as rank:
                rank_tables([], "本轮问题", keywords=terms, retrieval_question=QUESTION)
            self.assertEqual(rank.call_args.kwargs["vector_query"], QUESTION)
            score = rank.call_args.kwargs["keyword_scorer"]
            fact = score(terms, "events", "记录序列号的维修处理", [{"field_name":"WO","custom_comment":"工单号"}])
            self.assertGreater(fact, score(terms, "codes", "维护维修代码", []))
            self.assertGreater(fact, score(terms, "orders", "工单号", []))

    def test_preprocess_timeout_by_operation(self):
        service = object.__new__(MESQuestionService)
        chunks = [{"content": "ok"}]
        for operation, seconds in [(OperationEnum.COMPLETE_QUESTION, 60), (OperationEnum.EXTRACT_KEYWORDS, 30)]:
            for elapsed in (seconds - 1, seconds):
                with self.subTest(operation=operation, elapsed=elapsed), \
                        patch("apps.agent.workflow.monotonic", return_value=0), \
                        patch("apps.agent.retrieval.monotonic", return_value=elapsed), \
                        patch.object(service, "_step_stream", return_value=chunks), \
                        patch.object(service, "llm", create=True) as model:
                    stream = service.preprocess_stream([], {}, operate=operation)
                    if elapsed < seconds:
                        self.assertEqual(list(stream), chunks)
                    else:
                        with self.assertRaises(PreprocessLimit):
                            list(stream)
                    model.stream.assert_called_once_with([], timeout=seconds)
                    model.stream.return_value.close.assert_called_once()

    def test_repeated_reasoning_budget_and_deadline(self):
        repeated = ({"reasoning_content":"反复核对字段\n"} for _ in range(8))
        with self.assertRaisesRegex(PreprocessLimit, "重复"):
            list(guarded_chunks(repeated, monotonic()))
        limit = [{"reasoning_content": "x" * 16383}, {"content": "答"}]
        self.assertEqual(list(guarded_chunks(limit, monotonic())), limit)
        for chunks, start in [(limit + [{"content": "案"}], monotonic()), ([{"content": "x"}], monotonic() - 31)]:
            with self.assertRaisesRegex(PreprocessLimit, "预算"):
                list(guarded_chunks(chunks, start))
        self.assertEqual(list(guarded_chunks([{"content":"工单号,维修"}], monotonic())), [{"content":"工单号,维修"}])

    def test_missing_schema_path_supplements_once_and_keeps_permissions(self):
        service = object.__new__(MESQuestionService)
        service.chat_question = SimpleNamespace(question=QUESTION, expanded_keywords="工单号,维修次数,月份")
        service.question_completion = None
        service.clarification_context = ""
        service.record = SimpleNamespace(id=10)
        service.current_user = SimpleNamespace(id=1, oid=1)
        service.ds = SimpleNamespace(id=5, oid=1)
        service.table_name_list = ["orders"]
        service.sql_message = []
        service.change_title = False
        field = SimpleNamespace(field_name="WO", custom_comment="工单号", field_comment="")
        facts = SimpleNamespace(table=SimpleNamespace(table_name="repairs",custom_comment="记录维修处理",table_comment=""),
                                fields=[field])
        empty = SimpleNamespace(table=SimpleNamespace(table_name="hidden_fields",custom_comment="维修记录",table_comment=""),
                                fields=[])
        def refused(*args):
            yield from ()
            raise MissingSchema("缺少维修事件表")
        with patch.object(service, "sql_attempt", side_effect=refused) as attempt, \
                patch("apps.agent.workflow.get_table_obj_by_ds", return_value=[facts,empty]) as permitted, \
                patch("apps.agent.workflow.get_table_schema", return_value=("schema",["orders","repairs"])) as schema, \
                patch.object(service, "_start_step"), patch.object(service, "_end_step") as log:
            with self.assertRaisesRegex(SingleMessageError,"需要补充信息"):
                list(service.run_sql_attempts(None,True,True,None,{}))
        self.assertEqual(attempt.call_count, 2)
        permitted.assert_called_once_with(None, service.current_user, service.ds)
        self.assertEqual(schema.call_args.kwargs["table_list"], ["orders","repairs"])
        self.assertEqual(log.call_args.kwargs["full_message"]["补查新增"], ["repairs"])

    def test_structured_ambiguity_does_not_trigger_supplement(self):
        service = object.__new__(MESQuestionService)
        service.current_logs = {OperationEnum.GENERATE_SQL: object()}
        with patch.object(service,"_step_error"):
            for kind, expected in [("ambiguous",SingleMessageError), ("missing_schema",MissingSchema)]:
                payload = '{"success":false,"message":"表结构不足","reason_type":"'+kind+'"}'
                with self.assertRaises(expected) as caught:
                    service.check_sql(None,payload,OperationEnum.GENERATE_SQL)
                self.assertIs(type(caught.exception), expected)
