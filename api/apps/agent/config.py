"""Validated, immutable options for one MES question. Existing embedding settings stay separate."""
from typing import Literal

from pydantic import BaseModel, ConfigDict, Field
from sqlalchemy import select

PREFIX = "workflow."


class PresetConfig(BaseModel):
    model_config = ConfigDict(frozen=True, extra="forbid", strict=True)

    mode: Literal["preset", "preset_roles"] = "preset_roles"
    auto_chart: bool = False
    main_rows: int = Field(default=1000, ge=1, le=10000)
    count_total: bool = True
    count_seconds: int = Field(default=30, ge=1, le=300)
    summary: bool = True
    metrics: bool = True
    details: bool = True
    business_rules: bool = True
    detail_rows: int = Field(default=100, ge=1, le=1000)
    detail_mb: int = Field(default=1, ge=1, le=10)
    headers: Literal["auto", "comments", "raw"] = "auto"
    completion: bool = True
    synonyms: bool = True
    reports: bool = True
    catalog: bool = True
    terms: bool = True
    examples: bool = True
    history: bool = True
    supplement: bool = True
    diagnosis: bool = True
    attempts: int = Field(default=3, ge=1, le=3)
    completion_seconds: int = Field(default=60, ge=1, le=600)
    keywords_seconds: int = Field(default=30, ge=1, le=600)
    diagnosis_seconds: int = Field(default=30, ge=1, le=600)
    completion_thinking: int = Field(default=0, ge=0, le=65536)
    keywords_thinking: int = Field(default=0, ge=0, le=65536)
    completion_output: int = Field(default=0, ge=0, le=65536)
    keywords_output: int = Field(default=0, ge=0, le=65536)


def parse_option(name, value):
    field = PresetConfig.model_fields.get(name)
    if not field:
        raise ValueError(name)
    if isinstance(value, str):
        if field.annotation is bool and value.lower() in ("true", "false"):
            value = value.lower() == "true"
        elif field.annotation is int and value.isascii() and value.isdecimal():
            value = int(value)
    return getattr(PresetConfig.model_validate({name: value}), name)


def load_preset(session):
    from sqlbot_xpack.config.model import SysArgModel

    rows = session.execute(select(SysArgModel.pkey, SysArgModel.pval).where(
        SysArgModel.pkey.in_([PREFIX + key for key in PresetConfig.model_fields])
    ).order_by(SysArgModel.id))
    values = {key.removeprefix(PREFIX): value for key, value in rows}
    return PresetConfig(**{key: parse_option(key, value) for key, value in values.items()})


def preset_args(session):
    from sqlbot_xpack.config.model import SysArgModel

    return [SysArgModel(pkey=PREFIX + key, pval=str(value).lower(),
                        ptype="bool" if isinstance(value, bool) else "int" if isinstance(value, int) else "str")
            for key, value in load_preset(session).model_dump().items()]
