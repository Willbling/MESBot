"""Remember whether each selected table was found in its datasource catalogue."""

from alembic import op
import sqlalchemy as sa

revision = "bc7c2669abb0"
down_revision = "ad4c83f1b975"
branch_labels = depends_on = None


def upgrade():
    op.add_column("core_table", sa.Column("catalogue_present", sa.Boolean(), nullable=True))


def downgrade():
    op.drop_column("core_table", "catalogue_present")
