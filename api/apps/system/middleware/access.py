"""Limit authenticated MES reviewers to audited reads and their own chat workflow."""
import re

from starlette.responses import JSONResponse
from common.core.config import settings

# Some GET routes toggle state. Never grant access by HTTP verb alone.
READS = {
    "GET": re.compile(
        r"/(?:user/pager/\d+/\d+|system/aimodel(?:/\d+)?|system/parameter"
        r"|system/workspace(?:/uws/pager/\d+/\d+|/\d+/model)?"
        r"|system/(?:terminology|data-training)/page/\d+/\d+"
        r"|mes/reports(?:/tables|/page/\d+/\d+|/\d+)?|mes/datasource/\d+/structureStatus)"
    ),
    "POST": re.compile(
        r"/(?:datasource/(?:(?:get|tableList|previewData)/\d+|fieldList/\d+/\d+)"
        r"|table_relation/get/\d+)"
    ),
}
PERSONAL = {
    "GET": re.compile(
        r"/(?:user/info|datasource/list|mes/datasource/default"
        r"|chat/(?:list|model-options|default-model|\d+/with_data|record/\d+/(?:log|usage|data|excel/export/\d+))"
        r"|mes/feedback/\d+(?:/\d+(?:/options/\d+|/attachments/[A-Za-z0-9_.-]+)?)?)"
    ),
    "POST": re.compile(r"/(?:chat/(?:start|rename)|mes/chat/(?:question|record/\d+/stop))"),
    "DELETE": re.compile(r"/(?:chat/\d+|mes/feedback/\d+/\d+)"),
    "PUT": re.compile(r"/mes/feedback/\d+/\d+"),
}


def matches(routes, method, path):
    return method in routes and bool(routes[method].fullmatch(path))


class MesAccessMiddleware:
    def __init__(self, app):
        self.app = app

    async def __call__(self, scope, receive, send):
        state = scope.get("state", {})
        user = state.get("current_user")
        if scope["type"] == "http" and getattr(user, "mes_reviewer", False):
            prefix = settings.API_V1_STR
            path = scope["path"].removeprefix(prefix)
            method = scope["method"]
            read = matches(READS, method, path)
            if (not scope["path"].startswith(prefix + "/") or state.get("assistant")
                    or user.oid != 1 or not (read or matches(PERSONAL, method, path))):
                return await JSONResponse({"detail": "Forbidden"}, status_code=403)(scope, receive, send)
            # require_permissions still enforces the resource's workspace.
            state["mes_read_allowed"] = read
        await self.app(scope, receive, send)
