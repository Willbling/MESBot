"""Question-scoped selection over the already authorized metadata projection."""
import re
from collections import defaultdict
from dataclasses import dataclass, field

from sqlglot import exp, parse_one
from sqlglot.optimizer.scope import traverse_scope

from apps.db.db import get_sqlglot_dialect


# Strip presentation suffixes only. A shared stem is retrieval evidence, never a join.
_SUFFIX = re.compile(r"(?:名称|名稱|名字|描述|说明|說明|编号|編號|代码|代碼|编码|[ _-]?(?:name|description|desc|code|no|id))+$", re.I)
_ID = re.compile(r"(?:编号|編號|编码|代码|代碼|id)$", re.I)
_IDENTIFIER = re.compile(r"[\w$#]+")


def requirements(text):
    """Recognize requested operations, without retaining filter values or question text."""
    cues = {
        "group": r"按|每个|各|分组|分組|\b(?:by|per|each)\b",
        "time": r"日期|时间|时段|年|月|日|\d{4}[-/]\d{1,2}|\b(?:date|time|week|month|year)\b",
        "detail": r"明细|明細|逐条|列出|哪些|\b(?:details?|list)\b",
        "rank": r"排名|排行|前\s*\d|最[高低多少]|\b(?:rank|top|bottom)\b",
        "distinct": r"去重|不重复|\b(?:distinct|unique)\b",
        "measure": r"数量|次数|合计|总计|平均|率|\b(?:sum|count|average|rate)\b",
    }
    return [key for key, pattern in cues.items() if re.search(pattern, text, re.I)]


def labels(column):
    name = column["field_name"]
    note = column.get("custom_comment") or column.get("field_comment") or ""
    for value in (name, *re.split(r"[，,、。；;（( /]", note[:120])):
        stem = _SUFFIX.sub("", value).strip().casefold()
        if 2 <= len(stem) <= 40:
            yield stem


def mentions(text, token):
    if token.isascii():
        return re.search(r"(?<![a-z0-9_])" + re.escape(token) + r"(?![a-z0-9_])", text) is not None
    return token in text


def report_edges(sql, db_type, schema, visible):
    """Only direct column equalities in one SELECT scope. Never run template SQL."""
    if not sql or len(sql) > 65536:
        return set()
    result = set()
    try:
        code = re.sub(r"\[\s*(?:AND|OR)\b[^\]]*\]", " ", sql, flags=re.I)
        dialect = get_sqlglot_dialect(db_type) or {"oracle": "oracle", "pg": "postgres",
                                                   "postgresql": "postgres"}.get(db_type.lower())
        tree = parse_one(code, dialect=dialect)
        if not isinstance(tree, exp.Query):
            return set()
        for scope in traverse_scope(tree):
            aliases = {}
            for alias, (_, source) in scope.selected_sources.items():
                if not isinstance(source, exp.Table) or source.catalog:
                    continue
                if source.db and source.db.casefold() != schema.casefold():
                    continue
                aliases[alias] = source.name.casefold()
            query = scope.expression
            predicates = [j.args.get("on") for j in query.args.get("joins") or []]
            if query.args.get("where"):
                predicates.append(query.args["where"].this)
            while predicates:
                node = predicates.pop()
                if isinstance(node, exp.And):
                    predicates.extend([node.left, node.right])
                    continue
                if isinstance(node, exp.Paren):
                    predicates.append(node.this)
                    continue
                if not isinstance(node, exp.EQ):
                    continue
                pair = []
                for col in (node.left, node.right):
                    if isinstance(col, exp.Column) and not col.db and not col.catalog:
                        key = (aliases.get(col.table), col.name.casefold())
                        if key in visible:
                            pair.append(visible[key])
                if len(pair) == 2 and pair[0][0] != pair[1][0]:
                    result.add((*pair[0], *pair[1]))
    except Exception:
        # Non-standard or ambiguous report templates must not break ordinary retrieval.
        return set()
    return result


@dataclass
class Selection:
    operations: list = field(default_factory=list)
    tables: list = field(default_factory=list)
    reasons: dict = field(default_factory=dict)
    links: list = field(default_factory=list)
    omitted: list = field(default_factory=list)
    attributes: dict = field(default_factory=dict)

    def trace(self):
        return dict(operations=self.operations, selected=[t["table_name"] for t in self.tables], evidence=self.reasons,
                    paths=self.links, attributes=self.attributes, over_budget=self.omitted[:20])


