"""Read-only datasource inspection and report dependency status."""
import hashlib
import json
import re
from datetime import datetime, timezone

from sqlalchemy import BigInteger, Column, ForeignKey, JSON, String, select
from sqlalchemy.dialects.postgresql import insert
from sqlmodel import Field, Session, SQLModel
from sqlglot import Dialect, exp, parse
from sqlglot.optimizer.scope import traverse_scope

from apps.datasource.models.datasource import CoreDatasource, CoreField, CoreTable, DatasourceConf
from apps.datasource.utils.utils import aes_decrypt
from apps.db.db import get_fields, get_sqlglot_dialect, get_tables
from apps.db.engine import get_engine_config
from common.core.db import engine


class SchemaInspection(SQLModel, table=True):
    __tablename__ = "mes_schema_inspection"
    datasource: int = Field(sa_column=Column(BigInteger, ForeignKey("core_datasource.id", ondelete="CASCADE"),
                                             primary_key=True))
    signature: str = Field(sa_column=Column(String(64), nullable=False))
    result: dict = Field(sa_column=Column(JSON, nullable=False))


def config_signature(ds):
    return hashlib.sha256(f"{ds.type}:{ds.configuration}".encode()).hexdigest()


def snapshot_for(session, ds):
    item = session.get(SchemaInspection, ds.id)
    return item.result if item and item.signature == config_signature(ds) else {}


def available_report_object(snapshot, table):
    if "names" not in snapshot:
        return True
    return table in snapshot["names"] and snapshot.get("fields", {}).get(table, {}) is not None


def qualified_name(value, schema):
    parts = [part.strip().strip('"') for part in value.strip().split(".")]
    if len(parts) == 1:
        return schema, parts[0]
    return ".".join(parts[:-1]), parts[-1]


def datasource_schema(ds):
    conf = (get_engine_config() if ds.type == "excel"
            else DatasourceConf(**json.loads(aes_decrypt(ds.configuration))))
    return conf.dbSchema or conf.database or ""


def inspect_schema(ds_id, oid, table_id=None, catalogue_only=False, *, table_ids=None):
    with Session(engine) as session:
        ds = session.scalar(select(CoreDatasource).where(CoreDatasource.id == ds_id, CoreDatasource.oid == oid))
        if ds is None:
            return None
        tables = select(CoreTable).where(CoreTable.ds_id == ds_id)
        if table_id is not None:
            tables = tables.where(CoreTable.id == table_id)
        elif table_ids is not None:
            tables = tables.where(CoreTable.id.in_(table_ids))
        configured = [table.table_name for table in session.scalars(tables)]
        if table_id is not None and not configured:
            return None
        signature = config_signature(ds)
        started = datetime.now(timezone.utc).isoformat()
        result = {"schema": datasource_schema(ds), "checked_at": started}
        session.expunge(ds)
        session.rollback()

        try:
            names = {table.tableName for table in get_tables(ds)}
        except Exception:
            result["error"] = "unreachable"
        else:
            fields = {}
            for name in sorted(set(configured) & names) if not catalogue_only else ():
                try:
                    columns = get_fields(ds, name)
                    fields[name] = {col.fieldName: col.fieldType for col in columns} if columns else None
                except Exception:
                    fields[name] = None
            result.update(names=sorted(names), fields=fields)

        current = session.scalar(select(CoreDatasource).where(CoreDatasource.id == ds_id,
                                                               CoreDatasource.oid == oid).with_for_update())
        if current is None or config_signature(current) != signature:
            return None
        prior = snapshot_for(session, current)
        if prior.get("checked_at", "") > started:
            return structure_status(session, current)
        if "error" in result:
            result = dict(prior, **result)
        elif table_id is not None or table_ids is not None or catalogue_only:
            result["fields"] = {name: fields for name, fields in prior.get("fields", {}).items() if name in names}
            result["fields"].update(fields)
        if "error" not in result:
            selected = session.scalars(select(CoreTable).where(CoreTable.ds_id == ds_id))
            selected_names = set()
            for table in selected:
                table.catalogue_present = table.table_name in names
                if table.catalogue_present:
                    selected_names.add(table.table_name)
            current.num = f"{len(selected_names)}/{len(names)}"
        stmt = insert(SchemaInspection).values(datasource=ds_id, signature=signature, result=result)
        session.execute(stmt.on_conflict_do_update(index_elements=["datasource"],
                                                  set_={"signature": signature, "result": result}))
        session.commit()
        return structure_status(session, current)


def status(code):
    return {"status": "normal" if code == "normal" else "pending" if code == "pending" else "abnormal",
            "code": code}


