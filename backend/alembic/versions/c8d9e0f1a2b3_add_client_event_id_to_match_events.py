"""add client_event_id to match_events

Revision ID: c8d9e0f1a2b3
Revises: 93afc98ed91e
Create Date: 2026-10-17 16:35:00.000000

"""
from typing import Sequence, Union

from alembic import op
import sqlalchemy as sa


# revision identifiers, used by Alembic.
revision: str = 'c8d9e0f1a2b3'
down_revision: Union[str, Sequence[str], None] = '93afc98ed91e'
branch_labels: Union[str, Sequence[str], None] = None
depends_on: Union[str, Sequence[str], None] = None


def upgrade() -> None:
    op.add_column('match_events', sa.Column('client_event_id', sa.String(length=64), nullable=True))
    op.create_index(op.f('ix_match_events_client_event_id'), 'match_events', ['client_event_id'], unique=True)


def downgrade() -> None:
    op.drop_index(op.f('ix_match_events_client_event_id'), table_name='match_events')
    op.drop_column('match_events', 'client_event_id')
