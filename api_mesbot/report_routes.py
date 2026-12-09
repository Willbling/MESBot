import asyncio
from collections import defaultdict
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
from apps.datasource.models.datasource import CoreDatasource
from apps.system.schemas.permission import SqlbotPermission, require_permissions
from common.core.deps import SessionDep, CurrentUser, Trans
from common.utils.embedding_threads import fill_report_embeddings
from .report_catalog import COLUMNS, DATASOURCE_COLUMN, export_reports, read_reports, report_template, search_text

router = APIRouter(prefix="/mes/reports")
manage = SqlbotPermission(role=["ws_admin"], type="ds", keyExpression="ds_id")
manage_workspace = SqlbotPermission(role=["ws_admin"])
WorkbookUpload = Annotated[UploadFile, File()]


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


def filtered_reports(oid, keyword, ds_list):
    query = workspace_reports(oid)
    if keyword and (text := keyword.strip()):
        query = query.where(or_(ReportExample.report_id.icontains(text, autoescape=True),
                                ReportExample.search_text.icontains(text, autoescape=True)))
    if ds_list:
        query = query.where(ReportExample.datasource.in_(ds_list))
    return query


def report_result(row, name):
    return dict(row.payload, id=str(row.id), datasource=str(row.datasource), datasource_name=name,
                enabled=row.enabled, MESBOT_ENABLED="Y" if row.enabled else "N")


@router.get("/page/{current_page}/{page_size}")
@require_permissions(permission=manage_workspace)
async def pager(session: SessionDep, current_user: CurrentUser, current_page: int, page_size: int,
                keyword: str | None = None, ds_list: Annotated[list[int] | None, Query()] = None,
                sort: str | None = None):
    query = filtered_reports(current_user.oid, keyword, ds_list)
    total = session.scalar(select(func.count()).select_from(query.with_only_columns(ReportExample.id).subquery()))
    page_size = max(1, min(page_size, 100))
    total_pages = (total + page_size - 1) // page_size
    current_page = min(max(1, current_page), max(1, total_pages))
    if sort in ("ascending", "descending"):
        updated = ReportExample.payload["UPDATE_TIME"].as_string()
        query = query.order_by(updated.asc() if sort == "ascending" else updated.desc())
    query = query.order_by(ReportExample.id.desc()).offset((current_page - 1) * page_size).limit(page_size)
    return {"current_page": current_page, "page_size": page_size, "total_count": total,
            "total_pages": total_pages, "data": [report_result(row, name) for row, name in session.execute(query)]}


def workbook_response(content):
    return StreamingResponse(BytesIO(content), media_type="application/vnd.openxmlformats-officedocument.spreadsheetml.sheet")


@router.get("")
@require_permissions(permission=manage_workspace)
async def list_reports(session: SessionDep, current_user: CurrentUser):
    return [report_result(row, name)
            for row, name in session.execute(workspace_reports(current_user.oid).order_by(ReportExample.id.desc()))]


@router.get("/template")
@require_permissions(permission=manage_workspace)
async def template(current_user: CurrentUser):
    return workbook_response(await asyncio.to_thread(report_template))


@router.get("/export")
@require_permissions(permission=manage_workspace)
async def export_all(session: SessionDep, current_user: CurrentUser, keyword: str | None = None,
                     ds_list: Annotated[list[int] | None, Query()] = None):
    rows = [
        dict(payload=row.payload, enabled=row.enabled, datasource_name=name)
        for row, name in session.execute(filtered_reports(current_user.oid, keyword, ds_list).order_by(ReportExample.id.desc()))
    ]
    return workbook_response(await asyncio.to_thread(export_reports, rows))


@router.put("")
@require_permissions(permission=manage_workspace)
async def save_report(session: SessionDep, current_user: CurrentUser, trans: Trans, form: ReportForm):
    scoped(session, current_user, form.datasource)
    payload = {field: form.payload.get(field, "") for field in COLUMNS}
    for field in ("REPORT_ID", "REPORT_NAME"):
        payload[field] = payload[field].strip()
    if not payload["REPORT_ID"] or len(payload["REPORT_ID"]) > 64 or not payload["REPORT_NAME"]:
        raise HTTPException(400, trans("i18n_mes_reports.invalid_fields"))
    if payload["ENABLED"] not in ("Y", "N"):
        payload["ENABLED"] = "Y" if form.enabled else "N"
    text = search_text(payload)
    if form.id is None:
        row = ReportExample(oid=current_user.oid, datasource=form.datasource, report_id=payload["REPORT_ID"],
                            payload=payload, enabled=form.enabled, search_text=text)
        session.add(row)
    else:
        row = session.scalar(workspace_reports(current_user.oid).where(ReportExample.id == form.id)
                             .with_for_update(of=ReportExample))
        if not row:
            raise HTTPException(404, trans("i18n_mes_reports.missing"))
        if row.search_text != text:
            row.embedding = None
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
    existing = set()
    keys = tuple_(ReportExample.datasource, ReportExample.report_id)
    pairs = sorted(items)
    for offset in range(0, len(pairs), 1000):
        existing.update(session.execute(select(ReportExample.datasource, ReportExample.report_id)
                        .where(ReportExample.oid == oid, keys.in_(pairs[offset:offset+1000]))))
    if not preview:
        for ds_id, key in pairs:
            row = items[ds_id, key].copy()
            state = row.pop("MESBOT_ENABLED", None)
            row.pop(DATASOURCE_COLUMN, None)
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