def structure_status(session, ds, *, snapshot=None, tables=None):
    if snapshot is None:
        snapshot = snapshot_for(session, ds)
    if tables is None:
        tables = session.scalars(select(CoreTable).where(CoreTable.ds_id == ds.id))
    fields_by_table = {}
    for field in session.scalars(select(CoreField).where(CoreField.ds_id == ds.id)):
        fields_by_table.setdefault(field.table_id, []).append(field)
    result = {}
    for table in tables:
        live_fields = snapshot.get("fields", {}).get(table.table_name)
        if snapshot.get("error"):
            code = "unreachable"
        elif "names" not in snapshot:
            code = "pending"
        elif not available_report_object(snapshot, table.table_name):
            code = "missing_table"
        elif table.table_name not in snapshot.get("fields", {}):
            code = "pending"
        else:
            code = "normal"
        fields = {}
        for field in fields_by_table.get(table.id, ()):
            field_code = code
            if live_fields is not None and code == "normal":
                if field.field_name not in live_fields:
                    field_code = "missing_field"
                elif (field.field_type or "").strip().casefold() != (live_fields[field.field_name] or "").strip().casefold():
                    field_code = "changed_type"
            fields[str(field.id)] = status(field_code)
        if code == "normal" and any(value["status"] == "abnormal" for value in fields.values()):
            code = "field_issue"
        result[str(table.id)] = dict(status(code), fields=fields)
    return {"checked_at": snapshot.get("checked_at"), "tables": result}


def report_table_status(session, ds, snapshot):
    tables = session.scalars(select(CoreTable).where(CoreTable.ds_id == ds.id)).all()
    results = structure_status(session, ds, snapshot=snapshot, tables=tables)["tables"]
    return {table.table_name: "disabled_table" if not table.checked else results[str(table.id)]["code"]
            for table in tables}


def report_status_context(session, ds):
    snapshot = snapshot_for(session, ds)
    if "schema" not in snapshot:
        try:
            snapshot = dict(snapshot, schema=datasource_schema(ds))
        except (ValueError, TypeError, AttributeError):
            pass
    return snapshot, report_table_status(session, ds, snapshot), ds.type


def sql_dependencies(sql, ds_type, *, template=True):
    # Optional predicates belong to the MES report template syntax.
    code = re.sub(r"\[\s*(?:AND|OR)\b[^\]]*\]", " ", sql, flags=re.I) if template else sql
    dialect = get_sqlglot_dialect(ds_type) or {"oracle": "oracle", "pg": "postgres",
                                             "postgresql": "postgres"}.get(ds_type.lower())
    try:
        statements = parse(code, dialect=dialect)
        normalizer = Dialect.get_or_raise(dialect)
        return {".".join(normalizer.normalize_identifier(part.copy()).name for part in source.parts)
                for stmt in statements if stmt is not None
                for scope in traverse_scope(stmt)
                for _, source in scope.selected_sources.values()
                if isinstance(source, exp.Table) and isinstance(source.this, exp.Identifier)}
    except Exception:
        return set()


def table_key(value, schema, dialect):
    owner, table = qualified_name(value, schema)
    return (owner.upper(), table.upper()) if dialect == "oracle" else (owner, table)


def report_dependencies(payload, schema, dialect):
    def keys(value):
        return {table_key(name, schema, dialect)
                for name in re.split(r"[,，;；\n、]+", value) if name.strip()}

    mapped = keys(payload.get("MAPPED_TABLES", ""))
    dependencies = []
    assigned = set()
    for part in ("REPORT_SQL", "DETAIL_SQL"):
        if not payload.get(part):
            continue
        # Use current SQL first. Imported lists are a fallback for legacy templates
        # the SQL parser cannot read.
        names = {table_key(name, schema, dialect) for name in sql_dependencies(payload[part], dialect)}
        names = names or keys(payload.get(part + "_TABLES", "")) or mapped
        dependencies.extend((name, part) for name in sorted(names))
        assigned.update(names)
    dependencies.extend((name, "") for name in sorted(mapped - assigned))
    return dependencies


def report_health(payload, snapshot, configured, dialect):
    schema = snapshot.get("schema", "")
    table_codes = {table_key(name, schema, dialect): code for name, code in configured.items()}
    dependencies = report_dependencies(payload, schema, dialect)
    issues = []
    for (owner, table), part in dependencies:
        code = table_codes.get((owner, table))
        if code is None:
            code = "unconfigured_table" if schema or not owner else "pending"
        if code != "normal":
            issues.append({"code": code, "table": f"{owner}.{table}" if owner else table, "part": part})
    code = next((issue["code"] for issue in issues if issue["code"] != "pending"), None)
    code = code or ("pending" if issues or not dependencies else "normal")
    tables = list(dict.fromkeys(f"{owner}.{table}" if owner else table
                                for (owner, table), _ in dependencies if table))
    return dict(status(code), issues=issues, checked_at=snapshot.get("checked_at"), tables=tables)
