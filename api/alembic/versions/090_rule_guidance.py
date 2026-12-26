"""Workspace guidance shared across explicitly selected datasources."""
from alembic import op
import sqlalchemy as sa

revision = "7df69c310090"
down_revision = "b53de1ab1089"
branch_labels = depends_on = None


def upgrade():
    op.create_table(
        "mes_rule_guidance",
        sa.Column("oid", sa.BigInteger(), primary_key=True, autoincrement=False),
        sa.Column("version", sa.Integer(), nullable=False),
        sa.Column("rules", sa.JSON(), nullable=False),
    )


def downgrade():
    op.drop_table("mes_rule_guidance")
