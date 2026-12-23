from types import SimpleNamespace

import pytest
import sqlbot_xpack  # noqa: F401
from sqlalchemy import create_engine
from sqlmodel import Session

from apps.chat.curd.projects import (
    DeleteProjectChats, MoveChats, MoveProject, NewProject, ProjectUnavailable, RemoveProject, RenameProject, change_folder, folders,
)


def test_project_ownership_atomic_move_and_unlink():
    engine = create_engine("sqlite://")
    with engine.begin() as db:
        db.exec_driver_sql("PRAGMA foreign_keys=ON")
        db.exec_driver_sql("CREATE TABLE chat(id INTEGER PRIMARY KEY,oid INTEGER,create_by INTEGER)")
        db.exec_driver_sql("INSERT INTO chat VALUES(1,1,1),(2,1,1),(3,1,2),(4,2,1)")
        db.exec_driver_sql("CREATE TABLE chat_project(id INTEGER PRIMARY KEY,oid INTEGER,owner_id INTEGER,name TEXT,position INTEGER)")
        db.exec_driver_sql("CREATE TABLE chat_project_item(chat_id INTEGER PRIMARY KEY REFERENCES chat ON DELETE CASCADE,"
                           "position INTEGER,project_id INTEGER REFERENCES chat_project ON DELETE CASCADE)")
    user = SimpleNamespace(id=1, oid=1)
    with Session(engine) as s:
        change_folder(s, user, NewProject(action="create", name=" A ", chats=[1]))
        assert folders(s, user) == [{"id": "1", "name": "A", "chats": ["1"]}]
        for other in [SimpleNamespace(id=2, oid=1), SimpleNamespace(id=1, oid=2)]:
            assert not folders(s, other)
            with pytest.raises(ProjectUnavailable):
                change_folder(s, other, RemoveProject(action="remove", id=1))
        for cid in [3, 4]:
            with pytest.raises(ProjectUnavailable):
                change_folder(s, user, MoveChats(action="move", id=None, chats=[1, cid]))
            assert folders(s, user)[0]["chats"] == ["1"]
        change_folder(s, user, RenameProject(action="rename", id=1, name="B"))
        change_folder(s, user, MoveChats(action="move", id=1, chats=[1, 2]))
        assert folders(s, user) == [{"id": "1", "name": "B", "chats": ["1", "2"]}]
        change_folder(s, user, RemoveProject(action="remove", id=1))
        assert not folders(s, user)
        change_folder(s, user, NewProject(action="create", name="C", chats=[1, 2]))
        assert folders(s, user)[0]["chats"] == ["1", "2"]
        change_folder(s, user, NewProject(action="create", name="D"))
        assert [g["name"] for g in folders(s, user)] == ["D", "C"]
        change_folder(s, user, MoveProject(action="sort", id=2, anchor=1, after=True))
        change_folder(s, user, MoveChats(action="move", id=1, chats=[2], anchor=1))
        s.commit()
        assert [g["name"] for g in folders(s, user)] == ["C", "D"]
        assert folders(s, user)[0]["chats"] == ["2", "1"]
        for dest, anchor in [(2, 1), (None, 2), (1, 2)]:
            with pytest.raises(ProjectUnavailable):
                change_folder(s, user, MoveChats(action="move", id=dest, chats=[2], anchor=anchor))
        change_folder(s, user, MoveChats(action="move", id=2, chats=[2]))
        assert [g["chats"] for g in folders(s, user)] == [["1"], ["2"]]
        change_folder(s, user, MoveChats(action="move", id=None, chats=[1]))
        assert [g["chats"] for g in folders(s, user)] == [[], ["2"]]


