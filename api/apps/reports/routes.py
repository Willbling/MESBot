import asyncio
import re
from collections import Counter, defaultdict
from io import BytesIO
from typing import Annotated
from fastapi import APIRouter, File, HTTPException, Query, UploadFile
from fastapi.responses import StreamingResponse
from pydantic import BaseModel
from sqlalchemy import select, case, delete, func, or_, tuple_, update
from sqlalchemy.dialects.postgresql import insert
from sqlalchemy.exc import IntegrityError
from sqlalchemy.orm import defer

from apps.data_training.models.report_example import ReportExample
from apps.datasource.models.datasource import CoreDatasource, CoreTable
from apps.system.schemas.permission import SqlbotPermission, require_permissions
from common.core.deps import SessionDep, CurrentUser, Trans
from common.utils.embedding_threads import fill_report_embeddings
from apps.reports.rules import Edit, RuleSet
from apps.reports.guidance import GuidanceEdit, GuidanceSet
from apps.reports.catalog import EXTRA, COLUMNS, DATASOURCE_COLUMN, export_reports, read_reports, report_template, search_text
from apps.datasource.schema_health import (datasource_schema, inspect_schema, report_dependencies, report_health,
                            report_status_context, table_key)

router = APIRouter(prefix="/mes/reports")
manage = SqlbotPermission(role=["ws_admin"], type="ds", keyExpression="ds_id")
manage_workspace = SqlbotPermission(role=["ws_admin"])
WorkbookUpload = Annotated[UploadFile, File()]


TableTerms = Annotated[list[str] | None, Query()]


class ReportForm(BaseModel):
    datasource: int
    payload: dict[str, str]
    enabled: bool = True
    id: int | None = None


def workspace_reports(oid):
    return (
        select(ReportExample, CoreDatasource.name)
        .options(defer(ReportExample.embedding))
        .join(CoreDatasource, CoreDatasource.id == ReportExample.datasource)
        .where(ReportExample.oid == oid, CoreDatasource.oid == oid)
    )


def filtered_reports(oid, keyword, ds_list, enabled=None, original=None, business=None):
    query = workspace_reports(oid)
    if keyword and (text := keyword.strip()):
        query = query.where(or_(ReportExample.report_id.icontains(text, autoescape=True),
                                ReportExample.search_text.icontains(text, autoescape=True)))
    if ds_list:
        query = query.where(ReportExample.datasource.in_(ds_list))
    if enabled is not None:
        query = query.where(ReportExample.enabled.is_(enabled))
    for field, selected in (("REPORT_TYPE_NAME", original), ("BUSINESS_CATEGORY", business)):
        if not selected:
            continue
        column = func.btrim(func.coalesce(ReportExample.payload[field].as_string(), ""))
        choices = []
        for value in selected:
            if value == "__none__":
                choices.append(column == "")
            elif field == "REPORT_TYPE_NAME":
                choices.append(column == value)
            else:
                choices.append(func.array_position(func.regexp_split_to_array(
                    column, r"\s*[,，、;；]\s*"), value).isnot(None))
        query = query.where(or_(*choices))
    return query


def category_options(session, oid, sources):
    stmt = workspace_reports(oid).with_only_columns(
        ReportExample.payload["REPORT_TYPE_NAME"].as_string(),
        ReportExample.payload["BUSINESS_CATEGORY"].as_string()).distinct()
    if sources:
        stmt = stmt.where(ReportExample.datasource.in_(sources))
    types, labels = set(), set()
    for name, tags in session.execute(stmt):
        if name and name.strip():
            types.add(name.strip())
        labels.update(t.strip() for t in re.split("[,，、;；]", tags or "") if t.strip())
    return {"original": sorted(types), "business": sorted(labels)}


def report_result(row, name):
    return dict(row.payload, id=str(row.id), datasource=str(row.datasource), datasource_name=name,
                enabled=row.enabled, MESBOT_ENABLED="Y" if row.enabled else "N")


def results_with_health(session, rows):
    sources = {}
    for row, name in rows:
        if row.datasource not in sources:
            ds = session.get(CoreDatasource, row.datasource)
            sources[row.datasource] = report_status_context(session, ds)
        yield dict(report_result(row, name), health=report_health(row.payload, *sources[row.datasource]))


