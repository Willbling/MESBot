"""Question-scoped metric guidance and advisory checks on already validated SQL."""
import re

from sqlglot import exp, parse_one
from sqlglot.optimizer.scope import traverse_scope

from apps.agent.selection import requirements


ADVICE = {
    "missing_ratio": "核实最终投影，直接输出题目要求的比率，不能只在排序表达式中计算。",
    "zero_fill": "检查比率外层的空值替换，未定义的比率应保持 NULL。",
    "lookup_loss": "检查分组展示字段来自的内连接。仅作说明时用左连接并按事实侧键分组，保留缺失映射。",
    "limited_total": "检查占比分母是否只覆盖限行后的子集。",
    "fanout": "检查无关联条件的连接是否造成重复累计。",
    "distinct_count": "核对是否遗漏按指定对象去重，保留题目同时要求的总计。"
}
REVISE = {"missing_ratio", "zero_fill", "distinct_count"}


def metric_intent(question):
    if not isinstance(question, str):
        return set()
    ops = set(requirements(question))
    if re.search(r"率|占比|比例|百分比|\b(rate|ratio|percentage|share|pct)\b", question, re.I):
        ops.add("ratio")
    if re.search(r"只(?:需|要)?(?:输出|显示|列出|返回)|不(?:用|要|需)(?:显示|输出)|\bonly\b", question, re.I):
        ops.add("restricted")
    if re.search(r"按零|按0|计为|填[为充]?|视为|显示为|默认为|替换为|use zero|default to", question, re.I):
        ops.add("default")
    if re.search(r"仅匹配|只保留匹配|排除未匹配|必须匹配|内连接|inner join|matched only", question, re.I):
        ops.add("matched")
    return ops


def guidance(ops):
    if not ops.intersection({"ratio", "rank", "distinct", "measure", "group", "detail"}):
        return ""
    lines = [
        "按本轮问题核对统计口径，用户明确要求优先。区分事件条数、数量合计和去重对象，"
        "同名不同层级的属性按字段含义及时间粒度选择。"
        "仅用于过滤的多行关系用 EXISTS 或先按关联键去重，同一事件条件须同时满足。"
    ]
    if "matched" not in ops:
        lines.append("仅补充名称、编码或说明的维表用 LEFT JOIN，保留缺失映射的事实记录，"
                     "按事实侧原始键区分不同对象，勿将空说明合并或填成虚构名称。核实键唯一性，避免放大。")
    if "ratio" in ops:
        lines.append("比率按指定粒度汇总分子分母后计算。整体占比的分母涵盖全部符合条件的记录，先算占比再限行。")
        if "default" not in ops:
            lines.append("分母为零或未知时比率返回 SQL NULL，优先用 NULLIF，勿回填零或拼接成孤立的百分号。")
    if "rank" in ops:
        lines.append("按未舍入的目标指标排序，同值按稳定键排序，按要求处理并列。")
        if "restricted" not in ops:
            lines.append("最终 SELECT 必须直接展示排名依据的指标值（含派生比率本身）以及要求的其他列。")
    return "\n".join(lines)


def _columns(node):
    return {c.table.casefold() for c in node.find_all(exp.Column)} if node else set()


def _lookup_risk(query):
    """Only consider leaf lookups, never bridges, filters or measure sources."""
    joins = query.args.get("joins", [])
    if not query.args.get("group"):
        return False
    used = set()
    for key in ("where", "having", "qualify"):
        used.update(_columns(query.args.get(key)))
    for item in query.expressions:
        for agg in item.find_all(exp.AggFunc):
            used.update(_columns(agg))
    for join in reversed(joins):
        alias = join.this.alias_or_name.casefold()
        on = join.args.get("on")
        if (isinstance(join.this, exp.Table) and not join.side and join.kind in ("", "INNER")
                and isinstance(on, exp.EQ) and isinstance(on.left, exp.Column)
                and isinstance(on.right, exp.Column) and alias in _columns(on)
                and alias not in used and "" not in used
                and any(alias in _columns(item) for item in query.expressions)):
            return True
        used.update(_columns(on))
    return False


def review(sql, dialect, ops):
    """Report risks, never rewrite SQL or authorize execution."""
    if not ops.intersection({"ratio", "rank", "distinct", "measure", "group", "detail"}):
        return []
    try:
        root = parse_one(sql, dialect=dialect)
        if not isinstance(root, exp.Select):
            return []
        scopes = list(traverse_scope(root))
    except Exception:
        # Dialect support is narrower than the execution pipeline.
        return []
    risks = []
    if {"rank", "ratio"} <= ops and "restricted" not in ops and not root.is_star:
        order = root.args.get("order")
        if len(scopes) == 1 and order and order.find(exp.Div) and not any(
                item.find(exp.Div) or re.search(r"率|占比|ratio|rate|pct|percent|share", item.alias_or_name, re.I)
                for item in root.expressions):
            risks.append("missing_ratio")
    for scope in scopes:
        query = scope.expression
        if not isinstance(query, exp.Select):
            continue
        if "ratio" in ops and "default" not in ops:
            for item in query.expressions:
                for call in item.find_all(exp.Coalesce):
                    if call.this.find(exp.Div) and any(v.is_number and v.this == "0" for v in call.expressions):
                        risks.append("zero_fill")
        if "matched" not in ops and _lookup_risk(query):
            risks.append("lookup_loss")
        if "ratio" in ops and any(source.expression.args.get("limit") for source in scope.sources.values()
                                  if hasattr(source, "sources")):
            for div in query.find_all(exp.Div):
                if div.expression.find(exp.Window):
                    risks.append("limited_total")
        for join in query.args.get("joins", []):
            if query.find(exp.AggFunc) and (join.kind == "CROSS" or (
                    not join.args.get("on") and not join.args.get("using") and not join.args.get("method"))):
                risks.append("fanout")
    if "distinct" in ops and root.find(exp.Count) and not root.find(exp.Distinct) and len(scopes) == 1:
        risks.append("distinct_count")
    return list(dict.fromkeys(risks))
