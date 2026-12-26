"""Resolve authorized fields for lookup and required-column rules."""
from dataclasses import dataclass

from sqlglot import exp, parse

from apps.agent.tools.report_details import scope_stamp, IDENT, _select


@dataclass
class Catalog:
    session: object
    user: object
    ds: object
    tables: dict

    @classmethod
    def load(cls, session, user, ds):
        from apps.datasource.crud.datasource import get_table_obj_by_ds

        if not ds or not ds.enabled or ds.oid != user.oid or ds.type != "oracle":
            raise PermissionError
        tables = {}
        for obj in get_table_obj_by_ds(session, user, ds):
            key = obj.table.table_name.lower()
            if key in tables:
                raise PermissionError
            tables[key] = obj
        return cls(session, user, ds, tables)

    def source(self, table, fields=(), owner=""):
        obj = self.tables.get(table.lower())
        if not obj or not obj.fields or (owner and owner.upper() != obj.schema):
            raise PermissionError
        names = [obj.schema, obj.table.table_name]
        if any(not n or not IDENT.fullmatch(n) or n != n.upper() for n in names):
            raise PermissionError
        allowed = {f.field_name for f in obj.fields}
        if any(not IDENT.fullmatch(k) or k.upper() not in allowed for k in fields):
            raise PermissionError
        return ".".join(names)

    def stamp(self, names):
        return scope_stamp(self.session, self.user, self.ds, self.tables,
                           [self.tables[n.lower()].table.table_name for n in names])


def projection(tree, rows):
    # Only bind direct output columns, including simple aliases. Never treat a literal as a row key.
    keys = {k.casefold(): k for k in rows[0]}
    resolved = {}
    if tree is None:
        return resolved
    for item in tree.expressions:
        col = item.this if isinstance(item, exp.Alias) else item
        if isinstance(col, exp.Column) and item.alias_or_name.casefold() in keys:
            key = keys[item.alias_or_name.casefold()]
            for label in {col.name.lower(), key.lower()}:
                resolved[label] = key if resolved.get(label, key) == key else None
    return resolved


def query(sql):
    try:
        # A top-N limit changes which groups were returned, not the key of a saved row.
        # Only unwrap an outer Oracle ROWNUM cap if no other outer conditions are present.
        statements = parse(sql, read="oracle")
        if len(statements) != 1 or not isinstance(statements[0], exp.Select):
            return None
        top = statements[0]
        where = top.args.get("where")
        base = top.args.get("from_") or top.args.get("from")
        if where and base and isinstance(base.this, exp.Subquery):
            test = where.this
            if (isinstance(test, (exp.LT, exp.LTE)) and isinstance(test.this, exp.Column)
                    and test.this.name.upper() == "ROWNUM" and not test.this.table
                    and not test.this.this.args.get("quoted") and test.expression.is_int):
                top.set("where", None)
                sql = top.sql(dialect="oracle", comments=False)
        return _select(sql, "oracle", 0)
    except Exception:
        return None
