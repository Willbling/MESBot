"""Natural-language guidance is prompt context only. No SQL or field binding."""
from pydantic import BaseModel, ConfigDict, Field as Param, model_validator
from sqlalchemy import BigInteger, Column, JSON, select
from sqlmodel import Field, SQLModel

from apps.datasource.models.datasource import CoreDatasource


class GuidanceSet(SQLModel, table=True):
    __tablename__ = "mes_rule_guidance"
    oid: int = Field(sa_column=Column(BigInteger, primary_key=True, autoincrement=False))
    version: int
    rules: list = Field(sa_column=Column(JSON, nullable=False))


class Guidance(BaseModel):
    model_config = ConfigDict(extra="forbid", str_strip_whitespace=True)
    name: str = Param(min_length=1, max_length=64)
    text: str = Param(min_length=1, max_length=600)
    sources: list[int] = Param(min_length=1, max_length=200)
    keywords: list[str] = Param(default_factory=list, max_length=20)
    enabled: bool = True


class GuidanceEdit(BaseModel):
    model_config = ConfigDict(extra="forbid")
    version: int = Param(ge=0)
    rules: list[Guidance] = Param(max_length=100)

    @model_validator(mode="after")
    def validate_rules(self):
        if len(set(r.name for r in self.rules)) != len(self.rules):
            raise ValueError("duplicate rule")
        sizes = {}
        for r in self.rules:
            if any(not k.strip() or len(k) > 64 for k in r.keywords):
                raise ValueError("invalid keyword")
            for source in set(r.sources):
                if r.enabled:
                    sizes[source] = sizes.get(source, 0) + len(r.text) + len(r.name)
                    if sizes[source] > 4000:
                        raise ValueError("prompt limit")
        return self


def applicable(service, session, audit):
    if not service.preset.business_rules:
        return []
    ds = service.ds
    if (not isinstance(ds, CoreDatasource) or service.current_assistant or not ds.enabled
            or service.preset.mode != "preset_roles" or ds.oid != service.current_user.oid):
        return []
    saved = session.scalar(select(GuidanceSet).where(GuidanceSet.oid == ds.oid))
    if not isinstance(saved, GuidanceSet):
        return []
    question = (service.chat_question.question or "").casefold()
    result = []
    for item in saved.rules:
        rule = Guidance.model_validate(item)
        if ds.id not in rule.sources:
            continue
        hit = next((k for k in rule.keywords if k.casefold() in question), None)
        included = rule.enabled and (not rule.keywords or bool(hit))
        audit.append(dict(kind="prompt", name=rule.name, version=saved.version, included=included,
                          status="disabled" if not rule.enabled else "keyword" if not included else "prompt",
                          match=hit if included else None, text=rule.text if included else None))
        if included:
            result.append({"name": rule.name, "guidance": rule.text})
    return result
