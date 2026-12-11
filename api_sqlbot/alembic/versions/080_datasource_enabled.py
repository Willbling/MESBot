"""Persist datasource availability separately from connection status."""

import sqlalchemy as sa
from alembic import op

revision = "ef890372dca1"
down_revision = "a9ac427b7de1"
branch_labels = depends_on = None


def upgrade():
    op.add_column("core_datasource", sa.Column("enabled", sa.Boolean(), nullable=False, server_default=sa.true()))


def downgrade():
    op.drop_column("core_datasource", "enabled")
