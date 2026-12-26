"""Versioned metric definitions for each workspace datasource."""
from alembic import op
import sqlalchemy as sa

revision = "b53de1ab1089"
down_revision = "f4721c235088"
branch_labels = depends_on = None


def upgrade():
    op.create_table(
        "mes_business_metrics",
        sa.Column("datasource", sa.BigInteger(), sa.ForeignKey("core_datasource.id", ondelete="CASCADE"),
                  primary_key=True, autoincrement=False),
        sa.Column("oid", sa.BigInteger(), nullable=False),
        sa.Column("version", sa.Integer(), nullable=False),
        sa.Column("metrics", sa.JSON(), nullable=False),
    )


def downgrade():
    op.drop_table("mes_business_metrics")
