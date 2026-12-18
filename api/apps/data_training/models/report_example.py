from typing import Optional
from pgvector.sqlalchemy import VECTOR
from sqlalchemy import BigInteger, Boolean, Column, ForeignKey, Identity, JSON, String, Text, UniqueConstraint
from sqlmodel import SQLModel, Field


class ReportExample(SQLModel, table=True):
    __tablename__ = "mes_report_example"
    __table_args__ = (UniqueConstraint("oid", "datasource", "report_id", name="uq_mes_report_source"),)
    id: Optional[int] = Field(default=None, sa_column=Column(BigInteger, Identity(), primary_key=True))
    oid: int = Field(sa_column=Column(BigInteger, nullable=False))
    datasource: int = Field(sa_column=Column(BigInteger, ForeignKey("core_datasource.id", ondelete="CASCADE"), nullable=False))
    report_id: str = Field(sa_column=Column(String(64), nullable=False))
    payload: dict = Field(sa_column=Column(JSON, nullable=False))
    enabled: bool = Field(sa_column=Column(Boolean, nullable=False))
    search_text: str = Field(sa_column=Column(Text, nullable=False))
    embedding: Optional[list[float]] = Field(default=None, sa_column=Column(VECTOR()))
