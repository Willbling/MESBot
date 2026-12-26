"""Workspace configuration. No stored text is executable code."""
from typing import Annotated, Literal

from pydantic import BaseModel, ConfigDict, Field as Param, model_validator
from sqlalchemy import BigInteger, Column, ForeignKey, JSON
from sqlmodel import Field, SQLModel


class RuleSet(SQLModel, table=True):
    __tablename__ = "mes_report_rules"
    datasource: int = Field(sa_column=Column(BigInteger, ForeignKey("core_datasource.id", ondelete="CASCADE"),
                                            primary_key=True, autoincrement=False))
    oid: int = Field(sa_column=Column(BigInteger, nullable=False))
    version: int
    rules: list = Field(sa_column=Column(JSON, nullable=False))


Name = Annotated[str, Param(pattern=r"^[a-zA-Z_][a-zA-Z0-9_]{0,62}$")]


class Mapping(BaseModel):
    model_config = ConfigDict(extra="forbid")
    table: Name
    key: Name
    value: Name


class Rule(BaseModel):
    model_config = ConfigDict(extra="forbid", str_strip_whitespace=True)
    kind: Literal["lookup", "require"]
    name: str = Param(min_length=1, max_length=64)
    enabled: bool = True
    text: str = Param(default="", max_length=600)
    keywords: list[Annotated[str, Param(min_length=1, max_length=64)]] = Param(default_factory=list, max_length=20)
    field: Name
    output: Name | None = None
    path: list[Mapping] = Param(default_factory=list, max_length=4)

    @model_validator(mode="after")
    def consistent(self):
        if self.kind == "require":
            if self.path or not self.output or self.field.lower() == self.output.lower():
                raise ValueError("require")
        elif self.kind == "lookup":
            if not self.path or not self.output or self.field.lower() == self.output.lower():
                raise ValueError("lookup")
        return self


class Edit(BaseModel):
    version: int = Param(ge=0)
    rules: list[Rule] = Param(max_length=40)

    @model_validator(mode="after")
    def unique(self):
        if sum(len(r.text) for r in self.rules if r.enabled) > 4000:
            raise ValueError("prompt limit")
        names = [r.name for r in self.rules]
        outputs = [r.output.lower() for r in self.rules if r.kind == "lookup" and r.enabled]
        if len(set(names)) != len(names) or len(set(outputs)) != len(outputs):
            raise ValueError("duplicate rule")
        return self

def active_schema_rules(rows):
    """Read pre-B0 configurations without reactivating discontinued actions."""
    return [{k: v for k, v in row.items() if k not in ("report", "bindings")}
            for row in rows if row.get("kind") in ("lookup", "require")]
