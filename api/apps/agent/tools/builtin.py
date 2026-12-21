"""Internal adapters for existing model prompts, data scopes and persistence boundaries."""
from typing import Literal

from pydantic import NonNegativeInt

from apps.chat.models.chat_model import OperationEnum

from .executor import ToolExecutor, ToolResult
from .registry import ToolRegistry

registry = ToolRegistry()


@registry.register("complete_question", operation="COMPLETE_QUESTION")
def complete_question(ctx):
    completion = ctx.service.complete_question(ctx.session)
    reason = getattr(completion, "reason", None)
    if reason in ("model_error", "invalid_output"):
        return ToolResult(completion, "degraded", reason)
    return completion


@registry.register("extract_keywords", operation="EXTRACT_KEYWORDS", source=True)
def extract_keywords(ctx):
    value = ctx.service.extract_keywords(ctx.session)
    return ToolResult(value, "success" if value[1] else "empty")


@registry.register("expand_keywords", source=True)
def expand_keywords(ctx, *, keywords: str):
    return ctx.service.expand_keywords(ctx.session, keywords, *ctx.scope)


@registry.register("search_terms", operation="FILTER_TERMS", source=True)
def search_terms(ctx):
    matches = ctx.service.filter_terminology_template(ctx.session, *ctx.scope)
    return ToolResult(matches, "success" if matches else "empty")


@registry.register("search_sql_examples", operation="FILTER_SQL_EXAMPLE", source=True)
def search_sql_examples(ctx):
    matches = ctx.service.filter_training_template(ctx.session, *ctx.scope)
    return ToolResult(matches, "success" if matches else "empty")


@registry.register("lookup_report_catalog", source=True)
def lookup_report_catalog(ctx):
    return ctx.service.report_lookup_result()


@registry.register("search_tables", operation="CHOOSE_TABLE", source=True)
def search_tables(ctx):
    return ctx.service.choose_table_schema(ctx.session)


@registry.register("get_chat_history", source=True)
def get_chat_history(ctx, *, kind: Literal["sql", "chart"]):
    return ctx.service.history_messages(kind)


@registry.register("get_table_schema", source=True)
def get_table_schema(ctx, *, tables: list | None):
    return ctx.service.chart_schema(ctx.session, tables)


@registry.register("generate_sql", operation="GENERATE_SQL", source=True)
@registry.register("repair_sql", operation="GENERATE_SQL", source=True)
def generate_sql(ctx):
    # The recovery policy has already appended its advice to the original SQL messages.
    yield from ctx.service.generate_sql(ctx.session)


@registry.register("validate_sql", source=True)
def validate_sql(ctx, *, candidate: str):
    return ctx.service.validate_candidate(ctx.session, candidate)


@registry.register("execute_sql", operation="EXECUTE_SQL", source=True)
def execute_sql(ctx, *, candidate: str):
    # No raw driver or caller-provided permission flags. Always re-enter the checked path.
    delivery = ctx.delivery
    if delivery is None:
        raise PermissionError("execute_sql")
    return (yield from ctx.service.execute_candidate(
        ctx.session, candidate, delivery.in_chat, delivery.stream, delivery.finish_step, delivery.json_result,
        delivery.chart_type))


@registry.register("search_columns", source=True)
def search_columns(ctx, *, field: str):
    return ctx.service.schema_evidence(ctx.session, field)


@registry.register("supplement_schema", operation="CHOOSE_TABLE", source=True)
def supplement_schema(ctx, *, reason: str):
    return ctx.service.supplement_schema(ctx.session, reason)


@registry.register("check_candidate_tables", operation="CHOOSE_TABLE", source=True)
def check_candidate_tables(ctx, *, rejected: set):
    return ctx.service.rejected_table_evidence(ctx.session, rejected)


@registry.register("diagnose_sql_error")
def diagnose_sql_error(ctx, *, error: str):
    from apps.agent.workflow import diagnose
    return diagnose(error)


@registry.register("diagnose_unknown_error", source=True)
def diagnose_unknown_error(ctx, *, error: str):
    return ctx.service.diagnose_unknown(error)


