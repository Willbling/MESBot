"""Bounded recovery for MES questions. Each attempt uses the base SQL and permission pipeline."""
import re

from sqlalchemy import select

from apps.chat.curd.chat import end_log
from apps.chat.models.chat_model import ChatRecord, HumanPromptMessage, OperationEnum
from apps.chat.task.llm import LLMService
from apps.datasource.crud.datasource import get_table_obj_by_ds, get_table_schema
from common.error import SingleMessageError, SQLBotDBError

PENDING = "需要补充信息："
FIELD_ERRORS = (
    r'ORA-00904:\s*(?:"[\w$#]+"\.)?"([\w$#]+)"',
    r'Unknown column [\x27\x22](?:[\w$#]+\.)?([\w$#]+)[\x27\x22]',
    r'column (?:[\w$#]+\.)?"?([\w$#]+)"? does not exist',
    r'Invalid column name \x27([\w$#]+)\x27',
)
SYNTAX_ERRORS = r'\b(?:ORA-00907|ORA-00933|ORA-00936|ORA-00979|ORA-00918|42601|1064)\b|syntax error at or near'


def diagnose(error):
    # Inspect the driver message only. SQL, bind values and traceback lines are not instructions.
    for pattern in FIELD_ERRORS:
        match = re.search(pattern, error, re.I)
        if match:
            return "field", match[1]
    match = re.search(SYNTAX_ERRORS, error, re.I)
    if match:
        return "syntax", match[0]
    return None, None


class CandidateFormatError(Exception):
    pass


