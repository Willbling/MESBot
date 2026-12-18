import unittest
from types import SimpleNamespace

import sqlbot_xpack  # noqa: F401
from starlette.testclient import TestClient
from starlette.responses import JSONResponse
from common.core.config import settings
from apps.system.middleware.access import MesAccessMiddleware


class ReviewerAccess(unittest.TestCase):
    def setUp(self):
        self.user = SimpleNamespace(mes_reviewer=True, oid=1)

        async def endpoint(scope, receive, send):
            await JSONResponse(scope["state"].get("mes_read_allowed"))(scope, receive, send)

        async def authenticated(scope, receive, send):
            scope["state"] = {"current_user": self.user}
            await MesAccessMiddleware(endpoint)(scope, receive, send)

        self.client = TestClient(authenticated)

    def test_management(self):
        for method, path in [
            ("GET", "/user/pager/1/10"), ("GET", "/mes/reports/page/1/20"), ("GET", "/mes/reports/tables"),
            ("GET", "/system/workspace"), ("GET", "/system/workspace/uws/pager/1/20"),
            ("GET", "/system/workspace/1/model"),
            ("GET", "/system/aimodel"), ("POST", "/datasource/fieldList/1/2"),
        ]:
            response = self.client.request(method, settings.API_V1_STR + path)
            self.assertIs(response.json(), True)
        for method, path in [
            ("GET", "/system/workspace/uws/option"), ("POST", "/system/workspace"),
            ("PUT", "/system/workspace"), ("DELETE", "/system/workspace/1"),
            ("PUT", "/system/workspace/1/model"), ("POST", "/system/workspace/uws"),
            ("DELETE", "/system/workspace/uws"), ("PUT", "/system/workspace/uws"),
            ("GET", "/user/defaultPwd"), ("GET", "/mes/reports/1/enable/true"),
            ("GET", "/system/data-training/2/enable/false"), ("POST", "/datasource/update"),
            ("PUT", "/user"), ("PATCH", "/user/status"), ("DELETE", "/user/3"),
            ("POST", "/system/parameter"), ("POST", "/mes/datasource/1/structureStatus"),
            ("POST", "/system/aimodel"), ("GET", "/unknown"),
        ]:
            self.assertEqual(self.client.request(method, settings.API_V1_STR + path).status_code, 403, path)

    def test_personal_routes_do_not_inherit_management_access(self):
        for method, path in [("POST", "/mes/chat/question"), ("GET", "/chat/list"),
                             ("PUT", "/mes/feedback/3/8")]:
            self.assertIs(self.client.request(method, settings.API_V1_STR + path).json(), False)
        self.user.oid = 2
        self.assertEqual(self.client.get(settings.API_V1_STR + "/system/aimodel").status_code, 403)
        self.user.mes_reviewer = False
        self.assertIsNone(self.client.post(settings.API_V1_STR + "/system/parameter").json())