@router.get("/page/{current_page}/{page_size}")
@require_permissions(permission=manage_workspace)
async def pager(session: SessionDep, current_user: CurrentUser, current_page: int, page_size: int,
                keyword: str | None = None, ds_list: Annotated[list[int] | None, Query()] = None,
                sort: str | None = None, health: str | None = None, enabled: bool | None = None,
                table_name: TableTerms = None, exclude_tables: bool = False,
                original: TableTerms = None, business: TableTerms = None):
    query = filtered_reports(current_user.oid, keyword, ds_list, enabled, original, business)
    page_size = max(1, min(page_size, 100))
    if sort in ("ascending", "descending"):
        updated = ReportExample.payload["UPDATE_TIME"].as_string()
        query = query.order_by(updated.asc() if sort == "ascending" else updated.desc())
    query = query.order_by(ReportExample.id.desc())
    matching = None
    tables = set(table_name or ())
    if health or tables:
        matching = [row for row in results_with_health(session, session.execute(query))
                    if matches_report(row, health, tables, exclude_tables)]
    total = (len(matching) if matching is not None else
             session.scalar(select(func.count()).select_from(query.order_by(None).with_only_columns(ReportExample.id).subquery())))
    total_pages = (total + page_size - 1) // page_size
    current_page = min(max(1, current_page), max(1, total_pages))
    start = (current_page - 1) * page_size
    data = (matching[start:start + page_size] if matching is not None else
            list(results_with_health(session, session.execute(query.offset(start).limit(page_size)))))
    return {"current_page": current_page, "page_size": page_size, "total_count": total,
            "total_pages": total_pages, "data": data,
            "categories": category_options(session, current_user.oid, ds_list)}


def matches_report(row, health, tables, exclude_tables):
    if health and not matches_health(row, health):
        return False
    if not tables:
        return True
    return any((name in tables) != exclude_tables for name in row["health"]["tables"])


def matches_health(row, health):
    return row["health"]["status"] == health or any(issue["code"] == health for issue in row["health"]["issues"])


def workbook_response(content):
    return StreamingResponse(BytesIO(content), media_type="application/vnd.openxmlformats-officedocument.spreadsheetml.sheet")


@router.get("")
@require_permissions(permission=manage_workspace)
async def list_reports(session: SessionDep, current_user: CurrentUser):
    return [report_result(row, name)
            for row, name in session.execute(workspace_reports(current_user.oid).order_by(ReportExample.id.desc()))]


@router.get("/tables")
@require_permissions(permission=manage_workspace)
async def table_options(session: SessionDep, current_user: CurrentUser,
                        keyword: str | None = None, ds_list: Annotated[list[int] | None, Query()] = None,
                        health: str | None = None, enabled: bool | None = None, with_counts: bool = False,
                        original: TableTerms = None, business: TableTerms = None):
    # Apply the other column filters across all pages, keeping alternatives selectable.
    query = filtered_reports(current_user.oid, keyword, ds_list, enabled, original, business)

    def collect():
        counts = Counter()
        for report in results_with_health(session, session.execute(query)):
            if not health or matches_health(report, health):
                counts.update(set(report["health"]["tables"]))
        names = sorted(counts, key=lambda name: (name.casefold(), name))
        if with_counts:
            return [{"name": name, "count": counts[name]} for name in names]
        return names

    return await asyncio.to_thread(collect)


@router.get("/template")
@require_permissions(permission=manage_workspace)
async def template(current_user: CurrentUser):
    return workbook_response(await asyncio.to_thread(report_template))


async def inspect_report_tables(session, ds, payloads, oid):
    schema = datasource_schema(ds)
    dependencies = {name for payload in payloads for name, _ in report_dependencies(payload, schema, ds.type)}
    configured = session.execute(select(CoreTable.id, CoreTable.table_name)
                                 .where(CoreTable.ds_id == ds.id, CoreTable.checked.is_(True)))
    table_ids = [table_id for table_id, name in configured if table_key(name, schema, ds.type) in dependencies]
    source_id = ds.id
    # A catalogue lookup also records the source schema when all dependencies
    # are absent or disabled. No unrelated columns are inspected.
    if dependencies:
        await asyncio.to_thread(inspect_schema, source_id, oid, table_ids=table_ids)