@registry.register("count_result", operation="EXECUTE_SQL", source=True)
def count_result(ctx, *, shown: int):
    from apps.agent.cancellation import query_timeout
    from apps.db.db import exec_sql as driver
    from apps.agent.cancellation import query_scope

    s = ctx.service
    sql = s.workflow_state.count_sql
    if not sql or s.current_assistant or s.preset.mode != "preset_roles" or not s.preset.count_total:
        return {"reason": "disabled"}
    log = s._start_step(session=ctx.session, operate=OperationEnum.EXECUTE_SQL,
                        record_id=s.record.id, local_operation=True)
    try:
        with query_scope(s.question_run), query_timeout(s.preset.count_seconds):
            row = driver(ds=s.ds, sql=sql, origin_column=False)["data"][0]
        s.check_stop()
        total = int(row["result_total"])
        if total < shown or total > 9007199254740991:
            raise ValueError("inconsistent count")
        values = {k: str(v) for k, v in row.items() if k != "result_total" and v is not None}
    except Exception as exc:
        s.check_stop()
        s._step_error(ctx.session, log)
        return {"reason": "timeout" if isinstance(exc, TimeoutError) else "failed"}
    s._end_step(session=ctx.session, log=log, full_message={"sql": sql, "count": 1,
                "action": f"匹配 {total} 条记录"})
    return {"total": total, "statistics": values}


@registry.register("report_details", operation="EXECUTE_SQL", source=True)
def report_details(ctx, *, rows: list[dict]):
    """Only derive from the executed SQL and the server's authorized question scope."""
    from apps.datasource.crud.datasource import get_table_obj_by_ds
    from common.utils.data_format import DataFormat
    from common.utils.utils import prepare_for_orjson
    from .report_details import DIALECTS, plan_details, pack_details, scope_stamp

    service = ctx.service
    if not rows or service.current_assistant or service.preset.mode != "preset_roles":
        return {}
    dialect = DIALECTS.get(service.ds.type.lower())
    if not dialect:
        return {"notice": "当前数据源仅展示主表。"}
    log = None
    try:
        allowed = set(service.table_name_list)
        tables = {}
        for item in get_table_obj_by_ds(ctx.session, service.current_user, service.ds):
            name = item.table.table_name
            if name in allowed:
                if name.casefold() in tables:
                    return {"notice": "数据表名称有歧义，仅展示主表。"}
                tables[name.casefold()] = item
        detail_sql = getattr(service.workflow_state, "detail_sql", "")
        max_rows = getattr(service.preset, "detail_rows", 100)
        max_bytes = getattr(service.preset, "detail_mb", 1) * 1024 * 1024
        reasons = []
        plan = plan_details(detail_sql if isinstance(detail_sql, str) and detail_sql else service.executed_sql,
                            dialect, tables, len(rows), service.preset.headers, service.ds, max_rows, reasons)
        if not plan:
            if reasons:
                return {"notice": reasons[0] + "，未追加原表明细。"}
            return {"notice": "当前查询包含不支持展开的结构或范围限制，未追加原表明细。"}
        try:
            stamp = scope_stamp(ctx.session, service.current_user, service.ds, tables, plan.names)
        except ValueError:
            return {"notice": "当前权限范围不支持展开明细，仅展示主表。"}
        log = service._start_step(session=ctx.session, operate=OperationEnum.EXECUTE_SQL,
                                  record_id=service.record.id, local_operation=True)
        original = service.executed_sql
        try:
            result = service.execute_sql(plan.sql)
        finally:
            service.executed_sql = original
        service.check_stop()
        details = prepare_for_orjson(DataFormat.convert_large_numbers_in_object_array(result["data"]))
        report = pack_details(plan, details, rows, max_rows, max_bytes)
        report['scope'] = [service.ds.id, plan.names, stamp]
    except Exception:
        service.check_stop()
        if log is not None:
            service._step_error(ctx.session, log)
        return {"notice": "明细未能加载，主表结果已保留。"}
    service._end_step(session=ctx.session, log=log,
                      full_message={"sql": plan.sql, "count": len(details), "action": "查询报表明细"})
    return report


