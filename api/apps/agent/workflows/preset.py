"""Fixed MES orchestration. All state is scoped to one question, including auto-selected sources."""
from dataclasses import dataclass, field

from apps.agent.tools.builtin import registry
from apps.agent.tools.executor import ToolContext, ToolExecutor


@dataclass
class WorkflowState:
    reports: list = field(default_factory=list)
    attempt: int = 0
    supplemented: bool = False
    model_diagnosed: bool = False


@dataclass(frozen=True)
class Delivery:
    in_chat: bool
    stream: bool
    finish_step: object
    json_result: dict
    chart_type: str | None


class PresetWorkflow:
    def __init__(self, service, session):
        self.service = service
        self.session = session
        self.tools = ToolExecutor(registry, ToolContext(service, session))

    def prepare(self):
        from apps.chat.task.llm import CustomPromptTypeEnum

        s = self.service
        oid, ds_id = self.tools.context.scope
        s.prepare_keywords(self.session, oid, ds_id)
        self.tools.call("search_terms")
        self.tools.call("search_sql_examples")
        s.filter_custom_prompts(self.session, CustomPromptTypeEnum.GENERATE_SQL, oid, ds_id)
        s.init_messages(self.session)

    def reports(self):
        s = self.service
        question = s.chat_question.question
        intent = s.question_completion.text if s.question_completion else question
        hits, checks = self.tools.call("search_reports", question=question, intent=intent,
                                       keywords=s.chat_question.extracted_keywords).data
        s.report_hits = hits
        s.report_checks = checks

    def rank(self, tables, question, *, keywords, retrieval_question, **_scope):
        # The authorized pool comes from get_table_schema. Bind configuration and identity server-side.
        return self.tools.call("rank_tables", tables=tables, question=question,
                               keywords=keywords, intent=retrieval_question).data

    def generate(self):
        name = "repair_sql" if self.service.workflow_state.attempt > 1 else "generate_sql"
        return self.tools.stream(name)

    def execute(self, candidate, in_chat, stream, finish_step, json_result, chart_type):
        delivery = Delivery(in_chat, stream, finish_step, json_result, chart_type)
        tools = ToolExecutor(registry, ToolContext(self.service, self.session, delivery=delivery))
        return tools.stream("execute_sql", candidate=candidate)

    def chart(self, tables, chart_type):
        schema, _ = self.tools.call("get_table_schema", tables=tables).data
        return self.tools.stream("generate_chart", chart_type=chart_type, schema=schema)
