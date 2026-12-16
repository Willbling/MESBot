"""Opt-in MES review access without workspace administrator rights."""
from alembic import op
import sqlalchemy as sa

revision = "fd8133b201a4"
down_revision = "bc7c2669abb0"
branch_labels = depends_on = None


def upgrade():
    op.add_column("sys_user_ws", sa.Column("mes_reviewer", sa.Boolean(), nullable=False,
                                          server_default=sa.false()))


def downgrade():
    op.drop_column("sys_user_ws", "mes_reviewer")
