"""analytics.py: the allowlist and day_hash (always run), and the event log
and 13-month roll-up against real Postgres (skipped without
DATABASE_URL, like test_schema.py)."""
from __future__ import annotations

import asyncio
import json
import os
import types

import pytest

import analytics
from test_retention import api  # noqa: F401 -- fixture
from test_schema import db, store  # noqa: F401 -- fixtures

needs_pg = pytest.mark.skipif(not os.environ.get("DATABASE_URL"),
                              reason="no DATABASE_URL -- see test_schema.py")
UA = {"user-agent": "Mozilla/5.0 test"}


def _body(*events) -> bytes:
    return json.dumps(list(events)).encode()


# --------------------------------------------------------------------------
# pure
# --------------------------------------------------------------------------

def test_allowlist_keeps_known_props_and_drops_the_rest():
    ok = analytics.validate({"name": "loop_created", "lesson": "job_abc",
                             "props": {"counts": 4, "start": 9, "snapped": True, "via": "drag",
                                       "x": 1, "url": "https://example.com/?q=me"}})
    assert ok == ("loop_created", {"counts": 4.0, "start": 9.0, "snapped": True, "via": "drag"}, "job_abc")
    for bad in [
        {"name": "pageview"},                                               # not on the list
        {"name": "loop_created", "props": {"via": "mouse"}},                # not an allowed value
        {"name": "speed_changed", "props": {"speed": "fast"}},              # wrong type
        {"name": "play_seconds", "props": {"seconds": 31}},                 # over the bucket
        {"name": "build_up_toggled", "props": {"on": 1}},                   # 1 is not a bool
        {"name": "lesson_opened", "props": {"ref": "evil.com/path?x=1"}},   # host only
        "lesson_opened",
    ]:
        assert analytics.validate(bad) is None, bad
    # A lesson id that is not an id is dropped, the event kept.
    assert analytics.validate({"name": "tap_on_one", "lesson": "../x y"}) == ("tap_on_one", {}, None)


@pytest.mark.parametrize(("name", "props"), [
    ("landing_viewed", {"page": "home", "source": "friends", "layout": "compact"}),
    ("landing_viewed", {"page": "upload", "source": "team", "layout": "wide"}),
    ("lesson_opened", {"ref": "tiktok.com", "source": "tiktok", "layout": "compact", "kind": "sample"}),
    ("practice_started", {"source": "share", "kind": "cloud"}),
    ("practice_started", {"source": "direct", "kind": "sample"}),
    ("practice_started", {"source": "other", "kind": "sample"}),
    ("share_started", {"kind": "cloud", "surface": "player"}),
    ("share_handoff", {"kind": "cloud", "surface": "options"}),
    ("link_copied", {"kind": "cloud", "surface": "library"}),
])
def test_product_events_keep_allowlisted_values_and_drop_extra_props(name, props):
    raw = {**props, "url": "https://example.com/?campaign=private", "text": "private"}
    lesson = None if name == "landing_viewed" else "job_1"
    assert analytics.validate({"name": name, "props": raw, "lesson": lesson}) == (name, props, lesson)


@pytest.mark.parametrize(("name", "props"), [
    ("landing_viewed", {"page": "/upload"}),
    ("landing_viewed", {"source": "https://example.com"}),
    ("landing_viewed", {"layout": ["compact"]}),
    ("lesson_opened", {"source": "unknown"}),
    ("lesson_opened", {"layout": "desktop"}),
    ("lesson_opened", {"kind": "local"}),
    ("practice_started", {"source": {"value": "share"}}),
    ("practice_started", {"kind": None}),
    ("share_started", {"kind": "local"}),
    ("share_handoff", {"surface": "document"}),
    ("link_copied", {"surface": True}),
])
def test_product_events_with_invalid_enum_props_are_dropped(name, props):
    assert analytics.validate({"name": name, "props": props}) is None


