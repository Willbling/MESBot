"""MES entry points. Authentication, model policy and persistence use the shared backend."""
import asyncio

from fastapi import APIRouter, File, HTTPException, UploadFile

from apps.chat.api.chat import question_answer_inner
from apps.chat.models.chat_model import ChatQuestion, PageQuestion
from .workflow import MESQuestionService
from apps.system.schemas.permission import SqlbotPermission, require_permissions
from common.core.deps import CurrentAssistant, CurrentUser, SessionDep

from .report_routes import router as report_router

router = APIRouter(tags=["MESBot"])
router.include_router(report_router)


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
    from .remark_workbook import parse_workbook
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