@registry.register("build_result_schema", operation="BUILD_RESULT_SCHEMA", source=True)
def build_result_schema(ctx, *, keys: list[str]) -> dict:
    from apps.db.db import get_sqlglot_dialect
    from .result_schema import direct_comments, result_schema

    service = ctx.service
    state = service.workflow_state
    log = service._start_step(session=ctx.session, operate=OperationEnum.BUILD_RESULT_SCHEMA,
                              record_id=service.record.id, local_operation=True)
    dialect = get_sqlglot_dialect(service.ds.type)
    comments = direct_comments(service.executed_sql, dialect, state.comments)
    schema = result_schema(keys, state.proposal, comments, service.preset.headers,
                           role_sql=service.executed_sql if service.preset.mode == "preset_roles" else None,
                           dialect="oracle" if service.ds.type == "oracle" else dialect)
    state.schema = schema
    service._end_step(session=ctx.session, log=log, full_message=schema["columns"])
    return schema


@registry.register("generate_chart", operation="GENERATE_CHART", source=True)
def generate_chart(ctx, *, chart_type: str | None, schema: str):
    yield from ctx.service.generate_chart(ctx.session, chart_type, schema)


@registry.register("validate_chart", source=True)
def validate_chart(ctx, *, candidate: str):
    return ctx.service.check_save_chart(session=ctx.session, res=candidate)


@registry.register("rank_tables", source=True)
def rank_tables(ctx, *, tables: list, question: str, keywords: str | None, intent: str | None) -> list:
    s = ctx.service
    return s.table_ranker(tables, question, session=ctx.session, oid=s.current_user.oid,
                          config=s.embedding_config, keywords=keywords, retrieval_question=intent)


@registry.register("search_reports", operation="MATCH_REPORT", source=True)
def search_reports(ctx, *, question: str, intent: str, keywords: str | None):
    from apps.reports.retrieval import retrieve

    s = ctx.service
    oid, ds_id = ctx.scope
    if s.current_assistant or not ds_id or oid != s.current_user.oid:
        raise PermissionError("search_reports")
    log = s._start_step(session=ctx.session, operate=OperationEnum.MATCH_REPORT,
                        record_id=s.record.id, local_operation=True)
    search = intent if question == intent else question + " " + intent
    rows = list(retrieve(ctx.session, oid, ds_id, search, keywords, s.embedding_config))
    s.workflow_state.reports = rows
    tools = ToolExecutor(registry, ctx)
    hits = [tools.call("get_report_detail", index=i, intent=intent).data for i in range(len(rows))]
    checks = tools.call("check_report_dependencies").data
    s._end_step(session=ctx.session, log=log, full_message=[
        {"报表": r["REPORT_NAME"], "编号": r["REPORT_ID"], "命中": reason, "查询": part,
         "关联表": deps, "依赖检测": checks[r["REPORT_ID"]]}
        for r, reason, part, deps in hits])
    return ToolResult((hits, checks), "success" if rows else "empty")


@registry.register("get_report_detail", source=True)
def get_report_detail(ctx, *, index: NonNegativeInt, intent: str) -> tuple:
    from apps.reports.retrieval import query_part
    from apps.datasource.schema_health import sql_dependencies

    # The caller can only select a hit of this question, never an arbitrary report ID.
    row, reason = ctx.service.workflow_state.reports[index]
    part, dependencies = query_part(row, intent)
    names = sql_dependencies(row.payload.get(part, ""), ctx.service.ds.type)
    return row.payload, reason, part, sorted(set(dependencies) | names)


@registry.register("check_report_dependencies", source=True)
def check_report_dependencies(ctx) -> dict:
    from apps.datasource.schema_health import report_health, report_status_context

    rows = ctx.service.workflow_state.reports
    if not rows:
        return {}
    context = report_status_context(ctx.session, ctx.service.ds)
    return {row.payload["REPORT_ID"]: report_health(row.payload, *context) for row, _ in rows} if context else {}