@pytest.mark.parametrize("lesson", ["local-0123456789abcdef0123456789abcdef", "local-/bad id"])
def test_client_events_for_local_lessons_are_dropped(lesson):
    item = {"name": "lesson_opened", "lesson": lesson, "props": {"source": "direct"}}
    assert analytics.validate(item) is None
    assert analytics.ingest(_body(item), UA, None) == 0


def test_lesson_ids_in_extra_props_are_dropped():
    lesson = "local-0123456789abcdef0123456789abcdef"
    item = {"name": "lesson_opened", "props": {"lesson": lesson, "lesson_id": lesson, "source": "direct"}}
    assert analytics.validate(item) == ("lesson_opened", {"source": "direct"}, None)


def test_day_hash_depends_on_salt_ip_and_user_agent():
    a = analytics.day_hash(b"s1", "203.0.113.7", "UA")
    assert a == analytics.day_hash(b"s1", "203.0.113.7", "UA")
    assert a != analytics.day_hash(b"s2", "203.0.113.7", "UA"), "a new day's salt unlinks"
    assert a != analytics.day_hash(b"s1", "203.0.113.7", "UA2")
    assert b"203.0.113.7" not in a


def test_without_postgres_everything_is_dropped_and_nothing_raises(monkeypatch):
    monkeypatch.delenv("STEPWISE_JOB_BACKEND", raising=False)
    assert analytics.ingest(_body({"name": "tap_on_one"}), UA, "1.2.3.4") == 0
    analytics.record("job_created", {}, UA, None)
    analytics.record_finished({"job_id": "j", "state": "failed", "retry_count": 0}, "c", lambda: 1)


def test_database_errors_are_dropped_not_raised(monkeypatch):
    monkeypatch.setenv("STEPWISE_JOB_BACKEND", "postgres")
    monkeypatch.setenv("DATABASE_URL", "postgresql://nobody@127.0.0.1:1/none")
    monkeypatch.setattr(analytics.jobstore, "connection", lambda: (_ for _ in ()).throw(OSError("down")))
    assert analytics.ingest(_body({"name": "tap_on_one"}), UA, "1.2.3.4") == 0


def test_garbage_bodies_are_zero_not_errors():
    for body in [b"", b"{", b'{"name":"tap_on_one"}', b"x" * (analytics.MAX_BODY + 1)]:
        assert analytics.ingest(body, UA, None) == 0


def test_events_endpoint_answers_without_a_database(api, monkeypatch):  # noqa: F811
    monkeypatch.delenv("STEPWISE_JOB_BACKEND", raising=False)

    async def body():
        return _body({"name": "tap_on_one"})
    req = types.SimpleNamespace(headers=UA, client=None, body=body)
    assert asyncio.run(api.post_events(req, api.BackgroundTasks())) == {"accepted": 0}


def test_posthog_forward_sends_day_hash_only_and_is_off_without_a_key(monkeypatch):
    sent = []
    monkeypatch.setattr(analytics.urllib.request, "urlopen",
                        lambda req, timeout: sent.append(req) or types.SimpleNamespace(close=lambda: None))
    visitor = analytics.day_hash(b"salt", "203.0.113.7", "Mozilla/5.0 test")
    rows = [analytics.validate({"name": "loop_created", "lesson": "job_1",
                                "props": {"counts": 8, "via": "drag", "ip": "203.0.113.7"}})]

    monkeypatch.delenv("POSTHOG_KEY", raising=False)
    analytics.forward(visitor, rows, "2026-09-23T00:00:00+00:00")
    assert sent == [], "no key -> no request"

    monkeypatch.setenv("POSTHOG_KEY", "phc_test")
    monkeypatch.delenv("POSTHOG_HOST", raising=False)
    analytics.forward(visitor, rows, "2026-09-23T00:00:00+00:00")
    (req,) = sent
    assert req.full_url == "https://us.i.posthog.com/batch/"
    body = json.loads(req.data)
    assert body["api_key"] == "phc_test"
    (ev,) = body["batch"]
    assert ev["event"] == "loop_created" and ev["distinct_id"] == visitor.hex()
    assert ev["properties"] == {"counts": 8.0, "via": "drag",
                                "$process_person_profile": False, "$geoip_disable": True, "$ip": None}
    assert "job_1" not in req.data.decode()
    finished = analytics.posthog_batch("k", "job_unlisted", [("job_finished", {}, "job_unlisted")], "t")
    assert "job_unlisted" not in json.dumps(finished)
    assert finished["batch"][0]["distinct_id"].startswith("job:")
    assert "203.0.113.7" not in req.data.decode() and "Mozilla" not in req.data.decode()

    # A PostHog outage is dropped, never raised.
    monkeypatch.setattr(analytics.urllib.request, "urlopen", lambda *a, **k: 1 / 0)
    analytics.forward(visitor, rows, "2026-09-23T00:00:00+00:00")


