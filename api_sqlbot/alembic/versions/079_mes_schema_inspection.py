"""Store the latest read-only MES datasource inspection."""
from alembic import op
import sqlalchemy as sa

revision = "a9ac427b7de1"
down_revision = "ad658924f307"
branch_labels = depends_on = None


def upgrade():
    op.create_table(
        "mes_schema_inspection",
        sa.Column("datasource", sa.BigInteger(), sa.ForeignKey("core_datasource.id", ondelete="CASCADE"),
                  primary_key=True),
        sa.Column("signature", sa.String(64), nullable=False),
        sa.Column("result", sa.JSON(), nullable=False),
    )


def downgrade():
    op.drop_table("mes_schema_inspection")