def plan(tables, ranked, fallback, question, intent, limit, *, relations=(), reports=(),
         db_type="", schema="", diagnostic="", existing=()):
    """Reserve explicit objects and requested attributes, including paths up to two edges."""
    result = Selection(operations=requirements(question))
    by_name = {t["table_name"]: t for t in tables if t["fields"]}
    visible, ports = {}, {}
    raw = question.casefold()
    text = (question + "\n" + intent).casefold()
    requested = set(_IDENTIFIER.findall(diagnostic[:4000].casefold()))
    priority = {}
    attributes = defaultdict(list)
    identifiers = set()
    existing = set(existing)

    def prefer(name, weight, reason):
        if weight > priority.get(name, (0, ""))[0]:
            priority[name] = weight, reason

    for name, table in by_name.items():
        if mentions(raw, name.casefold()):
            prefer(name, 100, "explicit")
        if name.casefold() in requested:
            prefer(name, 95, "missing_table")
        head = re.split(r"[，,。；;（( ]", table.get("table_comment") or "")[0].casefold()
        if table.get("table_comment") and table["table_comment"].casefold() in raw:
            prefer(name, 99, "explicit_comment")
        if len(head) >= 2 and mentions(raw, head):
            prefer(name, 82, "subject")
        for col in table["fields"]:
            key = col["field_name"]
            visible[name.casefold(), key.casefold()] = (name, key)
            note = col.get("custom_comment") or col.get("field_comment") or ""
            if _ID.search(key) or _ID.search(note.strip()):
                identifiers.add((name, key))
            if col.get("field_id") is not None:
                ports[str(table["id"]), str(col["field_id"])] = (name, key)
            if key.casefold() in requested and len(key) > 2 and (name, key) not in identifiers:
                prefer(name, 88, "missing_field")
            if len(key) > 2 and mentions(raw, key.casefold()):
                prefer(name, 84, "explicit_field")
            for stem in labels(col):
                if mentions(text, stem):
                    attributes[stem].append((name, key))

    graph = defaultdict(list)

    def connect(edge, kind):
        a, x, b, y = edge
        if a != b:
            graph[a].append((b, x, y, kind))
            graph[b].append((a, y, x, kind))

    for edge in relations or ():
        if not isinstance(edge, dict) or edge.get("shape") != "edge":
            continue
        ends = [edge.get(k) or {} for k in ("source", "target")]
        if not all(isinstance(e, dict) for e in ends):
            continue
        a, b = [ports.get((str(e.get("cell")), str(e.get("port")))) for e in ends]
        if a and b:
            connect((*a, *b), "configured")
    seen = set()
    for sql in reports:
        for edge in sorted(report_edges(sql, db_type, schema, visible)):
            if edge not in seen:
                connect(edge, "report")
                seen.add(edge)

    order = {t["table_name"]: i for i, t in enumerate(ranked)}

    def index(name):
        return order.get(name, len(order)), name

    # Prefer the owner of a display attribute over tables which only store its identifier.
    owners_by_stem = {}
    for stem, matches in attributes.items():
        owners = defaultdict(list)
        for name, key in matches:
            if (name, key) not in identifiers or len(matches) == 1:
                owners[name].append(key)
        if owners:
            winner = min(owners, key=lambda n: (-len(owners[n]), -bool(graph.get(n)), index(n)))
            owners_by_stem.setdefault(winner, set()).update(owners[winner])
            prefer(winner, 76 if mentions(raw, stem) else 64, "attribute")

    roots = existing or {t["table_name"] for t in ranked[:1]}
    selected = set(existing)

    def add(name, reason):
        if name in selected or name not in by_name:
            return
        if len(result.tables) >= limit:
            result.omitted.append(name)
            return
        selected.add(name)
        result.tables.append(by_name[name])
        result.reasons[name] = reason

    for root in roots - existing:
        prefer(root, 90, "rank")
    for name in sorted(priority, key=lambda n: (-priority[n][0], index(n))):
        add(name, priority[name][1])
    # Connect required endpoints through a visible intermediate, never through a guessed key.
    for target in list(result.reasons):
        if target in roots:
            continue
        paths = []
        for mid, *_ in graph[target]:
            if mid in roots:
                paths.append((0, mid))
            elif any(n in roots for n, *_ in graph[mid]):
                paths.append((1, mid))
        if paths:
            add(min(paths)[1], "path")
    if not existing:
        # A short lookup table can explain an opaque identifier in a high-ranked
        # event even if the question uses a synonym absent from its column notes.
        keys = {c["field_name"].casefold() for t in ranked[:4] for c in t["fields"]
                if _ID.search(c["field_name"]) and len(c["field_name"]) > 3}
        lookups = []
        for name, t in by_name.items():
            if name in selected:
                continue
            columns = {c["field_name"].casefold() for c in t["fields"]}
            stems = {_SUFFIX.sub("", k).strip("_") for k in keys & columns}
            if any(_SUFFIX.sub("", k).strip("_") in stems and not _ID.search(k)
                   and _SUFFIX.search(k) for k in columns):
                lookups.append(name)
        for name in sorted(lookups, key=lambda n: (-bool(graph[n]), len(by_name[n]["fields"]), index(n)))[:limit // 4]:
            add(name, "identifier_owner")
    for t in fallback:
        if len(result.tables) >= limit:
            break
        add(t["table_name"], "fallback")
    result.attributes = {n: sorted(cols)[:10] for n, cols in owners_by_stem.items() if n in selected}
    for name in sorted(selected):
        for other, x, y, kind in graph[name]:
            if name < other and other in selected and len(result.links) < 24:
                result.links.append((name, x, other, y, kind))
    return result