# --------------------------------------------------------------------------
# postgres
# --------------------------------------------------------------------------

@pytest.fixture()
def pg(store, db):  # noqa: F811
    analytics._salt = None
    analytics._FINISHED.clear()
    return db


@needs_pg
def test_batch_is_stored_hashed_with_no_ip(pg):
    n = analytics.ingest(_body({"name": "lesson_opened", "lesson": "job_1", "props": {"ref": "tiktok.com"}},
                               {"name": "speed_changed", "props": {"speed": 0.5}},
                               {"name": "nope"}), UA, "203.0.113.7")
    assert n == 2
    analytics.ingest(_body({"name": "tap_on_one", "lesson": "job_1"}), UA, "203.0.113.7")
    analytics.ingest(_body({"name": "tap_on_one"}), {"user-agent": "other"}, "203.0.113.7")
    rows = pg.execute("SELECT name, job_id, day_hash FROM events ORDER BY id").fetchall()
    assert [r[0] for r in rows] == ["lesson_opened", "speed_changed", "tap_on_one", "tap_on_one"]
    assert rows[0][2] == rows[2][2], "same visitor, same day -> same hash"
    assert rows[3][2] != rows[0][2], "another browser -> another hash"
    assert "203.0.113.7" not in str(pg.execute("SELECT * FROM events").fetchall())


@needs_pg
def test_old_salts_are_deleted(pg):
    pg.execute("INSERT INTO analytics_salts VALUES (current_date - 2, 'old')")
    analytics.ingest(_body({"name": "tap_on_one"}), UA, "1.1.1.1")
    days = [r[0] for r in pg.execute("SELECT day FROM analytics_salts")]
    assert days == [analytics._today()]


@needs_pg
def test_utc_caps_ignore_time_zone_around_midnight(pg, monkeypatch):
    import datetime as dt
    monkeypatch.setenv("POSTHOG_KEY", "test")
    monkeypatch.setenv("POSTHOG_DAILY_CAP", "1")
    monkeypatch.setattr(analytics, "_today", lambda: dt.date(2026, 3, 8))
    with pg.transaction():
        pg.execute("SET LOCAL TIME ZONE 'America/Los_Angeles'")
        for ts in ("2026-03-07 23:59:59+00", "2026-03-08 00:00:01+00"):
            pg.execute("INSERT INTO events (occurred_at, name) VALUES (%s, 'tap_on_one')", (ts,))
        assert analytics._posthog_ok(pg)
        pg.execute("INSERT INTO events (occurred_at, name) VALUES ('2026-03-08 01:30:00+00', 'tap_on_one')")
        assert not analytics._posthog_ok(pg)


@needs_pg
def test_per_visitor_daily_cap(pg, monkeypatch):
    monkeypatch.setenv("STEPWISE_EVENTS_PER_DAY", "3")
    assert analytics.ingest(_body(*[{"name": "tap_on_one"}] * 5), UA, "1.1.1.1") == 3
    assert analytics.ingest(_body({"name": "tap_on_one"}), UA, "1.1.1.1") == 0
    assert analytics.ingest(_body({"name": "tap_on_one"}), UA, "2.2.2.2") == 1


