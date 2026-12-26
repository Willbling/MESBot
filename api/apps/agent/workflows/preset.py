"""Fixed MES orchestration. All state is scoped to one question, including auto-selected sources."""
from dataclasses import dataclass, field

from apps.agent.tools.builtin import registry
from apps.agent.tools.executor import ToolContext, ToolExecutor


@dataclass
class WorkflowState:
    metric_ops: set[str] = field(default_factory=set)
    metric_revised: bool = False
    selection: dict = field(default_factory=dict)
    schema_index: int | None = None
    reports: list = field(default_factory=list)
    comments: dict = field(default_factory=dict)
    proposal: dict = field(default_factory=dict)
    schema: dict = field(default_factory=dict)
    attempt: int = 0
    supplemented: bool = False
    count_sql: str = ""
    detail_sql: str = ""
    knowledge: list = field(default_factory=list)
    lookup_attempts: int = 0
    added_columns: list = field(default_factory=list)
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
        if s.preset.terms:
            self.tools.call("search_terms")
        if s.preset.examples:
            self.tools.call("search_sql_examples")
        else:
            s.append_report_references([], ds_id)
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

    def remember_fields(self, tables):
        from apps.agent.tools.result_schema import collect_comments
        collect_comments(self.service.workflow_state.comments, tables)

    def build_table(self, result):
        rows = result.get("data")
        fields = list(rows[0]) if rows else result.get("fields") or []
        keys = [key for key in fields if isinstance(key, str)]
        return self.tools.call("build_result_schema", keys=keys).data

    def chart(self, tables, chart_type):
        schema, _ = self.tools.call("get_table_schema", tables=tables).data
        return self.tools.stream("generate_chart", chart_type=chart_type, schema=schema)