@router.post("/{id}/checkDependencies")
@require_permissions(permission=manage_workspace)
async def check_dependencies(session: SessionDep, current_user: CurrentUser, trans: Trans, id: int):
    row = session.scalar(workspace_reports(current_user.oid).where(ReportExample.id == id))
    if row is None:
        raise HTTPException(404, trans("i18n_mes_reports.missing"))
    ds = session.get(CoreDatasource, row.datasource)
    await inspect_report_tables(session, ds, [row.payload], current_user.oid)
    return report_health(row.payload, *report_status_context(session, ds))


@router.post("/datasource/{ds_id}/checkDependencies")
@require_permissions(permission=manage)
async def check_source_dependencies(session: SessionDep, current_user: CurrentUser, ds_id: int):
    scoped(session, current_user, ds_id)
    ds = session.get(CoreDatasource, ds_id)
    payloads = session.scalars(select(ReportExample.payload).where(
        ReportExample.oid == current_user.oid, ReportExample.datasource == ds_id)).all()
    await inspect_report_tables(session, ds, payloads, current_user.oid)
    return None


@router.post("/checkDependencies")
@require_permissions(permission=manage_workspace)
async def check_filtered_dependencies(session: SessionDep, current_user: CurrentUser,
                                      keyword: str | None = None,
                                      ds_list: Annotated[list[int] | None, Query()] = None,
                                      health: str | None = None, enabled: bool | None = None,
                                      table_name: TableTerms = None, exclude_tables: bool = False,
                original: TableTerms = None, business: TableTerms = None):
    oid = current_user.oid
    selected = session.execute(filtered_reports(oid, keyword, ds_list, enabled, original, business))
    grouped = defaultdict(list)
    tables = set(table_name or ())
    if health or tables:
        for row in results_with_health(session, selected):
            if matches_report(row, health, tables, exclude_tables):
                grouped[int(row["datasource"])].append(row)
    else:
        for row, _ in selected:
            grouped[row.datasource].append(row.payload)
    for source_id, payloads in grouped.items():
        ds = session.get(CoreDatasource, source_id)
        if ds is not None and ds.oid == oid:
            await inspect_report_tables(session, ds, payloads, oid)
    return {"count": sum(len(payloads) for payloads in grouped.values())}


@router.get("/export")
@require_permissions(permission=manage_workspace)
async def export_all(session: SessionDep, current_user: CurrentUser, keyword: str | None = None,
                     ds_list: Annotated[list[int] | None, Query()] = None, health: str | None = None,
                     enabled: bool | None = None,
                     table_name: TableTerms = None, exclude_tables: bool = False,
                original: TableTerms = None, business: TableTerms = None):
    selected = session.execute(filtered_reports(current_user.oid, keyword, ds_list, enabled, original, business)
                               .order_by(ReportExample.id.desc()))
    tables = set(table_name or ())
    if health or tables:
        rows = [dict(payload=row, enabled=row["enabled"], datasource_name=row["datasource_name"])
                for row in results_with_health(session, selected) if matches_report(row, health, tables, exclude_tables)]
    else:
        rows = [dict(payload=row.payload, enabled=row.enabled, datasource_name=name) for row, name in selected]
    return workbook_response(await asyncio.to_thread(export_reports, rows))