@needs_pg
def test_ingest_defers_the_posthog_forward_only_with_a_key(pg, monkeypatch):
    deferred = []
    defer = lambda fn, *args: deferred.append((fn, args))  # noqa: E731
    monkeypatch.delenv("POSTHOG_KEY", raising=False)
    analytics.ingest(_body({"name": "tap_on_one"}), UA, "1.1.1.1", defer=defer)
    assert deferred == []
    monkeypatch.setenv("POSTHOG_KEY", "phc_test")
    analytics.ingest(_body({"name": "tap_on_one"}, {"name": "nope"}), UA, "1.1.1.1", defer=defer)
    ((fn, (visitor, rows, _when)),) = deferred
    assert fn is analytics.forward and rows == [("tap_on_one", {}, None)]
    assert visitor == pg.execute("SELECT day_hash FROM events ORDER BY id DESC LIMIT 1").fetchone()[0]


@needs_pg
def test_job_finished_is_recorded_once_per_attempt(pg):
    pg.execute("INSERT INTO events (name, job_id, occurred_at) VALUES ('dispatch', 'job_a', now() - interval '90 seconds')")
    doc = {"job_id": "job_a", "state": "failed", "retry_count": 0,
           "error": {"code": "export_error", "message": "x", "retryable": True}}
    analytics.record_finished(doc, "a", lambda: 1 / 0)
    analytics._FINISHED.clear()  # another replica
    analytics.record_finished(doc, "a", lambda: 1 / 0)
    analytics.record_finished(dict(doc, state="succeeded", error=None, retry_count=1), "a", lambda: 2)
    rows = [r[0] for r in pg.execute("SELECT props FROM events WHERE name = 'job_finished' ORDER BY id")]
    assert len(rows) == 2
    assert rows[0]["error_code"] == "export_error" and 85 <= rows[0]["wall_s"] <= 120
    assert rows[1]["persons"] == 2 and rows[1]["state"] == "succeeded"


@needs_pg
def test_job_finished_times_the_job_to_the_workers_finish_not_the_next_poll(pg):
    """Nobody was polling: the terminal status is first seen an hour after the
    worker finished. wall_s is the 100 s the job took, and the stages are there."""
    pg.execute("INSERT INTO events (name, job_id, occurred_at) VALUES ('dispatch', 'job_w', now() - interval '3600 seconds')")
    (dispatched,) = pg.execute("SELECT extract(epoch FROM max(occurred_at)) FROM events WHERE job_id = 'job_w'").fetchone()
    dispatched = float(dispatched)
    stage_at = {"started": dispatched + 12, "reconstructing": dispatched + 40, "finished": dispatched + 100}
    analytics.record_finished({"job_id": "job_w", "state": "succeeded", "retry_count": 0}, "w", lambda: 1, lambda: stage_at)
    (props,) = pg.execute("SELECT props FROM events WHERE name = 'job_finished' AND job_id = 'job_w'").fetchone()
    assert props["wall_s"] == 100
    assert props["stages"] == {"started": 12, "reconstructing": 40, "finished": 100}


@needs_pg
def test_a_long_gpu_queue_wait_warns_sentry_once(pg, monkeypatch):
    import observability
    sent = []
    monkeypatch.setattr(observability, "message", lambda text, *a, **k: sent.append(k))
    pg.execute("INSERT INTO events (name, job_id, occurred_at) VALUES ('dispatch', 'job_q', now() - interval '600 seconds')")
    (d,) = pg.execute("SELECT extract(epoch FROM max(occurred_at)) FROM events WHERE job_id = 'job_q'").fetchone()
    stage_at = {"started": float(d) + 150, "finished": float(d) + 300}
    doc = {"job_id": "job_q", "state": "succeeded", "retry_count": 0}
    analytics.record_finished(doc, "q", lambda: 1, lambda: stage_at)
    analytics._FINISHED.clear()
    analytics.record_finished(doc, "q", lambda: 1, lambda: stage_at)  # another replica: not again
    assert [k["queue_wait_s"] for k in sent] == ["150"]
    stage_at["started"] = float(d) + 12  # a normal wait
    analytics.record_finished(dict(doc, job_id="job_q2"), "q", lambda: 1, lambda: stage_at)
    assert len(sent) == 1


