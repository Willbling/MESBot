"""One bounded projection of a successful, permission-filtered statement."""
import re
from dataclasses import dataclass

import orjson
from sqlglot import exp, parse

from .result_schema import chinese

MAX_ROWS = 100
MAX_BYTES = 1024 * 1024
DIALECTS = {"oracle": "oracle", "mysql": "mysql", "pg": "postgres", "postgresql": "postgres",
            "sqlite": "sqlite", "sqlserver": "tsql"}
PRIVATE = re.compile(r"password|passwd|pwd|secret|token|credential|private_key|api_key|密码|口令|密钥", re.I)
IDENT = re.compile(r"[A-Za-z_][A-Za-z0-9_$#]*")


@dataclass
class Plan:
    sql: str
    columns: list
    groups: list
    aggregate: bool
    count_key: str | None
    names: list[str]


def _unwrap(tree, size):
    """Discard only row-preserving projections. Never lift filters across aggregation."""
    depth = 0
    while True:
        base = tree.args.get("from_") or tree.args.get("from")
        source = base.this if base else None
        ctes = tree.args.get("with_") or tree.args.get("with")
        if not ctes and not isinstance(source, exp.Subquery):
            return tree, None
        if depth >= 8:
            return None, "查询嵌套超过 8 层"
        allowed = {"from", "from_", "expressions", "order", "with", "with_", "limit"}
        if any(value and key not in allowed for key, value in tree.args.items()):
            return None, "外层查询含筛选、关联或分组，无法保留原始范围"
        if tree.args.get("limit"):
            limit = tree.args["limit"]
            n = limit.args.get("count") or limit.expression
            options = limit.args.get("limit_options")
            if (depth or not isinstance(n, exp.Literal) or not n.is_int or size >= int(n.this)
                    or options and (options.args.get("percent") or options.args.get("with_ties"))):
                return None, "查询存在可能截断结果的行数限制"
        if any(not isinstance(node, (exp.Column, exp.Star, exp.Identifier))
               for col in tree.expressions for node in col.walk()):
            return None, "外层查询含计算或重命名字段，无法直接追溯"
        order = tree.args.get("order")
        if order and any(not isinstance(item.this, (exp.Column, exp.Literal)) for item in order.expressions):
            return None, "外层排序包含复杂表达式"
        if ctes:
            if (ctes.args.get("recursive") or len(ctes.expressions) != 1 or not isinstance(source, exp.Table)
                    or source.db or source.catalog or source.name != ctes.expressions[0].alias
                    or any(v and k not in {"this", "alias"} for k, v in source.args.items())):
                return None, "公共表表达式包含递归或多个来源"
            wrapper = ctes.expressions[0]
            if any(not t.db and t.name.casefold() == source.name.casefold()
                   for t in wrapper.this.find_all(exp.Table)):
                return None, "公共表表达式存在同名引用"
        else:
            wrapper = source
        if (any(v and k not in {"this", "alias"} for k, v in wrapper.args.items())
                or not isinstance(wrapper.this, exp.Select)):
            return None, "子查询含集合运算或特殊限定"
        tree = wrapper.this
        if tree.args.get("limit") or tree.args.get("offset"):
            return None, "内层查询存在分页或限行"
        depth += 1


def _select(sql, dialect, size, reasons=None):
    statements = parse(sql, read=dialect)
    if len(statements) != 1 or not isinstance(statements[0], exp.Select):
        return
    tree, reason = _unwrap(statements[0], size)
    if tree is not None:
        if len(list(tree.find_all(exp.Select))) != 1:
            reason = "筛选条件、字段或关联中含子查询"
        elif tree.find(exp.Window):
            reason = "查询使用窗口函数"
        elif tree.args.get("having") or tree.args.get("qualify"):
            reason = "查询包含分组后或窗口筛选"
    if reason:
        if reasons is not None:
            reasons.append(reason)
        return
    if (tree.find(exp.Pivot) or tree.find(exp.TableSample) or tree.find(exp.GroupingSets)
            or any(tree.args.get(key) for key in ("with", "with_", "having", "qualify", "offset",
                                                  "locks", "into", "connect", "match", "sample"))):
        return
    limit = tree.args.get("limit")
    if limit:
        n = limit.args.get("count") or limit.expression
        if not isinstance(n, exp.Literal) or not n.is_int or size >= int(n.this):
            return
    return tree


