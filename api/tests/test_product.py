"""Product boundary tests. No database, credentials or external model required."""
import unittest

import sqlbot_xpack  # noqa: F401
from fastapi import FastAPI
from fastapi.testclient import TestClient

from apps.api import api_router
from apps.system.middleware.auth import TokenMiddleware


class ProductBoundary(unittest.TestCase):
    def test_routes(self):
        paths = {route.path for route in api_router.routes}
        self.assertTrue({"/mes/chat/question", "/user/info", "/chat/start",
                         "/login/change-pwd", "/mes/datasource/default"} <= paths)
        for path in paths:
            self.assertFalse({"dashboard", "assistant", "mcp", "apikey"} & set(path.split("/")), path)

    def test_legacy_credentials_do_not_grant_access(self):
        app = FastAPI()
        app.add_middleware(TokenMiddleware)

        @app.get("/api/v1/user/info")
        def info():
            return {"accessible": True}

        client = TestClient(app)
        for header in ("X-SQLBOT-ASSISTANT-TOKEN", "X-SQLBOT-ASK-TOKEN"):
            response = client.get("/api/v1/user/info", headers={header: "Assistant fixture"})
            self.assertEqual(response.status_code, 401)
