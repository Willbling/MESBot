"""MES entry points. Authentication, model policy and persistence use the shared backend."""
import asyncio

from fastapi import APIRouter, File, HTTPException, UploadFile
from sqlalchemy import delete, select
from apps.datasource.crud.embedding_state import invalidate_metadata
from apps.datasource.crud.table import count_catalogue_tables
from apps.datasource.models.datasource import CoreDatasource, CoreField, CoreTable
from apps.system.models.system_model import WorkspaceModel

from apps.chat.api.chat import question_answer_inner
from apps.chat.models.chat_model import ChatQuestion, PageQuestion
from apps.agent.workflow import MESQuestionService
from apps.agent.cancellation import request_stop
from apps.chat.curd.chat import get_chat_record_for_user
from apps.system.schemas.permission import SqlbotPermission, require_permissions
from common.core.deps import CurrentAssistant, CurrentUser, SessionDep, Trans
from common.utils.embedding_threads import run_save_ds_embeddings

from apps.reports.routes import router as report_router
from apps.feedback.routes import router as feedback_router
from apps.datasource.schema_health import inspect_schema, structure_status

router = APIRouter(tags=["MESBot"])
router.include_router(report_router)
router.include_router(feedback_router)

manage_structure = SqlbotPermission(role=["ws_admin"], type="ds", keyExpression="ds_id")


@router.get("/mes/datasource/default")
async def default_datasource(session: SessionDep, current_user: CurrentUser) -> str | None:
    datasource_id = session.scalar(
        select(CoreDatasource.id)
        .join(WorkspaceModel, WorkspaceModel.default_datasource == CoreDatasource.id)
        .where(WorkspaceModel.id == current_user.oid, CoreDatasource.oid == current_user.oid,
               CoreDatasource.enabled.is_(True))
    )
    return str(datasource_id) if datasource_id is not None else None


@router.put("/mes/datasource/{ds_id}/default")
@require_permissions(permission=manage_structure)
async def set_default_datasource(session: SessionDep, current_user: CurrentUser, trans: Trans, ds_id: int) -> str:
    source = session.scalar(
        select(CoreDatasource).where(CoreDatasource.id == ds_id, CoreDatasource.oid == current_user.oid)
        .with_for_update()
    )
    workspace = session.get(WorkspaceModel, current_user.oid)
    if source is None or workspace is None:
        raise HTTPException(404, trans("i18n_ds_invalid"))
    if not source.enabled:
        raise HTTPException(409, trans("i18n_ds_disabled"))
    workspace.default_datasource = ds_id
    session.commit()
    return str(ds_id)


@router.get("/mes/datasource/{ds_id}/structureStatus")
@require_permissions(permission=manage_structure)
async def datasource_structure_status(session: SessionDep, current_user: CurrentUser, trans: Trans, ds_id: int):
    ds = session.scalar(select(CoreDatasource).where(CoreDatasource.id == ds_id,
                                                    CoreDatasource.oid == current_user.oid))
    if ds is None:
        raise HTTPException(404, trans("i18n_mes_reports.missing"))
    return structure_status(session, ds)


@router.delete("/mes/datasource/{ds_id}/tables/{table_id}")
@require_permissions(permission=manage_structure)
async def delete_datasource_table(session: SessionDep, current_user: CurrentUser, trans: Trans,
                                  ds_id: int, table_id: int) -> None:
    source = session.scalar(select(CoreDatasource).where(
        CoreDatasource.id == ds_id, CoreDatasource.oid == current_user.oid).with_for_update())
    table = session.scalar(select(CoreTable).where(CoreTable.id == table_id, CoreTable.ds_id == ds_id))
    if source is None or table is None:
        raise HTTPException(404, trans("i18n_table_not_exist"))

    invalidate_metadata(session, ds_id, [table_id])
    session.execute(delete(CoreField).where(CoreField.ds_id == ds_id, CoreField.table_id == table_id))
    session.delete(table)
    if source.table_relation:
        key = str(table_id)
        source.table_relation = [
            cell for cell in source.table_relation
            if not isinstance(cell, dict) or (
                str(cell.get("id")) != key
                and all(not isinstance(endpoint, dict) or str(endpoint.get("cell")) != key
                        for endpoint in (cell.get("source"), cell.get("target")))
            )
        ]
    session.flush()
    _, separator, total = (source.num or "").partition("/")
    if separator:
        count = count_catalogue_tables(session, [ds_id]).get(ds_id, 0)
        source.num = f"{count}/{total}"
    session.commit()
    run_save_ds_embeddings([ds_id])


@router.post("/mes/datasource/{ds_id}/structureStatus")
@require_permissions(permission=manage_structure)
async def check_datasource_structure(current_user: CurrentUser, trans: Trans, ds_id: int,
                                     table_id: int | None = None, catalogue_only: bool = False):
    result = await asyncio.to_thread(inspect_schema, ds_id, current_user.oid, table_id, catalogue_only)
    if result is None:
        raise HTTPException(404, trans("i18n_mes_reports.missing"))
    return result


@router.post("/mes/chat/record/{record_id}/stop")
def stop_question(record_id: int, session: SessionDep, current_user: CurrentUser):
    record = get_chat_record_for_user(session, current_user, record_id)
    if record is None:
        raise HTTPException(status_code=404)
    if record.finish:
        return {"status": record.execution_status or "finished"}
    if not request_stop((current_user.oid, current_user.id, record_id)):
        raise HTTPException(status_code=409)
    return {"status": "stopping"}


@router.post("/mes/chat/question")
@require_permissions(permission=SqlbotPermission(type='chat', keyExpression="request_question.chat_id"))
async def mes_question(session: SessionDep, current_user: CurrentUser, request_question: PageQuestion,
                       current_assistant: CurrentAssistant):
    question = ChatQuestion(chat_id=request_question.chat_id, question=request_question.question,
                            custom_model=request_question.custom_model,
                            trace_steps=request_question.trace_steps and not current_assistant)
    return await question_answer_inner(session, current_user, question, current_assistant,
                                       embedding=True, service_class=MESQuestionService)


@router.post("/datasource/previewRemarkWorkbook", include_in_schema=False)
@router.post("/mes/datasource/previewRemarkWorkbook")
@require_permissions(permission=SqlbotPermission(role=['ws_admin']))
async def preview_remark_workbook(file: UploadFile = File(...)):
    from apps.datasource.remark_workbook import parse_workbook
    if not (file.filename or "").lower().endswith(".xlsx"):
        raise HTTPException(400, "请选择 XLSX 备注工作簿")
    contents = await file.read(16 * 1024 * 1024 + 1)
    if len(contents) > 16 * 1024 * 1024:
        raise HTTPException(413, "工作簿超过 16 MB")
    try:
        return await asyncio.to_thread(parse_workbook, contents)
    except ValueError as exc:
        raise HTTPException(400, str(exc)) from exc
    except Exception as exc:
        raise HTTPException(400, "无法读取 XLSX 工作簿") from exc
