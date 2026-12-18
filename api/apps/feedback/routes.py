"""Feedback is independent of the question workflow and existing chat deletion."""
import asyncio
import json
import re
import zipfile
from pathlib import Path
from urllib.parse import quote

from fastapi import APIRouter, File, Form, HTTPException, UploadFile
from fastapi.responses import Response
from PIL import Image
from sqlalchemy import case as sql_case, select
from sqlalchemy.orm import load_only

from apps.chat.models.chat_model import Chat, ChatRecord, ChatLog, OperationEnum, TypeEnum
from apps.data_training.models.report_example import ReportExample
from apps.datasource.crud.datasource import get_table_obj_by_ds
from apps.datasource.models.datasource import CoreDatasource, CoreTable
from apps.datasource.schema_health import report_health, report_status_context, structure_status
from apps.system.schemas.permission import SqlbotPermission, require_permissions
from common.core.config import settings
from common.core.deps import CurrentUser, SessionDep
from apps.feedback.store import Case, Feedback

router = APIRouter(prefix='/mes/feedback', tags=['MESBot'])
permission = SqlbotPermission(type='chat', keyExpression='chat_id')


def records(user, chat_id):
    return select(ChatRecord).join(Chat, Chat.id == ChatRecord.chat_id).where(
        Chat.id == chat_id, Chat.oid == user.oid, Chat.create_by == user.id,
        ChatRecord.create_by == user.id, ChatRecord.first_chat.is_not(True),
        ChatRecord.question.is_not(None))


def case_for(record, user):
    if not record or not record.create_time:
        raise HTTPException(404)
    return Case(Path(settings.UPLOAD_DIR) / 'feedback', record, user)


def read(case):
    try:
        return case.read()
    except PermissionError:
        raise HTTPException(409, 'feedback_identity') from None


def decoded(value):
    if isinstance(value, str):
        try:
            return json.loads(value)
        except ValueError:
            pass
    return value


def snapshot(session, record, user):
    ds = session.scalar(select(CoreDatasource.name).where(
        CoreDatasource.id == record.datasource, CoreDatasource.oid == user.oid))
    start, end = record.create_time, record.finish_time
    result = decoded(record.data)
    rows = result.get('data') if isinstance(result, dict) else None
    ctx = dict(question=record.question, datasource=ds, datasource_id=str(record.datasource or ''),
               model_id=str(record.ai_modal_id or ''), model=None, completed_question=record.question,
               extracted_keywords=decoded(record.extracted_keywords), expanded_keywords=decoded(record.expanded_keywords),
               matched_reports=[], matched_tables=[], generated_sql=record.sql, error_message=record.error,
               execution_success=False if record.error else (True if record.finish else None),
               result_row_count=len(rows) if isinstance(rows, list) else None,
               duration_ms=round((end-start).total_seconds()*1000) if end else None)
    ops = OperationEnum
    # SQL prompts can contain sample data. Fetch only the model label for those steps.
    messages_col = sql_case((ChatLog.operate != ops.GENERATE_SQL, ChatLog.messages))
    logs = session.execute(select(ChatLog.operate, messages_col, ChatLog.base_modal).where(
        ChatLog.type == TypeEnum.CHAT, ChatLog.pid == record.id,
        ChatLog.operate.in_([ops.COMPLETE_QUESTION, ops.CHOOSE_TABLE, ops.MATCH_REPORT, ops.GENERATE_SQL])
    ).order_by(ChatLog.id))
    for op, messages, model in logs:
        if model:
            ctx['model'] = model
        if op == ops.GENERATE_SQL:
            continue
        messages = decoded(messages)
        if op == ops.CHOOSE_TABLE and isinstance(messages, str):
            ctx['matched_tables'] = re.findall(r'(?m)^# Table: ([^,\r\n]+)', messages)
        elif op == ops.MATCH_REPORT and isinstance(messages, list):
            ctx['matched_reports'] = [dict(name=m.get('报表'), id=m.get('编号')) for m in messages if isinstance(m, dict)]
        elif op == ops.COMPLETE_QUESTION and isinstance(messages, list):
            for msg in messages:
                if isinstance(msg, dict) and isinstance(msg.get('completion'), dict):
                    ctx['completed_question'] = msg['completion'].get('question') or record.question
    return ctx


def summaries(session, user, chat_id):
    authorize(session, user, chat_id)
    result = {}
    for record in session.scalars(records(user, chat_id).options(load_only(
            ChatRecord.id, ChatRecord.chat_id, ChatRecord.create_time))):
        if not record.create_time:
            continue
        try:
            data = case_for(record, user).read()
        except (PermissionError, ValueError):
            continue
        if data:
            result[str(record.id)] = dict(rating=data['rating'], revision=data['revision'])
    return result


@router.get('/{chat_id}')
@require_permissions(permission=permission)
async def list_feedback(session: SessionDep, current_user: CurrentUser, chat_id: int):
    return await asyncio.to_thread(summaries, session, current_user, chat_id)


def authorize(session, user, chat_id):
    if session.scalar(select(Chat.id).where(Chat.id == chat_id, Chat.oid == user.oid,
                                            Chat.create_by == user.id)) is None:
        raise HTTPException(403)