@router.put("")
@require_permissions(permission=manage_workspace)
async def save_report(session: SessionDep, current_user: CurrentUser, trans: Trans, form: ReportForm):
    scoped(session, current_user, form.datasource)
    payload = {field: form.payload.get(field, "") for field in COLUMNS}
    for field in ("REPORT_ID", "REPORT_NAME", "REPORT_TYPE_NAME", "BUSINESS_CATEGORY"):
        payload[field] = payload[field].strip()
    if not payload["REPORT_ID"] or len(payload["REPORT_ID"]) > 64 or not payload["REPORT_NAME"]:
        raise HTTPException(400, trans("i18n_mes_reports.invalid_fields"))
    if payload["ENABLED"] not in ("Y", "N"):
        payload["ENABLED"] = "Y" if form.enabled else "N"
    if form.id is None:
        text = search_text(payload)
        row = ReportExample(oid=current_user.oid, datasource=form.datasource, report_id=payload["REPORT_ID"],
                            payload=payload, enabled=form.enabled, search_text=text)
        session.add(row)
    else:
        row = session.scalar(workspace_reports(current_user.oid).where(ReportExample.id == form.id)
                             .with_for_update(of=ReportExample))
        if not row:
            raise HTTPException(404, trans("i18n_mes_reports.missing"))
        for field in EXTRA:
            if field not in form.payload and row.payload.get(field):
                if field.endswith("_NOTE") and row.payload.get(field[:-5]) != payload[field[:-5]]:
                    continue
                payload[field] = row.payload[field]
        text = search_text(payload)
        if row.search_text != text:
            row.embedding = None
        for part in ("REPORT_SQL", "DETAIL_SQL"):
            if row.payload.get(part) != payload[part]:
                payload[part + "_TABLES"] = ""
        row.datasource, row.report_id = form.datasource, payload["REPORT_ID"]
        row.payload, row.enabled, row.search_text = payload, form.enabled, text
    try:
        session.commit()
    except IntegrityError as exc:
        session.rollback()
        if getattr(getattr(exc.orig, "diag", None), "constraint_name", None) == "uq_mes_report_source":
            raise HTTPException(409, trans("i18n_mes_reports.duplicate")) from exc
        raise
    if form.enabled:
        fill_report_embeddings()
    return str(row.id)


@router.delete("")
@require_permissions(permission=manage_workspace)
async def delete_reports(session: SessionDep, current_user: CurrentUser, trans: Trans, ids: list[int]):
    scoped_ids = workspace_reports(current_user.oid).with_only_columns(ReportExample.id)
    removed = session.scalars(delete(ReportExample)
                              .where(ReportExample.id.in_(set(ids)), ReportExample.id.in_(scoped_ids))
                              .returning(ReportExample.id)).all()
    if len(removed) != len(set(ids)):
        session.rollback()
        raise HTTPException(404, trans("i18n_mes_reports.missing"))
    session.commit()
    return len(removed)


@router.get("/{id}/enable/{enabled}")
@require_permissions(permission=manage_workspace)
async def enable(session: SessionDep, current_user: CurrentUser, trans: Trans, id: int, enabled: bool):
    scoped_ids = workspace_reports(current_user.oid).with_only_columns(ReportExample.id)
    result = session.scalar(update(ReportExample).where(ReportExample.id == id, ReportExample.id.in_(scoped_ids))
                            .values(enabled=enabled).returning(ReportExample.id))
    if result is None:
        raise HTTPException(404, trans("i18n_mes_reports.missing"))
    session.commit()
    if enabled:
        fill_report_embeddings()
    return enabled


async def parse_upload(file):
    content = await file.read(16 * 1024**2 + 1)
    if len(content) > 16 * 1024**2:
        raise HTTPException(413, "工作簿超过 16 MB")
    if file.filename and not file.filename.lower().endswith((".xlsx", ".xls")):
        raise HTTPException(400, "请上传 XLS 或 XLSX 工作簿")
    try:
        return await asyncio.to_thread(read_reports, content)
    except Exception as exc:
        raise HTTPException(400, str(exc) if isinstance(exc, ValueError) else "工作簿格式错误") from exc


def apply_import(session, oid, items, preview):
    existing = {}
    keys = tuple_(ReportExample.datasource, ReportExample.report_id)
    pairs = sorted(items)
    for offset in range(0, len(pairs), 1000):
        existing.update({(ds, key): payload for ds, key, payload in session.execute(
            select(ReportExample.datasource, ReportExample.report_id, ReportExample.payload)
            .where(ReportExample.oid == oid, keys.in_(pairs[offset:offset+1000])))})
    if not preview:
        for ds_id, key in pairs:
            row = items[ds_id, key].copy()
            state = row.pop("MESBOT_ENABLED", None)
            row.pop(DATASOURCE_COLUMN, None)
            previous = existing.get((ds_id, key), {})
            for field in EXTRA:
                if not row.get(field) and previous.get(field):
                    if field.endswith("_NOTE") and previous.get(field[:-5]) != row.get(field[:-5]):
                        continue
                    row[field] = previous[field]
            stmt = insert(ReportExample).values(oid=oid, datasource=ds_id, report_id=key,
                payload=row, enabled=(state or row["ENABLED"]) == "Y", search_text=search_text(row))
            new = stmt.excluded
            values = dict(payload=new.payload, search_text=new.search_text,
                embedding=case((ReportExample.search_text != new.search_text, None), else_=ReportExample.embedding))
            if state is not None or row["ENABLED"] == "N":
                values["enabled"] = new.enabled
            session.execute(stmt.on_conflict_do_update(constraint="uq_mes_report_source", set_=values))
        session.commit()
        fill_report_embeddings()
    return {"created": len(items)-len(existing), "updated": len(existing),
            "missing_sql": sum(not row["REPORT_SQL"] for row in items.values())}


