from fastapi import APIRouter

from apps.transport import routes
from apps.chat.api import chat
from apps.data_training.api import data_training
from apps.datasource.api import datasource, table_relation, recommended_problem
from apps.system.api import login, user, aimodel, workspace, parameter
from apps.terminology.api import terminology
from apps.settings.api import base


api_router = APIRouter()
api_router.include_router(login.router)
api_router.include_router(user.router)
api_router.include_router(workspace.router)
api_router.include_router(aimodel.router)
api_router.include_router(base.router)
api_router.include_router(terminology.router)
api_router.include_router(data_training.router)
api_router.include_router(datasource.router)
api_router.include_router(chat.router)
api_router.include_router(table_relation.router)
api_router.include_router(parameter.router)

api_router.include_router(recommended_problem.router)
api_router.include_router(routes.router)
