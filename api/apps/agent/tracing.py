"""Per-question observations only. Routing and SQL retry decisions stay in the workflow."""
from dataclasses import dataclass, field


STAGES = {
    "COMPLETE_QUESTION": "understand",
    "EXTRACT_KEYWORDS": "understand",
    "CHOOSE_DATASOURCE": "knowledge",
    "MATCH_REPORT": "knowledge",
    "FILTER_TERMS": "knowledge",
    "FILTER_SQL_EXAMPLE": "knowledge",
    "FILTER_CUSTOM_PROMPT": "knowledge",
    "CHOOSE_TABLE": "knowledge",
    "GENERATE_SQL": "query",
    "GENERATE_DYNAMIC_SQL": "query",
    "GENERATE_SQL_WITH_PERMISSIONS": "query",
    "EXECUTE_SQL": "query",
    "GENERATE_CHART": "chart",
    "BUILD_RESULT_SCHEMA": "report",
    "GENERATE_PICTURE": "chart",
}
TOOLS = {
    "MATCH_REPORT": "search_reports",
    "FILTER_TERMS": "search_terms",
    "FILTER_SQL_EXAMPLE": "search_sql_examples",
    "CHOOSE_TABLE": "search_tables",
}


@dataclass
class ExecutionTrace:
    active_tool: object = field(default=None, init=False, repr=False)
    options: dict = field(default_factory=dict, repr=False)
    index: int = 0
    attempt: int = 0
    executions: int = 0
    route: str = "standard_query"
    lookup_active: bool = False
    rule_usage: list[dict] | None = None
    failures: list[str] = field(default_factory=list)
    reported_errors: set[int] = field(default_factory=set)

    def start(self, operate, local):
        name = operate.name
        self.index += 1
        stage = STAGES.get(name, "other")
        if name == "CHOOSE_TABLE" and self.attempt:
            stage = "query"
        if name == "EXECUTE_SQL":
            self.executions += 1
        spec = self.active_tool
        if spec and spec.name == "count_result":
            stage = "total"
        if spec and spec.name == "report_details":
            stage = "details"
        tool_name = TOOLS.get(name, name.lower())
        meta = {"stage": stage}
        if spec and spec.operation == name:
            tool_name = spec.name
            meta.update(tool_version=spec.version, invoked_by="preset")
        if self.lookup_active and name == "EXECUTE_SQL":
            tool_name = "rule_lookup"
        return dict(step_index=self.index, step_type="tool" if local else "model",
                    tool_name=tool_name, status="running",
                    attempt_no=(self.attempt or None) if stage == "query" and not self.lookup_active else None,
                    step_meta=meta)

    def observe(self, log, failed=False):
        if (log.step_meta or {}).get("stage") != "query":
            return
        if failed:
            if str(log.id) not in self.failures:
                self.failures.append(str(log.id))
        elif log.operate.name == "EXECUTE_SQL" and self.failures:
            log.step_meta = {**log.step_meta, "recovered_from": self.failures.copy()}

    def record_fields(self, status):
        return dict(execution_mode="preset", execution_route=self.route, execution_status=status,
                    execution_meta={"trace_version": 2, "retry_count": max(0, self.attempt - 1),
                                    **({"rule_usage": self.rule_usage} if self.rule_usage is not None else {}),
                                    "sql_execution_count": self.executions,
                                    **({"preset": self.options} if self.options else {})})


def token_count(usage):
    value = usage.get("total_tokens") if isinstance(usage, dict) else usage
    return int(value) if isinstance(value, (int, float)) and value >= 0 else None



def preset_details(log, record=None, *, starting=False):
    """Project the configured model's recorded messages, never the full log or driver exception."""
    data = {}
    messages = log.messages
    op = log.operate.name
    if log.local_operation:
        if op == "EXECUTE_SQL":
            if record is not None and isinstance(messages, dict):
                if getattr(log, "tool_name", None) == "detail_click":
                    data["interaction"] = {key: messages[key] for key in
                        ("report", "version", "origin", "fields", "row", "count", "total", "truncated", "failure")
                        if key in messages}
                for key in ("sql", "database_code", "action"):
                    if messages.get(key):
                        data[key] = messages[key]
        elif messages is not None:
            data["result"] = messages
    elif isinstance(messages, list):
        for index, msg in enumerate(messages):
            if not isinstance(msg, dict):
                continue
            role = msg.get("type") or msg.get("role")
            value = msg.get("content")
            if role in ("ai", "assistant") and index == len(messages) - 1 and not starting:
                data["output"] = value
                completion = msg.get("completion")
                if op == "COMPLETE_QUESTION" and isinstance(completion, dict):
                    data["effective_question"] = completion.get("question")
                    data["completion_reason"] = completion.get("reason")
            elif role in ("human", "user", "system", "ai", "assistant"):
                data.setdefault("inputs", []).append({"role": role, "content": value})
    if log.reasoning_content:
        data["reasoning"] = log.reasoning_content
    if isinstance(log.token_usage, dict) and log.token_usage.get("summary"):
        data["note"] = log.token_usage["summary"]
    if op == "EXTRACT_KEYWORDS" and record is not None:
        data["keywords"] = record.extracted_keywords
        data["expanded"] = record.expanded_keywords
    return data


def step_fields(log):
    """Public fields shared by live events and history. Never copy arbitrary step_meta."""
    meta = getattr(log, "step_meta", None) or {}
    version = 2 if (getattr(log, "step_index", None) is not None or getattr(log, "tool_name", None) == "detail_click") else None
    parent = getattr(log, "parent_step_id", None)
    status = getattr(log, "status", None)
    if not status:
        status = "failed" if getattr(log, "error", False) else "success" if log.finish_time else "unfinished"
    values = dict(id=str(log.id), record_id=str(log.pid), operate=getattr(log.operate, "name", None), status=status)
    if not getattr(log, "local_operation", False) and isinstance(getattr(log, "base_modal", None), str):
        values["model_name"] = log.base_modal
    if version:
        values.update(trace_version=version, stage=meta.get("stage"), step_index=log.step_index,
                      step_type=log.step_type, tool_name=log.tool_name, attempt_no=log.attempt_no,
                      parent_step_id=str(parent) if parent is not None else None,
                      recovered_from=meta.get("recovered_from", []), error_kind=meta.get("error_kind"))
    usage = log.token_usage
    if isinstance(usage, dict) and isinstance(usage.get("table_count"), int):
        values["table_count"] = usage["table_count"]
    messages = getattr(log, "messages", None)
    if getattr(log, "local_operation", False) and isinstance(messages, list):
        values["match_count"] = len(messages)
    if values["operate"] == "EXECUTE_SQL" and isinstance(messages, dict) and isinstance(messages.get("count"), int):
        values["row_count"] = messages["count"]
    if log.finish_time:
        if log.start_time:
            values["duration"] = round((log.finish_time - log.start_time).total_seconds(), 2)
        if not getattr(log, "local_operation", False) or meta.get("model_diagnosis"):
            if meta.get("model_diagnosis"):
                values["model_diagnosis"] = True
            values["total_tokens"] = token_count(usage)
    return values