def resolve_import_sources(sources, rows, default_ds):
    names = defaultdict(list)
    sources_by_id = dict(sources)
    for ds_id, name in sources_by_id.items():
        names[name].append(ds_id)
    if default_ds is not None and default_ds not in sources_by_id:
        raise HTTPException(404, "默认数据源不存在")
    items = {}
    for row in rows:
        key, source = row["REPORT_ID"], row.get(DATASOURCE_COLUMN, "")
        targets = names[source] if source else [default_ds] if default_ds is not None else []
        if len(targets) != 1:
            raise HTTPException(400, f"报表 {key} 的生效数据源为空、不存在或名称重复：{source}")
        item = (targets[0], key)
        if item in items:
            raise HTTPException(400, f"报表 {key} 在同一数据源中重复")
        items[item] = row
    return items, [sources_by_id[ds_id] for ds_id in sorted({key[0] for key in items})]


@router.post("/import")
@require_permissions(permission=manage_workspace)
async def import_workbook(session: SessionDep, current_user: CurrentUser, file: WorkbookUpload,
                          preview: bool = True, default_ds: int | None = None):
    rows = await parse_upload(file)
    sources = session.execute(select(CoreDatasource.id, CoreDatasource.name)
                              .where(CoreDatasource.oid == current_user.oid)).all()
    items, names = resolve_import_sources(sources, rows, default_ds)
    result = await asyncio.to_thread(apply_import, session, current_user.oid, items, preview)
    return dict(result, sources=names)


@router.post("/uploadExcel")
@require_permissions(permission=manage_workspace)
async def upload_excel(session: SessionDep, current_user: CurrentUser, file: UploadFile = File(...)):
    rows = await parse_upload(file)
    sources = session.execute(select(CoreDatasource.id, CoreDatasource.name)
                              .where(CoreDatasource.oid == current_user.oid)).all()
    items, names = resolve_import_sources(sources, rows, None)
    result = await asyncio.to_thread(apply_import, session, current_user.oid, items, False)
    return dict(result, sources=names, success_count=len(items), failed_count=0, original_count=len(rows))


def scoped(session, user, ds_id):
    if not session.scalar(select(CoreDatasource.id).where(CoreDatasource.id == ds_id, CoreDatasource.oid == user.oid)):
        raise HTTPException(404, "数据源不存在")
    return select(ReportExample).options(defer(ReportExample.embedding)).where(
        ReportExample.oid == user.oid, ReportExample.datasource == ds_id)


@router.get("/guidance")
@require_permissions(permission=manage_workspace)
async def list_guidance(session: SessionDep, current_user: CurrentUser):
    saved = session.get(GuidanceSet, current_user.oid)
    return {"version": saved.version, "rules": saved.rules} if saved else {"version": 0, "rules": []}


@router.put("/guidance")
@require_permissions(permission=manage_workspace)
async def save_guidance(session: SessionDep, current_user: CurrentUser, form: GuidanceEdit):
    result = write_guidance(session, current_user.oid, form)
    session.commit()
    return result


def write_guidance(session, oid, form):
    ids = {source for rule in form.rules for source in rule.sources}
    if ids and set(session.scalars(select(CoreDatasource.id).where(
            CoreDatasource.oid == oid, CoreDatasource.id.in_(ids)))) != ids:
        raise HTTPException(404)
    values = [r.model_dump() for r in form.rules]
    if form.version == 0:
        stmt = insert(GuidanceSet).values(oid=oid, version=1, rules=values).on_conflict_do_nothing()
    else:
        stmt = update(GuidanceSet).where(GuidanceSet.oid == oid, GuidanceSet.version == form.version).values(
            version=form.version + 1, rules=values)
    if session.scalar(stmt.returning(GuidanceSet.oid)) is None:
        raise HTTPException(409)
    return {"version": form.version + 1, "rules": values}


