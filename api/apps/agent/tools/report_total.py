"""Bounded result counts derived exclusively from the final, authorized statement."""
import re

from sqlglot import exp, parse

from .report_details import DIALECTS

# Only remove a matching system cap. Ambiguous top-N and explicit limits stay intact.
EXPLICIT = re.compile(r"top\s*\d*|limit\s*\d+|(?:前|后|最[近新早高低大小]|只取|只要|仅取|显示|返回|第)\s*[零一二两三四五六七八九十百千万\d,]+|\d+\s*(?:行|条记录)|(?:first|last)\s+\d+", re.I)
METRICS = {
    "serial_number": ("sn", "COUNT"), "sn": ("sn", "COUNT"),
    "process_id": ("process", "COUNT"), "work_order": ("wo", "COUNT"),
    "elapsed_minutes": ("minutes", "AVG"), "duration_minutes": ("minutes", "AVG"),
    "elapsed_seconds": ("seconds", "AVG"), "duration_seconds": ("seconds", "AVG"),
}


def count_plan(sql, dialect, cap, question, metrics):
    statements = parse(sql, read=dialect)
    if len(statements) != 1 or not isinstance(statements[0], exp.Select):
        return None
    tree = statements[0]
    if any(tree.args.get(k) for k in ("offset", "locks", "into", "qualify")):
        return None
    if tree.find(exp.Window):
        return None
    rownums = [c for c in tree.find_all(exp.Column) if c.name.lower() == "rownum"]
    if rownums:
        # Oracle 11g commonly puts the cap alongside outer WHERE filters.
        if dialect != "oracle" or len(rownums) != 1 or tree.args.get("limit") or not tree.args.get("where"):
            return None
        column = rownums[0]
        if column.table or column.this.args.get("quoted"):
            return None
        predicates = list(tree.args["where"].this.flatten()) if isinstance(
            tree.args["where"].this, exp.And) else [tree.args["where"].this]
        bound = column.parent
        if (not isinstance(bound, exp.LTE) or bound.this is not column or not any(p is bound for p in predicates)
                or not isinstance(bound.expression, exp.Literal) or not bound.expression.is_int
                or int(bound.expression.this) != cap):
            return None
        remaining = [p for p in predicates if p is not bound]
        tree.set("where", exp.Where(this=exp.and_(*remaining)) if remaining else None)
    limit = tree.args.get("limit")
    if EXPLICIT.search(re.sub(r"最近\s*\d+\s*(?:天|小时|分钟|周|个月|年)", "", question)):
        return None
    if limit:
        n = limit.args.get("count") or limit.expression
        options = limit.args.get("limit_options")
        if (not isinstance(n, exp.Literal) or not n.is_int or int(n.this) != cap
                or options and (options.args.get("percent") or options.args.get("with_ties"))):
            return None
        tree.set("limit", None)
    full = tree.sql(dialect=dialect, comments=False) if limit or rownums else sql
    tree.set("order", None)
    measures = ["COUNT(*) AS result_total"]
    seen = set()
    if metrics and not (tree.args.get("group") or tree.args.get("distinct") or tree.find(exp.AggFunc)):
        for item in tree.expressions:
            key = item.alias_or_name
            kind, op = METRICS.get(key.lower(), (None, None))
            if not kind or kind in seen:
                continue
            seen.add(kind)
            col = item.args.get("alias") if isinstance(item, exp.Alias) else item.this
            if not isinstance(col, exp.Identifier):
                continue
            ref = "r." + col.sql(dialect=dialect)
            if op == "COUNT":
                measures.append(f"COUNT(DISTINCT {ref}) AS n_{kind}")
            else:
                measures.extend([f"AVG({ref}) AS avg_{kind}", f"MAX({ref}) AS max_{kind}"])
    source = tree.sql(dialect=dialect, comments=False)
    return "SELECT " + ", ".join(measures) + " FROM (" + source + ") r", full


def report_result(flow, service, rows):
    p = service.preset
    cap = p.main_rows if service.enable_sql_row_limit else None
    shown = rows[:cap]
    info = {"version": 1, "summary": p.summary, "metrics": p.metrics,
            "shown": len(shown), "cap": cap, "detail_limit": p.detail_rows}
    detail_sql = service.executed_sql
    if cap and len(rows) >= cap:
        info["reached"] = True
        try:
            dialect = DIALECTS.get(service.ds.type.lower())
            plan = count_plan(detail_sql, dialect, cap, service.chat_question.question or "",
                              p.summary and p.metrics) if dialect and not service.current_assistant else None
        except Exception:
            plan = None
        if not plan:
            info["reason"] = "limited"
            return info
        count_sql, detail_sql = plan
        service.workflow_state.count_sql = count_sql
        service.workflow_state.detail_sql = detail_sql
        if len(rows) > cap or detail_sql == service.executed_sql:
            info["total"] = len(rows)
        elif p.count_total:
            info.update(flow.tools.call("count_result", shown=len(shown)).data)
        else:
            info["reason"] = "disabled"
    if p.details and shown:
        detail = flow.tools.call("report_details", rows=shown).data
        if info.get("reached"):
            detail.pop("count", None)
            detail.pop("count_key", None)
        info.update(detail)
    return info
