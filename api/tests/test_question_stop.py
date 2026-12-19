"""Cancellation regression. Only connect to an explicitly selected isolated test DB."""
import asyncio
import json
import os
import unittest
from types import SimpleNamespace
from unittest.mock import patch

import sqlbot_xpack  # noqa: F401
from fastapi import HTTPException
from sqlalchemy import text
from sqlalchemy.pool import StaticPool
from sqlmodel import Session, create_engine

from apps.agent.cancellation import QuestionRun, QuestionStopped, cancellable_query, query_scope, request_stop
from apps.agent.workflow import MESQuestionService
from apps.ai_model.openai.llm import BaseChatOpenAI
from apps.chat.curd.chat import get_chat_log_history, list_generate_sql_logs
from apps.chat.models.chat_model import Chat, ChatLog, ChatRecord, OperationEnum
from apps.transport.routes import stop_question


class StopTests(unittest.IsolatedAsyncioTestCase):
    async def test_stop_one_stream_before_first_token(self):
        connected = asyncio.Event()
        closed = asyncio.Event()

        class Model:
            async def astream(self, message):
                try:
                    connected.set()
                    await asyncio.sleep(10)
                    yield message
                finally:
                    closed.set()

        engine = create_engine("sqlite://", connect_args={"check_same_thread": False},
                               poolclass=StaticPool)
        self.addCleanup(engine.dispose)
        engine.dialect.type_compiler_instance.visit_JSONB = lambda *args, **kwargs: "JSON"
        engine.dialect.type_compiler_instance.visit_BIGINT = lambda *args, **kwargs: "INTEGER"
        for cls in (Chat, ChatLog, ChatRecord):
            cls.__table__.create(engine)
        user = SimpleNamespace(id=3, oid=8)
        service = object.__new__(MESQuestionService)
        service.current_user = user
        service.current_assistant = None
        service.chat_question = SimpleNamespace(chat_id=7, question="test", ai_modal_id=None,
                                                 regenerate_record_id=None, trace_steps=True)
        service.chunk_list = []
        service.llm = Model()
        with Session(engine) as s:
            s.add(Chat(id=7, create_by=3, oid=8, engine_type="test"))
            s.commit()
            record = service.init_record(s)

        def complete(session):
            service._start_step(session=session, record_id=record.id, operate=OperationEnum.GENERATE_SQL,
                                full_message=[{"type": "system", "content": "test"}])
            service.trace_reasoning.append("partial reasoning")
            service.trace_output.append("partial output")
            list(service._model_stream("test"))
            self.fail("cancelled model continued")

        with patch("apps.chat.task.llm.session_maker", side_effect=lambda: Session(engine)), \
                patch.object(service, "complete_question", complete), \
                patch.object(service, "run_sql_attempts") as query:
            service.run_task_async()
            await asyncio.wait_for(connected.wait(), 3)
            with Session(engine) as s:
                for other in (SimpleNamespace(id=4, oid=8), SimpleNamespace(id=3, oid=9)):
                    with self.assertRaises(HTTPException) as denied:
                        stop_question(record.id, s, other)
                    self.assertEqual(denied.exception.status_code, 404)
                self.assertFalse(service.question_run.stopping.is_set())
                self.assertEqual(stop_question(record.id, s, user)["status"], "stopping")
            await asyncio.wait_for(asyncio.wrap_future(service.future), 3)
            query.assert_not_called()
        self.assertTrue(closed.is_set())
        events = [json.loads(chunk[5:]) for chunk in service.await_result()]
        self.assertEqual([e["type"] for e in events], ["task", "execution-step", "cancelled"])
        self.assertFalse(request_stop((8, 3, record.id)))
        with Session(engine) as s:
            history = get_chat_log_history(s, record.id, user, public=True)
            self.assertEqual(history.execution_status, "cancelled")
            self.assertEqual(history.steps[0].status, "cancelled")
            self.assertEqual(history.steps[0].preset_details["reasoning"], "partial reasoning")
            self.assertEqual(history.steps[0].preset_details["output"], "partial output")
            self.assertTrue(history.finish_time)
            self.assertFalse(list_generate_sql_logs(s, 7))
            self.assertEqual(stop_question(record.id, s, user)["status"], "cancelled")

    async def test_cancel_http_request_and_reuse_same_model(self):
        started, closed = asyncio.Event(), asyncio.Event()

        async def respond(reader, writer):
            headers = await reader.readuntil(b"\r\n\r\n")
            length = next(line.split(b":")[1] for line in headers.lower().splitlines()
                          if line.startswith(b"content-length:"))
            body = json.loads(await reader.readexactly(int(length)))
            if body["messages"][0]["content"] == "wait":
                started.set()
                await reader.read()
                closed.set()
            else:
                writer.write(b"HTTP/1.1 200 OK\r\nContent-Type: text/event-stream\r\nConnection: close\r\n\r\n"
                             b'data: {"choices":[{"index":0,"delta":{"role":"assistant","content":"ok"}}]}\n\n'
                             b'data: [DONE]\n\n')
                await writer.drain()
            writer.close()

        async with await asyncio.start_server(respond, "127.0.0.1", 0) as server:
            port = server.sockets[0].getsockname()[1]
            model = BaseChatOpenAI(model="test", api_key="fixture", base_url=f"http://127.0.0.1:{port}/v1",
                                   max_retries=0, stream_usage=True)
            run = QuestionRun(asyncio.get_running_loop())
            worker = asyncio.create_task(asyncio.to_thread(list, run.stream(model, "wait")))
            await asyncio.wait_for(started.wait(), 4)
            await asyncio.to_thread(run.stop)
            with self.assertRaises(QuestionStopped):
                await asyncio.wait_for(worker, 3)
            await asyncio.wait_for(closed.wait(), 3)
            other = QuestionRun(asyncio.get_running_loop())
            result = await asyncio.to_thread(list, other.stream(model, "normal"))
            self.assertEqual("".join(chunk.content for chunk in result), "ok")
            await model.root_async_client.close()

    @unittest.skipUnless(os.getenv("MES_CANCEL_PG_TEST") == "1", "isolated PG only")
    async def test_cancel_active_database_query(self):
        from common.core.db import engine

        run = QuestionRun(asyncio.get_running_loop())
        def query():
            with Session(engine) as session, query_scope(run), cancellable_query(session, sqlalchemy=True):
                session.execute(text("select pg_sleep(15) /* mesbot_stop_test */"))

        worker = asyncio.create_task(asyncio.to_thread(query))
        for _ in range(60):
            with Session(engine) as s:
                if s.scalar(text("select count(*) from pg_stat_activity where state='active' "
                                 "and query like 'select pg_sleep(15) /* mesbot_stop_test */%'")):
                    break
            await asyncio.sleep(.05)
        else:
            self.fail("test query did not start")
        await asyncio.to_thread(run.stop)
        with self.assertRaises(QuestionStopped):
            await asyncio.wait_for(worker, 3)
        with Session(engine) as session:
            self.assertEqual(session.scalar(text("select 1")), 1)
