"""Personal conversation folders. Chat ownership remains authoritative."""
from typing import Annotated, Literal

from pydantic import BaseModel, Field as Param, StringConstraints
from sqlalchemy import BigInteger, Column, ForeignKey, Identity, UniqueConstraint, delete, select
from sqlmodel import Field, SQLModel

from apps.chat.models.chat_model import Chat, ChatLog, ChatRecord, TypeEnum


class Project(SQLModel, table=True):
    __tablename__ = "chat_project"
    __table_args__ = (UniqueConstraint("oid", "owner_id", "name", name="uq_chat_project_owner_name"),)

    id: int | None = Field(default=None, sa_column=Column(BigInteger, Identity(), primary_key=True))
    oid: int = Field(sa_type=BigInteger)
    position: int = Field(default=0, sa_type=BigInteger)
    owner_id: int = Field(sa_type=BigInteger)
    name: str = Field(max_length=64)


class Membership(SQLModel, table=True):
    __tablename__ = "chat_project_item"

    position: int = Field(default=0, sa_type=BigInteger)
    chat_id: int = Field(sa_column=Column(BigInteger, ForeignKey("chat.id", ondelete="CASCADE"), primary_key=True))
    project_id: int = Field(sa_column=Column(BigInteger, ForeignKey("chat_project.id", ondelete="CASCADE"),
                                            nullable=False, index=True))


Key = Annotated[int, Param(gt=0, le=2**63 - 1)]
Name = Annotated[str, StringConstraints(strip_whitespace=True, min_length=1, max_length=64)]


class NewProject(BaseModel):
    action: Literal["create"]
    name: Name
    chats: list[Key] = Param(default_factory=list, max_length=5000)


class RenameProject(BaseModel):
    action: Literal["rename"]
    id: Key
    name: Name


class RemoveProject(BaseModel):
    action: Literal["remove"]
    id: Key


class DeleteProjectChats(BaseModel):
    action: Literal["remove_with_chats"]
    id: Key
    chats: list[Key] = Param(min_length=1)


class MoveProject(BaseModel):
    action: Literal["sort"]
    id: Key
    anchor: Key
    after: bool = False


class MoveChats(BaseModel):
    anchor: Key | None = None
    after: bool = False
    action: Literal["move"]
    id: Key | None
    chats: list[Key] = Param(min_length=1, max_length=5000)


class ProjectUnavailable(Exception):
    pass


def folders(session, user):
    rows = session.execute(
        select(Project.id, Project.name, Chat.id)
        .outerjoin(Membership, Membership.project_id == Project.id)
        .outerjoin(Chat, (Chat.id == Membership.chat_id) & (Chat.oid == user.oid) & (Chat.create_by == user.id))
        .where(Project.oid == user.oid, Project.owner_id == user.id)
        .order_by(Project.position.desc(), Project.id.desc(), Membership.position.desc(), Chat.id.desc())
    )
    result = {}
    for pid, name, cid in rows:
        group = result.setdefault(pid, dict(id=str(pid), name=name, chats=[]))
        if cid is not None:
            group["chats"].append(str(cid))
    return list(result.values())


def _place(items, moving, anchor, after, key):
    keys = {key(obj) for obj in moving}
    remaining = [item for item in items if key(item) not in keys]
    if anchor is None:
        start = remaining[0].position if remaining else 0
        for position, item in enumerate(reversed(moving), start + 1):
            item.position = position
        return
    index = next((i for i, item in enumerate(remaining) if key(item) == anchor), None)
    if index is None:
        raise ProjectUnavailable
    offset = index + int(after)
    remaining[offset:offset] = moving
    for position, item in enumerate(reversed(remaining), 1):
        item.position = position


def change_folder(session, user, change):
    ids = set(change.chats) if isinstance(change, (MoveChats, NewProject)) else set()
    if ids:
        owned = session.scalars(select(Chat.id).where(Chat.id.in_(ids), Chat.oid == user.oid,
                                                      Chat.create_by == user.id).order_by(Chat.id).with_for_update())
        if set(owned) != ids:
            raise ProjectUnavailable
    if isinstance(change, DeleteProjectChats):
        # Lock owned chats before folders, in the same order as a concurrent move.
        owned = session.scalars(select(Chat.id).join(Membership, Membership.chat_id == Chat.id)
                                .where(Chat.oid == user.oid, Chat.create_by == user.id,
                                       Membership.project_id == change.id)
                                .order_by(Chat.id).with_for_update(of=Chat))
        if set(owned) != set(change.chats):
            raise ProjectUnavailable
    # Serialize changes within one owner's sidebar. Resolve anchors against current rows.
    groups = list(session.scalars(select(Project).where(Project.oid == user.oid, Project.owner_id == user.id)
                                  .order_by(Project.id).with_for_update()))
    groups.sort(key=lambda g: (g.position, g.id), reverse=True)
    project = None
    if isinstance(change, NewProject):
        project = Project(oid=user.oid, owner_id=user.id, name=change.name,
                          position=groups[0].position + 1 if groups else 1)
        session.add(project)
        session.flush()
    elif change.id is not None:
        project = next((obj for obj in groups if obj.id == change.id), None)
        if project is None:
            raise ProjectUnavailable
        if isinstance(change, MoveProject):
            _place(groups, [project], change.anchor, change.after, lambda obj: obj.id)
        elif isinstance(change, RenameProject):
            project.name = change.name
        elif isinstance(change, DeleteProjectChats):
            # After waiting for the folder lock, reject any change to the confirmed set.
            members = select(Membership.chat_id).where(Membership.project_id == project.id)
            if set(session.scalars(members)) != set(change.chats):
                raise ProjectUnavailable
            records = select(ChatRecord.id).where(ChatRecord.chat_id.in_(members))
            session.execute(records.with_for_update()).all()
            session.execute(delete(ChatLog).where(ChatLog.type == TypeEnum.CHAT, ChatLog.pid.in_(records)))
            session.execute(delete(ChatRecord).where(ChatRecord.chat_id.in_(members)))
            session.execute(delete(Chat).where(Chat.id.in_(members), Chat.oid == user.oid, Chat.create_by == user.id))
            session.delete(project)
        elif isinstance(change, RemoveProject):
            session.delete(project)
    elif change.anchor is not None:
        raise ProjectUnavailable  # Ungrouped history is always chronological.
    if ids:
        moving = []
        if project:
            items = list(session.scalars(select(Membership).where(Membership.project_id == project.id)
                                         .order_by(Membership.position.desc(), Membership.chat_id.desc())))
            moving = [Membership(chat_id=cid, project_id=project.id) for cid in dict.fromkeys(change.chats)]
            _place(items, moving, getattr(change, "anchor", None), getattr(change, "after", False),
                   lambda obj: obj.chat_id)
        session.execute(delete(Membership).where(Membership.chat_id.in_(ids)))
        session.add_all(moving)
    session.flush()