def physical_columns(ds, tables, names):
    """Read only column metadata for referenced, enabled Oracle tables."""
    if ds.type.lower() != "oracle":
        return {}
    from sqlalchemy import text
    from apps.db.db import get_session, cancellable_query

    try:
        params, predicates = {}, []
        for i, name in enumerate(sorted(set(names))):
            obj = tables[name.casefold()]
            params.update({f"o{i}": obj.schema, f"t{i}": obj.table.table_name})
            predicates.append(f"(owner=:o{i} AND table_name=:t{i})")
        query = "SELECT table_name,column_name FROM all_tab_columns WHERE (" + " OR ".join(predicates)
        query += ") AND column_id IS NOT NULL ORDER BY table_name,column_id"
        order = {}
        with get_session(ds) as session, cancellable_query(session, sqlalchemy=True):
            for table, column in session.execute(text(query), params):
                order.setdefault(table.casefold(), []).append(column)
        return order
    except Exception:
        return {}


def source_info(tree, source):
    alias = source.alias_or_name
    names = {t.alias_or_name.casefold(): t.name.upper() for t in tree.find_all(exp.Table)}
    name = source.name.upper()
    title = name
    links = []
    for join in tree.args.get("joins") or []:
        if join.this is not source:
            continue
        condition = join.args.get("on") or tree.args.get("where")
        if not condition:
            continue
        for eq in condition.find_all(exp.EQ):
            left, right = eq.this, eq.expression
            if not isinstance(left, exp.Column) or not isinstance(right, exp.Column):
                continue
            if left.table.casefold() == alias.casefold():
                left, right = right, left
            if right.table.casefold() == alias.casefold() and left.table.casefold() in names:
                links.append(f"{names[left.table.casefold()]}.{left.name.upper()} → {name}.{right.name.upper()}")
    if links:
        title += " · " + "，".join(links)
    return {"table": name, "alias": alias, "title": title}


