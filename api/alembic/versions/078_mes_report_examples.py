"""MES report catalogue scoped to a datasource."""
from alembic import op
import sqlalchemy as sa
from pgvector.sqlalchemy import VECTOR

revision = "ad658924f307"
down_revision = "c9d27f06a318"
branch_labels = depends_on = None


def upgrade():
    op.create_table("mes_report_example",
        sa.Column("id", sa.BigInteger(), sa.Identity(), primary_key=True),
        sa.Column("oid", sa.BigInteger(), nullable=False),
        sa.Column("datasource", sa.BigInteger(), sa.ForeignKey("core_datasource.id", ondelete="CASCADE"), nullable=False),
        sa.Column("report_id", sa.String(64), nullable=False),
        sa.Column("payload", sa.JSON(), nullable=False),
        sa.Column("enabled", sa.Boolean(), nullable=False),
        sa.Column("search_text", sa.Text(), nullable=False),
        sa.Column("embedding", VECTOR()),
        sa.UniqueConstraint("oid", "datasource", "report_id", name="uq_mes_report_source"))


def downgrade():
    op.drop_table("mes_report_example")
