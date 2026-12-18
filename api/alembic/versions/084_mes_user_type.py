"""Move MES permissions from workspace membership to the user account."""
from alembic import op
import sqlalchemy as sa

revision = "7df832cd0834"
down_revision = "fd8133b201a4"
branch_labels = depends_on = None


def upgrade():
    op.add_column("sys_user", sa.Column("mes_role", sa.String(12), nullable=False, server_default="member"))
    op.execute("UPDATE sys_user SET mes_role='admin' WHERE id=1")
    op.execute("""
        UPDATE sys_user SET mes_role='reviewer'
        WHERE id <> 1 AND id IN (SELECT uid FROM sys_user_ws WHERE oid=1 AND mes_reviewer)
    """)
    op.create_check_constraint("ck_mes_role", "sys_user",
                               "mes_role IN ('member','reviewer','admin') AND (id <> 1 OR mes_role='admin')")
    op.drop_column("sys_user_ws", "mes_reviewer")


def downgrade():
    op.add_column("sys_user_ws", sa.Column("mes_reviewer", sa.Boolean(), nullable=False,
                                         server_default=sa.false()))
    op.execute("""
        UPDATE sys_user_ws SET mes_reviewer=true
        WHERE oid=1 AND uid IN (SELECT id FROM sys_user WHERE mes_role='reviewer')
    """)
    op.drop_constraint("ck_mes_role", "sys_user", type_="check")
    op.drop_column("sys_user", "mes_role")