def test_stage_seconds_are_whole_seconds_since_dispatch():
    assert analytics.stage_seconds({"started": 1010.4, "finished": 1100.6, "junk": "x"}, 1000.0) == {"started": 10, "finished": 101}
    assert analytics.stage_seconds({"started": 5.0}, None) == {}


@needs_pg
def test_job_created_on_upload(api, pg, tmp_path):  # noqa: F811
    video = tmp_path / "clip.mp4"
    video.write_bytes(b"not really a video")
    req = types.SimpleNamespace(headers=UA, client=None)
    api._store_and_dispatch(str(video), "c1", {"duration_s": 12.34}, req)
    (props,) = pg.execute("SELECT props FROM events WHERE name = 'job_created'").fetchone()
    assert props == {"source": "file", "deduplicated": False, "seconds": 12.3}


@needs_pg
def test_rollup_folds_old_days_and_keeps_recent_rows(pg):
    old = "now() - interval '14 months'"
    for who in (b"a", b"a", b"b"):
        pg.execute(f"INSERT INTO events (name, day_hash, occurred_at, props) VALUES "
                   f"('play_seconds', %s, {old}, '{{\"seconds\": 30}}')", (who,))
    pg.execute(f"INSERT INTO events (name, occurred_at, props) VALUES ('job_finished', {old}, "
               "'{\"state\": \"failed\", \"error_code\": \"export_error\"}')")
    pg.execute("INSERT INTO events (name) VALUES ('tap_on_one')")
    assert analytics.rollup(pg, dry_run=True)["rolled_up_rows"] == 4
    assert pg.execute("SELECT count(*) FROM event_daily").fetchone()[0] == 0

    assert analytics.rollup(pg)["rolled_up_rows"] == 4
    assert [r[0] for r in pg.execute("SELECT name FROM events")] == ["tap_on_one"]
    daily = {(r[0], r[1]): r[2:] for r in pg.execute("SELECT name, detail, n, visitors, seconds FROM event_daily")}
    assert daily[("play_seconds", "")] == (3, 2, 90)
    assert daily[("job_finished", "failed:export_error")][0] == 1
    assert daily[("_visitors", "")][1] == 2
    assert analytics.rollup(pg)["rolled_up_rows"] == 0  # idempotent


@needs_pg
def test_job_events_are_forwarded_with_a_key_and_under_the_daily_cap(pg, monkeypatch):
    sent = []
    monkeypatch.setattr(analytics, "_forward_soon", lambda visitor, rows: sent.append((visitor, rows)))
    monkeypatch.setenv("POSTHOG_KEY", "phc_test")
    monkeypatch.setenv("POSTHOG_DAILY_CAP", "0")
    analytics.record("job_created", {"source": "file"}, UA, "1.1.1.1", job_id="job_x", clip_id="x")
    assert sent == []  # over today's cap: Neon only
    monkeypatch.delenv("POSTHOG_DAILY_CAP")
    analytics.record("job_created", {"source": "file"}, UA, "1.1.1.1", job_id="job_f", clip_id="f")
    analytics.record_finished({"job_id": "job_f", "state": "failed", "retry_count": 0,
                               "error": {"code": "export_error"}}, "f", lambda: 1)
    (created, finished) = sent
    assert created[1] == [("job_created", {"source": "file"}, "job_f")] and isinstance(created[0], bytes)
    assert finished[0] == "job_f" and finished[1][0][0] == "job_finished"
    completion = analytics.posthog_batch("k", "job_f", finished[1], "t")["batch"][0]
    assert completion["distinct_id"].startswith("job:") and "lesson" not in completion["properties"]
