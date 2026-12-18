import inspect
import os
import unittest
from unittest.mock import patch

import sqlbot_xpack  # noqa: F401
from fastapi import HTTPException
from pydantic import ValidationError
from sqlalchemy.dialects.postgresql import JSONB
from sqlalchemy.ext.compiler import compiles
from sqlmodel import Session, create_engine

from apps.system.api.user import update
from apps.system.api import workspace
from apps.system.schemas.system_schema import UserWsBase
from apps.system.crud.user import get_user_info
from apps.system.models.user import UserModel
from apps.system.models.system_model import UserWsModel
from apps.system.schemas.system_schema import UserCreator, UserEditor


@compiles(JSONB, "sqlite")
def jsonb_sqlite(*args, **kwargs):
    return "JSON"


class AccountRoleTests(unittest.IsolatedAsyncioTestCase):
    def setUp(self):
        self.enterContext(patch.dict(os.environ, SQLBOT_EXTENSION_ROUTER="api_mesbot.routes"))
        db = create_engine("sqlite://")
        self.addCleanup(db.dispose)
        for model in (UserModel, UserWsModel):
            model.__table__.create(db)
        self.db = self.enterContext(Session(db))
        for uid, name, role in [(1, "admin", "admin"), (2, "test", "member"), (3, "manager", "admin")]:
            self.db.add(UserModel(id=uid, name=name, account=name, email=name+"@example.org",
                                  password="unused", status=1, oid=1, mes_role=role))
            self.db.add(UserWsModel(id=uid, oid=1, uid=uid, weight=0))
        self.db.commit()

    async def user(self, uid):
        return await get_user_info(session=self.db, user_id=uid)

    async def change(self, uid, role):
        actor = await self.user(3)
        self.assertTrue(actor.isAdmin)
        data = self.db.get(UserModel, uid).model_dump()
        data.update(mes_role=role, oid_list=[1])
        await inspect.unwrap(update)(self.db, UserEditor.model_validate(data), lambda key: key, actor)
        self.db.commit()

    async def test_role_changes_without_password_or_name_changes(self):
        self.assertFalse((await self.user(2)).mes_reviewer)
        for role in ("reviewer", "admin", "member"):
            await self.change(2, role)
            user = await self.user(2)
            self.assertEqual(user.mes_role, role)
            self.assertEqual(user.isAdmin, role == "admin")
            self.assertEqual(user.mes_reviewer, role == "reviewer")
            self.assertEqual(user.account, "test")
            self.assertEqual(self.db.get(UserModel, 2).password, "unused")

    async def test_workspace_manager_is_local_and_reviewer_stays_read_only(self):
        link = self.db.get(UserWsModel, 2)
        link.weight = 1
        self.db.add(UserWsModel(id=4, uid=2, oid=2, weight=0))
        self.db.commit()
        manager = await self.user(2)
        self.assertFalse(manager.isAdmin)
        self.assertEqual(manager.weight, 1)
        with self.assertRaises(HTTPException) as error:
            await inspect.unwrap(workspace.delete)(self.db, manager, str, UserWsBase(uid_list=[2]))
        self.assertEqual(error.exception.status_code, 403)
        account = self.db.get(UserModel, 2)
        account.oid = 2
        self.db.commit()
        self.assertEqual((await self.user(2)).weight, 0)
        account.oid = 1
        account.mes_role = "reviewer"
        self.db.commit()
        reviewer = await self.user(2)
        self.assertTrue(reviewer.mes_reviewer)
        self.assertEqual(reviewer.weight, 0)
        self.assertFalse(reviewer.isAdmin)

    async def test_defaults_and_protected_accounts(self):
        fields = dict(name="测试成员", account="test", oid=1, email="test@example.org")
        self.assertEqual(UserCreator(**fields).mes_role, "member")
        with self.assertRaises(ValidationError):
            UserCreator(**fields, mes_role="unknown")
        for uid in (1, 3):
            with self.assertRaises(HTTPException) as error:
                await self.change(uid, "member")
            self.assertEqual(error.exception.status_code, 403)