class MESQuestionService(LLMService):
    def complete_question(self, session):
        latest = session.execute(select(ChatRecord.question, ChatRecord.error).where(
            ChatRecord.chat_id == self.record.chat_id, ChatRecord.create_by == self.current_user.id,
            ChatRecord.id < self.record.id, ChatRecord.first_chat.is_not(True)
        ).order_by(ChatRecord.id.desc()).limit(1)).first()
        self.clarification_context = ""
        if latest and (latest.error or "").startswith(PENDING):
            self.clarification_context = (
                f"上一轮问题：{latest.question}\n待确认事项：{latest.error}\n"
                "若本轮是补充说明，请结合原问题；若用户提出新问题，以新问题为准。"
            )
        if not self.clarification_context:
            return super().complete_question(session)
        original = self.chat_question.question
        try:
            self.chat_question.question = self.clarification_context + "\n本轮输入：" + original
            return super().complete_question(session)
        finally:
            self.chat_question.question = original

    def check_sql(self, session, res, operate):
        try:
            sql, tables = super().check_sql(session, res, operate)
        except SingleMessageError as exc:
            if operate != OperationEnum.GENERATE_SQL:
                raise
            if any(msg in str(exc) for msg in ("not a valid json object", "Cannot parse sql", "SQL query is empty")):
                raise CandidateFormatError("生成结果缺少符合约定的 SQL 或 JSON") from exc
            raise SingleMessageError(PENDING + str(exc)) from exc
        if operate == OperationEnum.GENERATE_SQL:
            self.candidate_sql = sql
        return sql, tables

    def execute_sql(self, sql):
        self.executed_sql = sql
        if sql.strip() in self.failed_sql:
            raise SingleMessageError(PENDING + "修订仍生成相同的失败 SQL。请确认所需的字段或关联条件。")
        return super().execute_sql(sql)

    def schema_evidence(self, session, field):
        candidates = get_table_obj_by_ds(session, self.current_user, self.ds)
        owners = [obj.table.table_name for obj in candidates
                  if any(f.field_name.casefold() == field.casefold() for f in obj.fields or [])]
        if not owners:
            return None
        selected = set(self.table_name_list)
        ranked = sorted(owners, key=lambda name: (name not in selected, name))
        names = list(dict.fromkeys([*self.table_name_list, *ranked[:5]]))
        schema, allowed = get_table_schema(session, self.current_user, self.ds, self.chat_question.question,
                                           embedding=False, table_list=names)
        self.table_name_list = allowed
        self.chat_question.db_schema = schema
        return (f"核实字段 {field} 的候选来源：{', '.join(ranked[:5])}。以下为授权表结构：\n{schema}\n"
                "检查字段所属表、别名和子查询投影。跨表时要有可靠关联依据，避免一对多重复计数。")

    def run_sql_attempts(self, session, in_chat, stream, finish_step, json_result):
        self.failed_sql = set()
        if self.clarification_context:
            self.sql_message.append(HumanPromptMessage(content=self.clarification_context))
        original_messages = list(self.sql_message)
        original_title = self.change_title
        try:
            for attempt in range(1, 4):
                self.executed_sql = self.candidate_sql = ""
                try:
                    return (yield from self.sql_attempt(session, in_chat, stream, finish_step, json_result))
                except (CandidateFormatError, SingleMessageError) as exc:
                    if isinstance(exc, CandidateFormatError):
                        reason = str(exc)
                        advice = "请按原模板重新输出合法 JSON，并提供非空 SQL。"
                    elif str(exc).startswith("SQL parsing failed: unable to extract table names."):
                        reason = "无法解析候选 SQL 的表引用"
                        advice = "使用当前数据库支持的查询语法，并明确引用已授权的表。"
                        self._step_error(session, self.current_logs[OperationEnum.GENERATE_SQL])
                    else:
                        raise
                except SQLBotDBError as exc:
                    # Use the DB driver's first line, excluding the echoed statement and parameters.
                    driver = exc.__context__
                    original = getattr(driver, "orig", driver)
                    detail = str(original or "").strip().splitlines()
                    driver_message = detail[0] if detail else ""
                    code = re.search(r"\bORA-\d{5}\b", driver_message)
                    db_code = getattr(original, "sqlstate", None) or (code[0] if code else None)
                    kind, value = diagnose(driver_message)
                    log = self.current_logs[OperationEnum.EXECUTE_SQL]
                    self.failed_sql.add(self.executed_sql.strip())
                    reason = f"字段引用无效：{value}" if kind == "field" else (value or "数据库执行失败")
                    advice = None
                    if self.candidate_sql.strip() != self.executed_sql.strip():
                        reason = "权限或数据源改写后的 SQL 执行失败，请管理员检查改写规则。"
                    elif kind == "field" and not self.current_assistant and attempt < 3:
                        advice = self.schema_evidence(session, value)
                    elif kind == "syntax":
                        advice = "按当前数据库方言检查语法、别名和分组规则。"
                    elif kind is None:
                        reason = detail[0][:300] if detail else reason
                    decision = ("核对授权表结构并修订 SQL" if kind == "field" else "修订 SQL") if advice and attempt < 3 else "停止自动重试"
                    message = {"attempt": attempt, "candidate_sql": self.candidate_sql, "sql": self.executed_sql,
                               "error": reason, "database_code": db_code, "action": decision}
                    end_log(session, log, full_message=message)
                    self._step_error(session, log)
                    if self.trace_steps:
                        self._emit_step(log, "error", result=f"第 {attempt} 次：{reason}。{decision}")
                        self.active_trace_log = None
                    if not advice:
                        if kind == "field" and self.candidate_sql.strip() == self.executed_sql.strip():
                            raise SingleMessageError(PENDING + f"无法确认字段 {value} 的正确引用。请补充字段所在表或关联条件。") from exc
                        raise SingleMessageError(reason) from exc
                if attempt == 3:
                    raise SingleMessageError(PENDING + reason + "。已达到纠错上限，请确认字段或统计口径。")
                self.change_title = False
                self.sql_message = [*original_messages, HumanPromptMessage(content=(
                    f"修订第 {attempt} 次尝试。原 SQL：{self.candidate_sql}\n诊断：{reason}\n{advice}\n"
                    "保留原问题的分组、筛选和计数口径。依据不足时，按原模板返回 success=false，"
                    "message 写明已有依据，并提出一个具体的澄清问题。"
                ))]
        finally:
            self.change_title = original_title
