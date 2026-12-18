"""Run inside the combined API container: python -m unittest discover -s tests -p test_routes.py."""
import unittest
from types import SimpleNamespace
from unittest.mock import AsyncMock, patch

import sqlbot_xpack  # Initialize the installed runtime extension before the app routers.
from fastapi import FastAPI
from fastapi.testclient import TestClient
from sqlalchemy.pool import StaticPool
from sqlmodel import Session, create_engine

from apps.chat.api import chat
from apps.chat.models.chat_model import Chat
from apps.system.models.system_model import WorkspaceModel, UserWsModel
from apps.system.schemas.permission import RequestContextMiddleware
from common.core.db import get_session
from apps.transport.routes import router, MESQuestionService


class SharedQuestionRoutes(unittest.TestCase):
    def test_two_routes_require_ownership_and_use_the_shared_workflow(self):
        db = create_engine("sqlite://", connect_args={"check_same_thread": False}, poolclass=StaticPool)
        self.addCleanup(db.dispose)
        for model in (Chat, WorkspaceModel, UserWsModel):
            model.__table__.create(db)
        with Session(db) as session:
            session.add_all([WorkspaceModel(id=9, name="test"), UserWsModel(uid=10, oid=9),
                             UserWsModel(uid=11, oid=9), Chat(id=5, oid=9, create_by=10, engine_type="test")])
            session.commit()
        app = FastAPI()
        app.include_router(chat.router)
        app.include_router(router)
        app.add_middleware(RequestContextMiddleware)

        @app.middleware("http")
        async def identity(request, call_next):
            request.state.current_user = SimpleNamespace(id=int(request.headers["test-user"]), oid=9,
                                                         isAdmin=False, weight=0, language="en")
            return await call_next(request)

        def sessions():
            with Session(db) as session:
                yield session

        app.dependency_overrides[get_session] = sessions
        with TestClient(app) as client, patch("apps.system.schemas.permission.engine", db), \
                patch.object(chat, "stream_sql", new_callable=AsyncMock, return_value={"ok": True}) as stream:
            for path in ("/chat/question", "/mes/chat/question"):
                payload = {"chat_id": 5, "question": "test"}
                denied = client.post(path, json=payload, headers={"test-user": "11"})
                self.assertEqual(denied.status_code, 403)
                stream.assert_not_called()
                ok = client.post(path, json=payload, headers={"test-user": "10"})
                self.assertEqual(ok.json(), {"ok": True})
                stream.assert_awaited_once()
                expected = MESQuestionService if path.startswith("/mes/") else chat.LLMService
                self.assertIs(stream.await_args.kwargs["service_class"], expected)
                stream.reset_mock()
