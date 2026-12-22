"""Private project folders. Removing a folder only unlinks its conversations."""
from alembic import op
import sqlalchemy as sa

revision = "c4925b1c3086"
down_revision = "b59a33f0a085"
branch_labels = depends_on = None


def upgrade():
    op.create_table(
        "chat_project",
        sa.Column("id", sa.BigInteger(), sa.Identity(), primary_key=True),
        sa.Column("oid", sa.BigInteger(), nullable=False),
        sa.Column("owner_id", sa.BigInteger(), nullable=False),
        sa.Column("name", sa.String(64), nullable=False),
        sa.UniqueConstraint("oid", "owner_id", "name", name="uq_chat_project_owner_name"),
    )
    op.create_table(
        "chat_project_item",
        sa.Column("chat_id", sa.BigInteger(), sa.ForeignKey("chat.id", ondelete="CASCADE"), primary_key=True),
        sa.Column("project_id", sa.BigInteger(), sa.ForeignKey("chat_project.id", ondelete="CASCADE"), nullable=False),
    )
    op.create_index("ix_chat_project_item_project_id", "chat_project_item", ["project_id"])


def downgrade():
    op.drop_table("chat_project_item")
    op.drop_table("chat_project")