def feedback_choices(session, user, chat_id, record_id, ds_id):
    authorize(session, user, chat_id)
    source = session.scalar(records(user, chat_id).where(ChatRecord.id == record_id)
                            .with_only_columns(ChatRecord.datasource, maintain_column_froms=True))
    ds = session.scalar(select(CoreDatasource).where(CoreDatasource.id == ds_id,
                        CoreDatasource.oid == user.oid, CoreDatasource.enabled.is_(True)))
    if source != ds_id or ds is None:
        raise HTTPException(404)
    reports = select(ReportExample.report_id, ReportExample.payload).where(
        ReportExample.datasource == ds_id, ReportExample.oid == user.oid)
    if user.isAdmin or user.weight > 0 or getattr(user, 'mes_reviewer', False):
        tables = session.scalars(select(CoreTable).where(CoreTable.ds_id == ds_id).options(
            load_only(CoreTable.id, CoreTable.table_name, CoreTable.table_comment, CoreTable.custom_comment))).all()
    else:
        reports = reports.where(ReportExample.enabled.is_(True))
        tables = [obj.table for obj in get_table_obj_by_ds(session, user, ds) if obj.fields]
    health = structure_status(session, ds, tables=tables)['tables']
    report_choices = []
    context = report_status_context(session, ds)
    for code, payload in session.execute(reports.order_by(ReportExample.report_id)):
        check = report_health(payload, *context)
        # Keep the SQL and dependency table names out of the feedback response.
        report_choices.append(dict(id=code, name=payload.get('REPORT_NAME') or code,
                                   status=check['status'], code=check['code']))
    return {
        'reports': report_choices,
        'tables': [dict(name=t.table_name, detail=t.custom_comment or t.table_comment or '',
                        status=health[str(t.id)]['status'])
                   for t in sorted(tables, key=lambda t: t.table_name.casefold())],
    }


@router.get('/{chat_id}/{record_id}/options/{ds_id}')
@require_permissions(permission=permission)
@require_permissions(permission=SqlbotPermission(type='ds', keyExpression='ds_id'))
async def get_feedback_choices(session: SessionDep, current_user: CurrentUser, chat_id: int,
                               record_id: int, ds_id: int):
    return await asyncio.to_thread(feedback_choices, session, current_user, chat_id, record_id, ds_id)


def handle(session, user, chat_id, record_id, action, payload='', uploads=()):
    authorize(session, user, chat_id)
    query = records(user, chat_id).where(ChatRecord.id == record_id).options(load_only(
        ChatRecord.id, ChatRecord.chat_id, ChatRecord.create_time, ChatRecord.question,
        ChatRecord.datasource, ChatRecord.ai_modal_id, ChatRecord.finish, ChatRecord.error))
    if action in ('save', 'delete'):
        query = query.with_for_update(of=ChatRecord)
    record = session.scalar(query)
    case = case_for(record, user)
    old = read(case)
    if action == 'get':
        return dict(feedback=old, question=record.question, question_time=record.create_time.isoformat(),
                    model_id=str(record.ai_modal_id or ''), datasource_id=str(record.datasource or ''))
    if action == 'download':
        for item in old.get('attachments', []):
            if item['id'] == payload:
                try:
                    content = case.attachment(item).read_bytes()
                except FileNotFoundError:
                    break
                return Response(content, media_type='application/octet-stream', headers={
                    'Content-Disposition': "attachment; filename*=UTF-8''" + quote(item['name'], safe=''),
                    'X-Content-Type-Options': 'nosniff', 'Cache-Control': 'private, no-store'})
        raise HTTPException(404)
    if action == 'delete':
        if not old or old['revision'] != payload:
            raise HTTPException(409, 'feedback_conflict')
        case.delete()
        return True
    try:
        form = Feedback.model_validate_json(payload)
        if form.revision != old.get('revision', ''):
            raise HTTPException(409, 'feedback_conflict')
        if not record.finish and not record.error:
            raise HTTPException(409, 'feedback_pending')
        return case.save(old, form, uploads, {} if old else snapshot(session, record, user))
    except (ValueError, zipfile.BadZipFile, Image.DecompressionBombError, SyntaxError, Image.UnidentifiedImageError):
        raise HTTPException(422, 'feedback_invalid') from None


@router.get('/{chat_id}/{record_id}')
@require_permissions(permission=permission)
async def get_feedback(session: SessionDep, current_user: CurrentUser, chat_id: int, record_id: int):
    return await asyncio.to_thread(handle, session, current_user, chat_id, record_id, 'get')


@router.put('/{chat_id}/{record_id}')
@require_permissions(permission=permission)
async def save_feedback(session: SessionDep, current_user: CurrentUser, chat_id: int, record_id: int,
                        payload: str = Form(...), files: list[UploadFile] = File(default=[])):
    return await asyncio.to_thread(handle, session, current_user, chat_id, record_id, 'save', payload, files)


@router.delete('/{chat_id}/{record_id}')
@require_permissions(permission=permission)
async def delete_feedback(session: SessionDep, current_user: CurrentUser, chat_id: int, record_id: int, revision: str):
    return await asyncio.to_thread(handle, session, current_user, chat_id, record_id, 'delete', revision)


@router.get('/{chat_id}/{record_id}/attachments/{attachment_id}')
@require_permissions(permission=permission)
async def download_feedback(session: SessionDep, current_user: CurrentUser, chat_id: int, record_id: int, attachment_id: str):
    return await asyncio.to_thread(handle, session, current_user, chat_id, record_id, 'download', attachment_id)
