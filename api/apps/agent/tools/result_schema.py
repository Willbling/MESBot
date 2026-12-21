"""Local table metadata. Never rename row keys or trust model-provided column order."""
import re
from collections import Counter

from sqlglot import exp, parse_one


def chinese(value, limit=48):
    if not isinstance(value, str):
        return ""
    text = value.strip()
    if (len(text) > limit or re.search(r"[\x00-\x1f]", text) or text.startswith(("=", "+", "-", "@"))
            or not re.search(r"[\u3400-\u9fff]", text)):
        return ""
    return text


def direct_comments(sql, dialect, comments):
    """Only bind direct column projections from unambiguous physical tables."""
    if not sql or not comments:
        return {}
    try:
        tree = parse_one(sql, read=dialect)
        if not isinstance(tree, exp.Select) or tree.find(exp.CTE):
            return {}
        sources = [tree.args.get("from_") or tree.args.get("from"), *(tree.args.get("joins") or [])]
        if any(not node or not isinstance(node.this, exp.Table) for node in sources):
            return {}
        aliases = {node.this.alias_or_name.casefold(): node.this.name.casefold() for node in sources}
        names = {}
        for item in tree.expressions:
            column = item.this if isinstance(item, exp.Alias) else item
            if not isinstance(column, exp.Column):
                continue
            table = aliases.get(column.table.casefold()) if column.table else (
                next(iter(aliases.values())) if len(sources) == 1 else None)
            entry = comments.get((table, column.name.casefold()))
            if entry:
                names[item.alias_or_name.casefold()] = entry
        return names
    except Exception:
        # Unsupported dialects or complex expressions must not invalidate a successful query.
        return {}


def result_schema(keys, proposal, comments, mode, *, role_sql=None, dialect=None):
    suggested = {}
    columns = proposal.get("columns")
    if isinstance(columns, list):
        for item in columns:
            if isinstance(item, dict) and isinstance(item.get("value"), str):
                key = item["value"].strip().strip('"\x60[]').casefold()
                suggested[key] = "" if key in suggested else chinese(item.get("name"))
    roles = {}
    if role_sql and mode == "auto":
        from .field_roles import resolve_field_roles
        roles = resolve_field_roles(role_sql, dialect, suggested)
    counts = Counter(key.casefold() for key in keys)
    used = set()
    labels = []
    for key in keys:
        normalized = key.casefold()
        info = {}
        label, source = key.upper(), "raw"
        if mode != "raw" and counts[normalized] == 1:
            if chinese(key):
                label, source = key, "alias"
            elif normalized in roles:
                label, source, info = roles[normalized]
            elif normalized in comments:
                label, source = comments[normalized]
            elif mode == "auto" and suggested.get(normalized):
                label, source = suggested[normalized], "model"
        base, suffix = label, 1
        while label in used:
            suffix += 1
            label = f"{base} ({suffix})"
        used.add(label)
        labels.append({"value": key, "name": label, "source": source, **info})
    return {"type": "table", "title": chinese(proposal.get("result_title"), 80),
            "columns": labels, "schema_version": 1}


def collect_comments(target, tables):
    for table in tables:
        for field in table.get("fields", []):
            key = (table["table_name"].casefold(), field["field_name"].casefold())
            for source in ("custom_comment", "field_comment"):
                label = chinese(field.get(source))
                if label:
                    target[key] = (label, source)
                    break