def plan_details(sql, dialect, tables, size, headers, ds=None, max_rows=MAX_ROWS, reasons=None):
    tree = _select(sql, dialect, size, reasons)
    if tree is None:
        return
    aggregate = bool(tree.args.get("group") or tree.find(exp.AggFunc) or tree.args.get("distinct"))
    if not aggregate and not tree.args.get("where") and not tree.args.get("joins"):
        return
    base = tree.args.get("from_") or tree.args.get("from")
    joins = tree.args.get("joins") or []
    if not base or any(not (j.args.get("on") or j.args.get("using") or
                             (not j.args.get("kind") and tree.args.get("where"))) for j in joins):
        return
    sources = [base.this, *(j.this for j in joins)]
    if len(sources) > 8 or len(sources) != len(list(tree.find_all(exp.Table))):
        return
    counts = [item.alias_or_name.casefold() for item in tree.expressions
              if isinstance(item, exp.Alias) and isinstance(item.this, exp.Count)
              and isinstance(item.this.this, exp.Star)]
    if (tree.args.get("distinct") or tree.find(exp.Filter) or tree.find(exp.Rollup) or tree.find(exp.Cube)
            or any(c.name.lower() == "rownum" for c in tree.find_all(exp.Column))):
        counts = []
    expressions, groups, columns, seen = [], [], [], set()
    order = physical_columns(ds, tables, [s.name for s in sources]) if ds else {}
    keys = set()
    for source in sources:
        if not isinstance(source, exp.Table) or not isinstance(source.this, exp.Identifier) or source.catalog:
            return
        table = tables.get(source.name.casefold())
        alias = source.alias_or_name
        if (not table or not IDENT.fullmatch(alias) or alias.casefold() in seen
                or source.name != table.table.table_name and source.this.args.get("quoted")
                or source.db and source.db.casefold() != (table.schema or "").casefold()
                or source.args.get("alias") and source.args["alias"].args.get("columns")):
            return
        seen.add(alias.casefold())
        prefix = source.args["alias"].this if source.args.get("alias") else source.this
        physical = order.get(source.name.casefold(), [])
        positions = {name: i for i, name in enumerate(physical)}
        start = len(expressions)
        used = set()
        for field in sorted(table.fields or [], key=lambda f: (positions.get(f.field_name, 10000), field_order(f))):
            name = field.field_name
            comment = field.custom_comment or field.field_comment or ""
            if (not name or PRIVATE.search(f"{name} {comment} {field.field_comment}") or
                    re.search(r"BLOB|BINARY|RAW|CLOB|BYTEA|IMAGE|LONG|XMLTYPE", field.field_type or "", re.I)):
                continue
            key = (name if len(sources) == 1 else f"{alias}_{name}").lower()
            if key in keys or (len(sources) > 1 and len(key.encode()) > 30):
                key = f"c{len(expressions)}_{name[:8].lower()}"
            if key in keys:
                return
            keys.add(key)
            column = exp.Column(this=exp.to_identifier(name, quoted=True), table=prefix.copy())
            expressions.append(column if key == name.lower() else exp.alias_(column, key, quoted=True))
            label = chinese(field.custom_comment) or chinese(field.field_comment)
            base_name = label if label and headers != "raw" else name.upper()
            if base_name.startswith(("=", "-", "+", "@")):
                base_name = "字段 " + key
            value, number = base_name, 1
            while value in used:
                number += 1
                value = f"{base_name} ({number})"
            used.add(value)
            columns.append({"value": key, "name": value, "raw": name.upper(),
                            "zh": value if headers != "raw" else label or value})
        if len(expressions) == start or len(expressions) > 1000:
            return
        groups.append({**source_info(tree, source), "start": start, "end": len(expressions)})
    if (len(sources) == 1 and physical and sources[0].db == table.schema
            and physical == [f["raw"] for f in columns]):
        expressions = [exp.Star()]
    tree.set("expressions", expressions)
    for key in ("group", "distinct", "order", "limit", "hint"):
        tree.set(key, None)
    query = tree.limit(max_rows + 1).sql(dialect=dialect, comments=False, pretty=True)
    return Plan(query, columns, groups, aggregate, counts[0] if len(counts) == 1 else None,
                sorted({tables[s.name.casefold()].table.table_name for s in sources}))


def pack_details(plan, rows, primary, max_rows=MAX_ROWS, max_bytes=MAX_BYTES):
    keys = [column["value"] for column in plan.columns]
    detail = []
    remaining = max_bytes
    for row in rows[:max_rows]:
        values = [row[key] for key in keys]
        remaining -= len(orjson.dumps(values))
        if remaining < 0:
            break
        detail.append(values)
    truncated = len(rows) > len(detail)
    report = {"groups": plan.groups, "columns": plan.columns, "rows": detail,
              "aggregate": plan.aggregate, "truncated": truncated}
    if plan.count_key:
        counts = [next((v for k, v in row.items() if k.casefold() == plan.count_key), None)
                  for row in primary]
        if counts and all(str(v).isdigit() and len(str(v)) < 16 for v in counts):
            total = sum(int(v) for v in counts)
            if total <= 9007199254740991:
                report.update(count=total, count_key=plan.count_key)
    return report


def scope_stamp(session, user, ds, tables, names):
    """Bind a saved projection to the workspace, visible columns and row rules."""
    from hashlib import sha256
    from apps.datasource.crud.permission import get_row_permission_filters

    if not ds.enabled or ds.oid != user.oid:
        raise ValueError("source unavailable")
    visible = []
    for name in names:
        obj = tables[name.casefold()]
        visible.append((obj.schema, obj.table.id, obj.table.table_name,
                        sorted((f.id, f.field_name) for f in obj.fields or [])))
    filters = get_row_permission_filters(session, user, ds, tables=names)
    if filters:
        # A model-applied row filter is not independent authorization for a wider projection.
        raise ValueError("row restrictions")
    return sha256(orjson.dumps([ds.id, user.oid, user.id, visible])).hexdigest()


def field_order(field):
    index = getattr(field, "field_index", None)
    return index is None, index or 0