def test_project_chat_deletion_requires_current_members_and_owner():
    engine = create_engine("sqlite://")
    with engine.begin() as db:
        db.exec_driver_sql("PRAGMA foreign_keys=ON")
        db.exec_driver_sql("CREATE TABLE chat(id INTEGER PRIMARY KEY,oid INTEGER,create_by INTEGER)")
        db.exec_driver_sql("INSERT INTO chat VALUES(1,1,1),(2,1,1),(3,1,2),(4,2,1),(5,1,1)")
        db.exec_driver_sql("CREATE TABLE chat_project(id INTEGER PRIMARY KEY,oid INTEGER,owner_id INTEGER,name TEXT,position INTEGER)")
        db.exec_driver_sql("CREATE TABLE chat_project_item(chat_id INTEGER PRIMARY KEY REFERENCES chat ON DELETE CASCADE,"
                           "position INTEGER,project_id INTEGER REFERENCES chat_project ON DELETE CASCADE)")
        db.exec_driver_sql("CREATE TABLE chat_record(id INTEGER PRIMARY KEY, chat_id INTEGER)")
        db.exec_driver_sql("INSERT INTO chat_record VALUES(11,1),(12,2),(15,5)")
        db.exec_driver_sql("CREATE TABLE chat_log(id INTEGER PRIMARY KEY, pid INTEGER, type TEXT)")
        db.exec_driver_sql("INSERT INTO chat_log VALUES(21,11,'0'),(22,12,'0'),(23,15,'0'),(24,11,'1')")
    user = SimpleNamespace(id=1, oid=1)
    with Session(engine) as s:
        change_folder(s, user, NewProject(action="create", name="A", chats=[1, 2]))
        s.commit()

        def remove(who, ids):
            change_folder(s, who, DeleteProjectChats(action="remove_with_chats", id=1, chats=ids))

        for other in [SimpleNamespace(id=2, oid=1), SimpleNamespace(id=1, oid=2)]:
            with pytest.raises(ProjectUnavailable):
                remove(other, [1, 2])
        for ids in ([1], [1, 2, 5], [1, 3], [1, 4]):
            with pytest.raises(ProjectUnavailable):
                remove(user, ids)
        remove(user, [1, 2])
        s.rollback()
        assert folders(s, user)[0]["chats"] == ["1", "2"]
        remove(user, [2, 1])
        s.commit()
        assert not folders(s, user)
        for table, expected in (("chat", [3, 4, 5]), ("chat_record", [15]), ("chat_log", [23, 24])):
            assert s.connection().exec_driver_sql(f"SELECT id FROM {table} ORDER BY id").scalars().all() == expected


def test_history_pages_keep_order_and_owner_scope():
    from datetime import datetime

    from apps.chat.curd.chat import list_chats
    from apps.chat.curd.projects import Membership, Project
    from apps.chat.models.chat_model import Chat

    engine = create_engine("sqlite://")
    for model in (Chat, Project, Membership):
        model.__table__.create(engine)
    with engine.begin() as db:
        db.exec_driver_sql("CREATE TABLE chat_record(chat_id INTEGER, create_time DATETIME)")
    with Session(engine) as session:
        user = SimpleNamespace(id=1, oid=1)
        session.execute(Chat.__table__.insert(), [
            dict(id=i, oid=2 if i == 165 else 1, create_by=2 if i == 164 else 1,
                 create_time=datetime(2026, 1, 1), brief="a%b" if i == 1 else "abr", engine_type="test")
            for i in range(1, 166)
        ])
        session.execute(Project.__table__.insert(), [dict(id=1, oid=1, owner_id=1, name="t", position=0)])
        session.execute(Membership.__table__.insert(), [dict(chat_id=163, project_id=1, position=0)])

        def ids(**options):
            return [item.id for item in list_chats(session, user, **options)]

        assert len(ids()) == 80
        assert ids(sidebar=True) + ids(sidebar=True, offset=80) + ids(sidebar=True, offset=160) == list(range(162, 0, -1))
        assert ids(ids=[164, 165, 163]) == [163]
        assert ids(sidebar=True, pins=[1, 164, 165])[0] == 1
        assert ids(title="%") == [1]
