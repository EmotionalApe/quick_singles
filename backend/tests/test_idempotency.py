import hashlib
import pytest
from sqlalchemy import create_engine, select
from sqlalchemy.orm import sessionmaker

from app.api.matches import add_event
from app.db.database import Base
from app.models.event import MatchEvent
from app.models.match import Match
from app.schemas.match import ScoringEventCreate


@pytest.fixture
def db_session():
    engine = create_engine("sqlite:///:memory:")
    Base.metadata.create_all(engine)
    Session = sessionmaker(bind=engine)
    session = Session()
    yield session
    session.close()


def test_idempotent_event_submission(db_session):
    token = "scorer-secret"
    token_hash = hashlib.sha256(token.encode()).hexdigest()

    match = Match(
        team_1="India",
        team_2="Australia",
        overs_per_innings=5,
        current_innings=1,
        status="INNINGS_1",
        scorer_token_hash=token_hash,
    )
    db_session.add(match)
    db_session.commit()
    db_session.refresh(match)

    event_payload = ScoringEventCreate(
        type="RUN",
        runs=4,
        client_event_id="client-uuid-1",
    )

    # First submission
    resp1 = add_event(
        match_id=match.id,
        event_data=event_payload,
        scorer_token=token,
        db=db_session,
    )
    assert resp1.innings_1.score == 4
    assert resp1.innings_1.overs == "0.1"

    events = db_session.scalars(
        select(MatchEvent).where(MatchEvent.match_id == match.id)
    ).all()
    assert len(events) == 1
    assert events[0].client_event_id == "client-uuid-1"

    # Second submission with the exact same client_event_id (retry simulation)
    resp2 = add_event(
        match_id=match.id,
        event_data=event_payload,
        scorer_token=token,
        db=db_session,
    )
    assert resp2.innings_1.score == 4
    assert resp2.innings_1.overs == "0.1"

    events_after = db_session.scalars(
        select(MatchEvent).where(MatchEvent.match_id == match.id)
    ).all()
    # MUST still be 1 - no duplicate event recorded!
    assert len(events_after) == 1


def test_distinct_events_are_recorded_sequentially(db_session):
    token = "scorer-secret"
    token_hash = hashlib.sha256(token.encode()).hexdigest()

    match = Match(
        team_1="India",
        team_2="Australia",
        overs_per_innings=5,
        current_innings=1,
        status="INNINGS_1",
        scorer_token_hash=token_hash,
    )
    db_session.add(match)
    db_session.commit()
    db_session.refresh(match)

    # Event 1: 4 runs
    add_event(
        match_id=match.id,
        event_data=ScoringEventCreate(
            type="RUN",
            runs=4,
            client_event_id="client-uuid-1",
        ),
        scorer_token=token,
        db=db_session,
    )

    # Event 2: 1 run
    add_event(
        match_id=match.id,
        event_data=ScoringEventCreate(
            type="RUN",
            runs=1,
            client_event_id="client-uuid-2",
        ),
        scorer_token=token,
        db=db_session,
    )

    # Event 3: Wicket
    resp = add_event(
        match_id=match.id,
        event_data=ScoringEventCreate(
            type="WICKET",
            runs=0,
            client_event_id="client-uuid-3",
        ),
        scorer_token=token,
        db=db_session,
    )

    assert resp.innings_1.score == 5
    assert resp.innings_1.wickets == 1
    assert resp.innings_1.overs == "0.3"

    events = db_session.scalars(
        select(MatchEvent).where(MatchEvent.match_id == match.id).order_by(MatchEvent.sequence)
    ).all()
    assert len(events) == 3
    assert [e.sequence for e in events] == [1, 2, 3]


def test_concurrent_duplicate_commit_integrity_error_returns_idempotent_response(
    db_session, monkeypatch
):
    from sqlalchemy.exc import IntegrityError

    token = "scorer-secret"
    token_hash = hashlib.sha256(token.encode()).hexdigest()

    match = Match(
        team_1="India",
        team_2="Australia",
        overs_per_innings=5,
        current_innings=1,
        status="INNINGS_1",
        scorer_token_hash=token_hash,
    )
    db_session.add(match)
    db_session.commit()
    db_session.refresh(match)

    # Pre-insert an event as if another concurrent request committed it right before our commit
    committed_event = MatchEvent(
        match_id=match.id,
        innings=1,
        sequence=1,
        type="RUN",
        runs=6,
        legal=True,
        client_event_id="race-uuid-1",
    )
    db_session.add(committed_event)
    db_session.commit()

    # Simulate the initial SELECT missing the concurrent commit, followed by IntegrityError on commit
    from app.api import matches as matches_api

    calls = {"count": 0}
    orig_helper = matches_api._get_idempotent_match_response

    def fake_helper(db, m_id, client_id, s_token):
        calls["count"] += 1
        if calls["count"] == 1:
            return None
        return orig_helper(db, m_id, client_id, s_token)

    monkeypatch.setattr(matches_api, "_get_idempotent_match_response", fake_helper)

    orig_commit = db_session.commit

    def fail_once_commit():
        db_session.commit = orig_commit
        raise IntegrityError("INSERT", {}, Exception("UNIQUE constraint failed"))

    db_session.commit = fail_once_commit

    resp = add_event(
        match_id=match.id,
        event_data=ScoringEventCreate(
            type="RUN",
            runs=6,
            client_event_id="race-uuid-1",
        ),
        scorer_token=token,
        db=db_session,
    )

    assert resp.innings_1.score == 6
    assert resp.innings_1.overs == "0.1"
    events = db_session.scalars(
        select(MatchEvent).where(MatchEvent.match_id == match.id)
    ).all()
    assert len(events) == 1
