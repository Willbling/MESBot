"""Resolve names from direct projections only. Never modify the query or result keys."""
import re
from collections import Counter, defaultdict

from sqlglot import exp, parse_one


# (dimension, projected field): (identity column, foreign-key roles, explicit result aliases)
_ROLES = {
    ("sys_process", "process_name"): (
        "process_id",
        {"next_process": "下一工序名称", "next_process_id": "下一工序名称",
         "rp_process_id": "维修工序名称", "repair_process_id": "维修工序名称",
         "duty_process_id": "责任工序名称", "start_process_id": "开始工序名称",
         "end_process_id": "结束工序名称", "wip_process": "在制工序名称"},
        {"current_process_name": "当前工序名称", "current_process": "当前工序名称",
         "curr_process_name": "当前工序名称", "next_process_name": "下一工序名称",
         "next_process": "下一工序名称", "repair_process_name": "维修工序名称",
         "defect_process_name": "不良发生工序"},
    ),
    ("sys_emp", "emp_name"): (
        "emp_id",
        {"repair_emp_id": "维修人员", "test_emp_id": "测试人员", "update_userid": "更新人员",
         "update_user_id": "更新人员", "create_userid": "创建人员", "receive_emp_id": "接收人员"},
        {"repair_emp_name": "维修人员", "test_emp_name": "测试人员",
         "update_emp_name": "更新人员", "operator_name": "操作人员"},
    ),
    ("sys_part", "part_no"): (
        "part_id",
        {"item_part_id": "组件料号", "board_part_id": "连板料号"},
        {"item_part_no": "组件料号", "component_part_no": "组件料号",
         "parent_part_no": "成品料号", "product_part_no": "成品料号"},
    ),
}


def _equalities(node):
    # Do not infer identity through OR, NOT, functions, subqueries or literal filters.
    if isinstance(node, exp.Paren):
        yield from _equalities(node.this)
    elif isinstance(node, exp.And):
        yield from _equalities(node.this)
        yield from _equalities(node.expression)
    elif isinstance(node, exp.EQ) and all(isinstance(v, exp.Column) for v in (node.this, node.expression)):
        yield node.this, node.expression
        yield node.expression, node.this


def _join_role(table, field, foreign_keys):
    if field == "process_id":
        if table == "g_sn_status":
            return "当前工序名称"
        if table == "g_sn_defect":
            return "不良发生工序"
    if field == "part_id" and table in ("g_wo_bom", "sys_bom_info"):
        return "成品料号"
    return foreign_keys.get(field)


def resolve_field_roles(sql, dialect, suggestions):
    """Map normalized output keys to role labels and safe, display-only provenance."""
    if not sql:
        return {}
    try:
        tree = parse_one(sql, read=dialect)
        if not isinstance(tree, exp.Select) or tree.find(exp.CTE):
            return {}
        joins = tree.args.get("joins") or []
        sources = [tree.args.get("from_") or tree.args.get("from"), *joins]
        if any(not node or not isinstance(node.this, exp.Table) for node in sources):
            return {}
        aliases = {node.this.alias_or_name.casefold(): node.this.name.casefold() for node in sources}
        if len(aliases) != len(sources):
            return {}
        links = defaultdict(set)
        predicates = [join.args.get("on") for join in joins]
        if tree.args.get("where"):
            predicates.append(tree.args["where"].this)
        for predicate in predicates:
            for left, right in _equalities(predicate):
                dest, origin = left.table.casefold(), right.table.casefold()
                if dest != origin and dest in aliases and origin in aliases:
                    links[dest, left.name.casefold()].add((origin, right.name.casefold()))

        counts = Counter(item.alias_or_name.casefold() for item in tree.expressions)
        projections = defaultdict(list)
        for item in tree.expressions:
            col = item.this if isinstance(item, exp.Alias) else item
            key = item.alias_or_name.casefold()
            if not isinstance(col, exp.Column) or not key or counts[key] != 1:
                continue
            alias = col.table.casefold() or (next(iter(aliases)) if len(aliases) == 1 else "")
            if alias in aliases:
                projections[aliases[alias], col.name.casefold()].append((key, alias))

        roles = {}
        for (table, field), group in projections.items():
            rule = _ROLES.get((table, field))
            repeated = len({a for _, a in group}) > 1
            labels = [suggestions.get(k) for k, _ in group]
            distinct = (repeated and len(set(labels)) == len(group)
                        and all(name and not re.search(r"\d+[)）]?$", name) for name in labels))
            for key, alias in group:
                label = via = None
                source = "role_alias"
                if rule:
                    identity, foreign_keys, explicit = rule
                    matches = links[alias, identity]
                    if len(matches) > 1:
                        continue
                    label = explicit.get(key)
                    if matches:
                        origin, fk = next(iter(matches))
                        joined = _join_role(aliases[origin], fk, foreign_keys)
                        if joined and label and label != joined:
                            continue
                        if joined:
                            label, source = joined, "role_join"
                            if re.fullmatch(r"[a-z_][a-z0-9_]*", aliases[origin]):
                                via = f"{aliases[origin]}.{fk}".upper()
                if not label and distinct:
                    label, source = suggestions[key], "role_model"
                if label:
                    info = {"origin": f"{table}.{field}".upper()} if rule else {}
                    if via:
                        info["via"] = via
                    roles[key] = label, source, info
        return roles
    except Exception:
        # Header enrichment must not invalidate a successful query.
        return {}
