"""Nullable trace metadata. Downgrade discards only the new trace annotations."""
import sqlalchemy as sa
from alembic import op
from sqlalchemy.dialects.postgresql import JSONB

revision = "b59a33f0a085"
down_revision = "7df832cd0834"
branch_labels = depends_on = None

columns = {
    "chat_record": {
        "execution_mode": sa.String(24),
        "execution_route": sa.String(48),
        "execution_status": sa.String(32),
        "execution_meta": JSONB(),
    },
    "chat_log": {
        "parent_step_id": sa.BigInteger(),
        "step_index": sa.Integer(),
        "step_type": sa.String(24),
        "tool_name": sa.String(64),
        "status": sa.String(32),
        "attempt_no": sa.Integer(),
        "step_meta": JSONB(),
    },
}


def upgrade():
    for table, fields in columns.items():
        for name, datatype in fields.items():
            op.add_column(table, sa.Column(name, datatype, nullable=True))


def downgrade():
    for table, fields in reversed(columns.items()):
        for name in reversed(fields):
            op.drop_column(table, name)
