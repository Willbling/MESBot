"""Store the default MES datasource for each workspace."""

from alembic import op
import sqlalchemy as sa

revision = "ad4c83f1b975"
down_revision = "ef890372dca1"
branch_labels = depends_on = None


def upgrade():
    op.add_column("sys_workspace", sa.Column("default_datasource", sa.BigInteger(), nullable=True))
    op.create_foreign_key(
        "fk_workspace_default_datasource", "sys_workspace", "core_datasource",
        ["default_datasource"], ["id"], ondelete="SET NULL",
    )


def downgrade():
    op.drop_constraint("fk_workspace_default_datasource", "sys_workspace", type_="foreignkey")
    op.drop_column("sys_workspace", "default_datasource")