def restore_columns(report, sql, dialect, tables, physical=None):
    """Recover pre-upgrade projections by SQL alias, moving values with their headers."""
    if not sql or all(g.get("table") for g in report["groups"]):
        return report
    try:
        tree = parse(sql, read=dialect)[0]
        sources = [tree.args.get("from_") or tree.args.get("from"), *(tree.args.get("joins") or [])]
        aliases = {src.this.alias_or_name.casefold(): tables[src.this.name.casefold()] for src in sources}
        projections = {p.alias_or_name.casefold(): p.this for p in tree.expressions if isinstance(p, exp.Alias)}
        columns, order, groups = [], [], []
        for source, group in zip(sources, report["groups"], strict=True):
            groups.append({**group, **source_info(tree, source.this)})
            positions = (physical or {}).get(source.this.name.casefold(), [])
            items = []
            for i in range(group["start"], group["end"]):
                c = report["columns"][i]
                col = projections[c["value"]]
                table = aliases[col.table.casefold()]
                field = next(f for f in table.fields if f.field_name == col.name)
                items.append(((positions.index(col.name) if col.name in positions else 10000, field_order(field)), i, {**c, "raw": col.name.upper(),
                              "zh": chinese(field.custom_comment) or chinese(field.field_comment) or c["name"]}))
            for _, i, column in sorted(items):
                order.append(i)
                columns.append(column)
        return {**report, "groups": groups, "columns": columns, "rows": [[row[i] for i in order] for row in report["rows"]]}
    except Exception:
        return report


def detail_view(report, session, record_id, cache, dialect, tables, ds):
    from sqlalchemy import select
    from apps.chat.models.chat_model import ChatLog
    from sqlbot_xpack.config.model import SysArgModel

    view = {k: v for k, v in report.items() if k != "scope"}
    if not record_id:
        return view
    if "show_sql" not in cache:
        value = session.execute(select(SysArgModel.pval).where(
            SysArgModel.pkey == "chat.show_sql").order_by(SysArgModel.id.desc()).limit(1)).scalar()
        cache["show_sql"] = str(value).lower() == "true"
    legacy = not all(g.get("table") for g in view["groups"])
    if cache["show_sql"] or legacy:
        message = session.execute(select(ChatLog.messages).where(
            ChatLog.pid == record_id, ChatLog.tool_name == "report_details"
        ).order_by(ChatLog.id.desc()).limit(1)).scalar()
        sql = message.get("sql") if isinstance(message, dict) else None
        if legacy:
            key = ("order", ds.id, tuple(report["scope"][1]))
            if key not in cache:
                cache[key] = physical_columns(ds, tables, report["scope"][1])
            view = restore_columns(view, sql, dialect, tables, cache[key])
        if sql and cache["show_sql"]:
            view["sql"] = sql
    return view


def visible_report(report, session, user, cache=None, record_id=None):
    if "links" in report:
        report = {k: v for k, v in report.items() if k != "links"}
    if session is not None and any(k in report for k in ("raw_scope", "groups")):
        from apps.agent.config import load_preset
        known = {} if cache is None else cache
        if "details_enabled" not in known:
            preset = load_preset(session)
            known["details_enabled"] = preset.details and preset.mode == "preset_roles"
        if not known["details_enabled"]:
            hidden = {"raw_scope", "links", "groups", "rows", "columns", "scope"}
            return {k: v for k, v in report.items() if k not in hidden}
    if not report.get("groups"):
        return report
    from apps.datasource.crud.datasource import get_ds, get_table_obj_by_ds

    denied = {"version": 1, "notice": "明细的可见范围已变化或无法确认，请重新查询。"}
    try:
        ds_id, names, stamp = report["scope"]
        key = (ds_id, tuple(names))
        known = {} if cache is None else cache
        if key not in known:
            ds = get_ds(session, ds_id)
            if not ds or not ds.enabled or ds.oid != user.oid:
                return denied
            pool = get_table_obj_by_ds(session, user, ds)
            tables = {obj.table.table_name.casefold(): obj for obj in pool}
            known[key] = (scope_stamp(session, user, ds, tables, names), DIALECTS.get(ds.type.lower()), tables, ds)
        current, dialect, tables, ds = known[key]
        if current == stamp:
            return detail_view(report, session, record_id, known, dialect, tables, ds)
    except Exception:
        return denied
    return denied
