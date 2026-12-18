"""Provision the shared local test account once. Read its password from stdin."""
import sys

import sqlbot_xpack  # noqa: F401
from sqlmodel import Session, select

from apps.system.models.user import UserModel
from apps.system.models.system_model import UserWsModel, WorkspaceModel
from common.core.db import engine
from common.core.passwords import hash_password


def provision(session, password):
    if len(password) < 16:
        raise ValueError("Use a random password of at least 16 characters")
    if not session.get(WorkspaceModel, 1):
        raise ValueError("Missing default workspace")
    if session.exec(select(UserModel.id).where(
            (UserModel.account.ilike("test")) | (UserModel.name == "测试成员"))).first():
        raise ValueError("Account or display name already exists. No changes made.")
    user = UserModel(account="test", name="测试成员", email="test@example.invalid",
                     oid=1, status=1, origin=0, mes_role="reviewer", password=hash_password(password))
    session.add(user)
    session.flush()
    session.add(UserWsModel(uid=user.id, oid=1, weight=0))
    session.commit()


if __name__ == "__main__":
    with Session(engine) as db:
        provision(db, sys.stdin.readline().strip())
