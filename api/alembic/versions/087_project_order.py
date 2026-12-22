"""Persist folder order and project-local chat order, preserving the old initial display."""
import sqlalchemy as sa
from alembic import op

revision = "ed117c625087"
down_revision = "c4925b1c3086"
branch_labels = depends_on = None


def upgrade():
    for name in ("chat_project", "chat_project_item"):
        op.add_column(name, sa.Column("position", sa.BigInteger(), nullable=False, server_default="0"))
    op.execute("""
        UPDATE chat_project_item AS item SET position = ordered.pos
        FROM (
          SELECT i.chat_id, row_number() OVER (
            PARTITION BY i.project_id ORDER BY
            coalesce((SELECT max(r.create_time) FROM chat_record r WHERE r.chat_id = c.id), c.create_time)
              ASC NULLS FIRST, c.id ASC
          ) AS pos
          FROM chat_project_item i JOIN chat c ON i.chat_id = c.id
        ) AS ordered WHERE item.chat_id = ordered.chat_id
    """)


def downgrade():
    op.drop_column("chat_project_item", "position")
    op.drop_column("chat_project", "position")
