"""Workspace-specific report rules with optimistic version checks."""
import sqlalchemy as sa
from alembic import op

revision = "f4721c235088"
down_revision = "ed117c625087"
branch_labels = depends_on = None


def upgrade():
    op.create_table("mes_report_rules",
        sa.Column("datasource", sa.BigInteger(), sa.ForeignKey("core_datasource.id", ondelete="CASCADE"),
                  primary_key=True, autoincrement=False),
        sa.Column("oid", sa.BigInteger(), nullable=False),
        sa.Column("version", sa.Integer(), nullable=False),
        sa.Column("rules", sa.JSON(), nullable=False))


def downgrade():
    op.drop_table("mes_report_rules")