@router.get("/{ds_id}")
@require_permissions(permission=manage)
async def reports(session: SessionDep, current_user: CurrentUser, ds_id: int):
    rows = session.scalars(scoped(session, current_user, ds_id).order_by(ReportExample.report_id)).all()
    return [dict(row.payload, MESBOT_ENABLED="Y" if row.enabled else "N") for row in rows]


@router.get("/{ds_id}/export")
@require_permissions(permission=manage)
async def download(session: SessionDep, current_user: CurrentUser, ds_id: int):
    name = session.scalar(select(CoreDatasource.name).where(CoreDatasource.id == ds_id, CoreDatasource.oid == current_user.oid))
    rows = [dict(payload=row.payload, enabled=row.enabled, datasource_name=name)
            for row in session.scalars(scoped(session, current_user, ds_id).order_by(ReportExample.report_id))]
    return workbook_response(await asyncio.to_thread(export_reports, rows))


@router.post("/{ds_id}/import")
@require_permissions(permission=manage)
async def upload(session: SessionDep, current_user: CurrentUser, ds_id: int, file: WorkbookUpload, preview: bool = True):
    scoped(session, current_user, ds_id)
    rows = await parse_upload(file)
    if any(row.get(DATASOURCE_COLUMN) for row in rows):
        name = session.scalar(select(CoreDatasource.name).where(CoreDatasource.id == ds_id))
        items, _ = resolve_import_sources([(ds_id, name)], rows, ds_id)
    else:
        items = {(ds_id, row["REPORT_ID"]): row for row in rows}
    return await asyncio.to_thread(apply_import, session, current_user.oid, items, preview)


@router.put("/{ds_id}/{report_id}/state")
@require_permissions(permission=manage)
async def set_state(session: SessionDep, current_user: CurrentUser, ds_id: int, report_id: str, enabled: bool):
    row = session.scalar(scoped(session, current_user, ds_id).where(ReportExample.report_id == report_id))
    if not row:
        raise HTTPException(404, "报表不存在")
    row.enabled = enabled
    session.commit()
    if enabled:
        fill_report_embeddings()
    return enabled


@router.get("/{ds_id}/rules")
@require_permissions(permission=manage)
async def list_rules(session: SessionDep, current_user: CurrentUser, ds_id: int):
    scoped(session, current_user, ds_id)
    saved = session.scalar(select(RuleSet).where(RuleSet.datasource == ds_id, RuleSet.oid == current_user.oid))
    from apps.reports.rules import active_schema_rules
    return {"version": saved.version, "rules": active_schema_rules(saved.rules)} if saved else {"version": 0, "rules": []}


class CombinedEdit(Edit):
    guidance: GuidanceEdit | None = None


@router.put("/{ds_id}/rules")
@require_permissions(permission=manage)
async def save_rules(session: SessionDep, current_user: CurrentUser, ds_id: int, form: CombinedEdit):
    from apps.reports.actions import compile_rule, INVALID
    from apps.reports.relations import Catalog

    ds = session.scalar(select(CoreDatasource).where(CoreDatasource.id == ds_id,
                        CoreDatasource.oid == current_user.oid).with_for_update())
    if not ds:
        raise HTTPException(404)
    current = session.get(RuleSet, ds_id)
    if (current and current.oid != current_user.oid) or form.version != (current.version if current else 0):
        raise HTTPException(409)
    try:
        catalog = Catalog.load(session, current_user, ds)
        for rule in form.rules:
            if rule.enabled:
                compile_rule(rule, form.version + 1, catalog)
    except INVALID:
        raise HTTPException(400) from None
    values = [rule.model_dump() for rule in form.rules]
    if not current:
        current = RuleSet(datasource=ds_id, oid=current_user.oid, version=0, rules=[])
        session.add(current)
    current.version += 1
    current.rules = values
    result = {"version": form.version + 1, "rules": values}
    if getattr(form, "guidance", None) is not None:
        result["guidance"] = write_guidance(session, current_user.oid, form.guidance)
    session.commit()
    return result
