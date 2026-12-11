"""ratelimit.py against real Postgres, plus the no-database path.

The Postgres tests reuse test_schema.py's fixtures (fresh schema per test) and
skip without DATABASE_URL, exactly like it. The degrade and header tests need
nothing and always run.
"""
from __future__ import annotations

import asyncio
import os

import pytest
from fastapi import HTTPException

import ratelimit
from test_retention import NO_REQUEST, _seed_lesson, api  # noqa: F401 -- fixtures
from test_schema import db, store  # noqa: F401 -- fixtures

needs_pg = pytest.mark.skipif(not os.environ.get("DATABASE_URL"),
                              reason="no DATABASE_URL -- see test_schema.py")


def _dispatches(db):
    return db.execute("SELECT count(*) FROM events WHERE name = 'dispatch'").fetchone()[0]


@needs_pg
def test_per_ip_hour_limit_refuses_without_recording(store, db, monkeypatch):
    monkeypatch.setenv("STEPWISE_LIMIT_IP_HOUR", "2")
    ratelimit.charge("203.0.113.7", "job_a", "a")
    ratelimit.charge("203.0.113.7", "job_b", "b")
    with pytest.raises(ratelimit.Limited) as e:
        ratelimit.charge("203.0.113.7", "job_c", "c")
    assert e.value.code == "too_many_lessons"
    assert 60 <= e.value.retry_after <= 3600
    assert _dispatches(db) == 2, "a refused request must not use up quota"

    ratelimit.charge("198.51.100.1", "job_d", "d")  # someone else is unaffected
    assert _dispatches(db) == 3

    # Hashed, never stored raw.
    dump = str(db.execute("SELECT * FROM events").fetchall())
    assert "203.0.113.7" not in dump and "198.51.100.1" not in dump


@needs_pg
def test_per_ip_day_limit(store, db, monkeypatch):
    monkeypatch.setenv("STEPWISE_LIMIT_IP_DAY", "1")
    ratelimit.charge("203.0.113.7", "job_a", "a")
    with pytest.raises(ratelimit.Limited):
        ratelimit.charge("203.0.113.7", "job_b", "b")


@needs_pg
def test_global_daily_cap_applies_across_ips(store, db, monkeypatch):
    monkeypatch.setenv("STEPWISE_LIMIT_GLOBAL_DAY", "3")
    for i in range(3):
        ratelimit.charge(f"198.51.100.{i}", f"job_{i}", str(i))
    with pytest.raises(ratelimit.Limited) as e:
        ratelimit.charge("192.0.2.99", "job_x", "x")
    assert e.value.code == "daily_limit_reached"
    assert "already made still open" in e.value.message


@needs_pg
def test_dispatches_outside_the_window_do_not_count(store, db, monkeypatch):
    monkeypatch.setenv("STEPWISE_LIMIT_IP_HOUR", "1")
    monkeypatch.setenv("STEPWISE_LIMIT_GLOBAL_DAY", "1")
    db.execute("INSERT INTO events (name, occurred_at) VALUES ('dispatch', now() - interval '25 hours')")
    ratelimit.charge("203.0.113.7", "job_a", "a")  # the old one aged out of both windows


@needs_pg
def test_dispatch_endpoint_answers_429_but_a_dedupe_hit_is_free(api, store, db, monkeypatch, tmp_path):  # noqa: F811
    """The wiring in api.py: exhausted quota is a 429 with Retry-After and the
    upload screen's error shape, and it spends nothing -- while re-opening an
    existing lesson still works, because a dedupe hit dispatches no GPU."""
    import fingerprint

    monkeypatch.setenv("STEPWISE_LIMIT_GLOBAL_DAY", "0")
    # Synthetic bytes exercise rate limits independently of valid media.
    monkeypatch.setattr(api.media, "prepare", lambda *args: None)
    monkeypatch.setattr(api.fingerprint, "probe_available", lambda: False)
    old = tmp_path / "old.mp4"
    old.write_bytes(b"already a lesson")
    _seed_lesson(api, "abc", "job_abc", fingerprint.fingerprint(str(old)))

    class _Upload:
        def __init__(self, path):
            self._f = open(path, "rb")

        async def read(self, n):
            return self._f.read(n)

    hit = asyncio.run(api.upload_clip(NO_REQUEST, _Upload(old)))
    assert hit.deduplicated and hit.clip_id == "abc"

    new = tmp_path / "new.mp4"
    new.write_bytes(b"never seen")
    with pytest.raises(HTTPException) as e:
        asyncio.run(api.upload_clip(NO_REQUEST, _Upload(new)))
    assert e.value.status_code == 429
    assert int(e.value.headers["Retry-After"]) >= 60
    assert e.value.detail["error"]["code"] == "daily_limit_reached"
    assert e.value.detail["error"]["retryable"] is True
    assert api._spawned == [] and set(api.uploads_volume.files) == {"/abc.mp4"}


@needs_pg
def test_removals_are_capped_per_ip_and_answer_429(api, store, db, monkeypatch):  # noqa: F811
    """5 removals a day per IP by default; the 6th is a 429 that deletes
    nothing. The events rows hold a hashed IP and the category, never the
    typed reason; an already-removed lesson is not charged."""
    import types
    from test_retention import _removal
    monkeypatch.setenv("STEPWISE_LIMIT_REMOVALS_IP_DAY", "2")
    me = types.SimpleNamespace(headers={}, client=types.SimpleNamespace(host="203.0.113.7"))
    for c in ("a", "b", "c"):
        _seed_lesson(api, c, f"job_{c}")
    api.remove_lesson("a", _removal(api, reason="that is me, jo@example.com"), me)
    api.remove_lesson("a", _removal(api), me)  # already gone: free
    api.remove_lesson("b", _removal(api, "other"), me)
    with pytest.raises(HTTPException) as e:
        api.remove_lesson("c", _removal(api), me)
    assert e.value.status_code == 429 and e.value.detail["error"]["code"] == "too_many_removals"
    assert int(e.value.headers["Retry-After"]) >= 60
    assert "/c.mp4" in api.uploads_volume.files, "a refused removal must delete nothing"

    rows = db.execute("SELECT clip_id, props FROM events WHERE name = 'removal' ORDER BY id").fetchall()
    assert rows == [("a", {"relationship": "i_am_in_it"}), ("b", {"relationship": "other"})]
    dump = str(db.execute("SELECT * FROM events").fetchall())
    assert "203.0.113.7" not in dump and "jo@example.com" not in dump

    # Someone else, and dispatches, are unaffected.
    other = types.SimpleNamespace(headers={}, client=types.SimpleNamespace(host="198.51.100.1"))
    api.remove_lesson("c", _removal(api), other)
    ratelimit.charge("203.0.113.7", "job_d", "d")


def test_no_postgres_means_allow_and_say_so_once(monkeypatch, capsys):
    monkeypatch.delenv("STEPWISE_JOB_BACKEND", raising=False)
    monkeypatch.setattr(ratelimit, "_warned", False)
    monkeypatch.setattr(ratelimit.jobstore, "connection",
                        lambda: pytest.fail("the volume backend must not touch a database"))
    for _ in range(3):
        ratelimit.charge("203.0.113.7", "job_a", "a")
    assert capsys.readouterr().out.count("limits are OFF") == 1


def test_client_ip_trusts_the_forwarded_header_only_with_the_origin_key(monkeypatch):
    fwd = {"x-stepwise-client-ip": "1.1.1.1", "cf-connecting-ip": "2.2.2.2",
           "x-forwarded-for": "4.4.4.4"}
    monkeypatch.delenv("STEPWISE_ORIGIN_KEY", raising=False)
    assert ratelimit.client_ip(fwd, "3.3.3.3") == "3.3.3.3", "no key: nothing forwarded is believed"
    monkeypatch.setenv("STEPWISE_ORIGIN_KEY", "k")
    assert ratelimit.client_ip(fwd, "3.3.3.3") == "3.3.3.3", "forged: wrong/missing key"
    assert ratelimit.client_ip({**fwd, "x-stepwise-origin-key": "k"}, "3.3.3.3") == "1.1.1.1"
    assert ratelimit.client_ip({}, None) == "unknown"


def test_origin_gate_hides_everything_but_health_from_direct_callers(api, monkeypatch):  # noqa: F811
    import json

    def get(path, headers=()):
        # Raw ASGI: TestClient needs httpx, which CI does not install here.
        scope = {"type": "http", "asgi": {"version": "3.0"}, "http_version": "1.1",
                 "method": "GET", "scheme": "http", "path": path, "raw_path": path.encode(),
                 "query_string": b"", "root_path": "", "headers": list(headers),
                 "client": ("127.0.0.1", 1), "server": ("testserver", 80)}
        body = []

        async def receive():
            return {"type": "http.request", "body": b"", "more_body": False}

        async def send(msg):
            if msg["type"] == "http.response.body":
                body.append(msg.get("body", b""))

        asyncio.run(api.app(scope, receive, send))
        return json.loads(b"".join(body))

    monkeypatch.setenv("STEPWISE_ORIGIN_KEY", "k")
    assert get("/jobs/job_x") == {"detail": "Not found."}  # the gate
    assert get("/jobs/job_x", [(b"x-stepwise-origin-key", b"k")]) == \
        {"detail": "No lesson at this link."}  # the handler


def test_retry_stops_after_two(api):  # noqa: F811
    import json
    failed = {"schema_version": "1.0.0", "job_id": "job_r", "state": "failed", "stage_message": "",
              "progress": None, "retry_count": 2,
              "error": {"code": "pipeline_error", "message": "boom", "retryable": True}}
    api.results_volume.files["/job_r.job-status.json"] = json.dumps(failed).encode()
    api.results_volume.files["/job_r.job-meta.json"] = b'{"clip_id": "r"}'
    with pytest.raises(HTTPException) as e:
        api.retry_job("job_r", NO_REQUEST)
    assert e.value.status_code == 409 and e.value.detail["error"]["code"] == "retries_exhausted"


@needs_pg
def test_fetches_are_capped_per_platform_for_everyone(store, db, monkeypatch):
    """legal-public-learning.md §6(b)5: one rolling-hour cap per host, shared
    by every IP; a refusal records nothing; the rows hold the host only."""
    monkeypatch.setenv("STEPWISE_LIMIT_FETCH_HOST_HOUR", "2")
    db.execute("INSERT INTO events (name, occurred_at, props) "
               "VALUES ('fetch', now() - interval '61 minutes', '{\"host\": \"tiktok\"}')")  # aged out
    ratelimit.charge_fetch("tiktok")
    ratelimit.charge_fetch("tiktok")
    with pytest.raises(ratelimit.Limited) as e:
        ratelimit.charge_fetch("tiktok")
    assert e.value.code == "fetch_limit_reached" and "TikTok" in e.value.message
    assert "as a file" in e.value.message and 60 <= e.value.retry_after <= 3600
    ratelimit.charge_fetch("youtube")  # the other platform is unaffected
    rows = db.execute("SELECT props, day_hash, clip_id FROM events WHERE name = 'fetch' "
                      "AND occurred_at > now() - interval '1 hour' ORDER BY id").fetchall()
    assert rows == [({"host": "tiktok"}, None, None)] * 2 + [({"host": "youtube"}, None, None)]


@needs_pg
def test_check_refuses_like_charge_but_records_nothing(store, db, monkeypatch):
    monkeypatch.setenv("STEPWISE_LIMIT_IP_HOUR", "1")
    ratelimit.check("9.9.9.9")
    assert _dispatches(db) == 0
    ratelimit.charge("9.9.9.9", "job_c", "c")
    with pytest.raises(ratelimit.Limited):
        ratelimit.check("9.9.9.9")
    assert _dispatches(db) == 1


def test_db_outage_refuses_dispatch_with_503_but_lets_removals_through(monkeypatch):
    """The global cap is the spend guard, so a dispatch that cannot be counted
    is refused (503, retryable) and Sentry hears once a day; a removal that
    cannot be counted still goes through."""
    monkeypatch.setenv("STEPWISE_JOB_BACKEND", "postgres")
    monkeypatch.setenv("DATABASE_URL", "postgresql://unused")

    def down():
        raise OSError("neon is down")
    monkeypatch.setattr(ratelimit.jobstore, "connection", down)
    monkeypatch.setattr(ratelimit, "_SENT", {})
    sent = []
    import observability
    monkeypatch.setattr(observability, "message", lambda text, *a, **k: sent.append(text))

    for call in (lambda: ratelimit.charge("203.0.113.7", "job_a", "a"),
                 lambda: ratelimit.check("203.0.113.7")):
        with pytest.raises(ratelimit.Limited) as e:
            call()
        assert e.value.status == 503 and e.value.code == "limits_unavailable"
    assert len(sent) == 1, "once a day, not once a request"
    ratelimit.charge_removal("203.0.113.7", "a", "other")  # fail-open: no raise


@needs_pg
def test_defaults_let_a_shared_network_through_and_say_network(store, db, monkeypatch):
    for k in ("STEPWISE_LIMIT_IP_HOUR", "STEPWISE_LIMIT_IP_DAY", "STEPWISE_LIMIT_GLOBAL_DAY"):
        monkeypatch.delenv(k, raising=False)
    for i in range(20):  # a studio behind one NAT
        ratelimit.charge("203.0.113.7", f"job_{i}", str(i))
    with pytest.raises(ratelimit.Limited) as e:
        ratelimit.charge("203.0.113.7", "job_x", "x")
    assert "this network" in e.value.message and "You have" not in e.value.message


@needs_pg
def test_global_cap_tells_sentry_once_a_day(store, db, monkeypatch):
    monkeypatch.setenv("STEPWISE_LIMIT_GLOBAL_DAY", "0")
    monkeypatch.setattr(ratelimit, "_SENT", {})
    sent = []
    import observability
    monkeypatch.setattr(observability, "message", lambda text, *a, **k: sent.append(text))
    for _ in range(3):
        with pytest.raises(ratelimit.Limited):
            ratelimit.charge("203.0.113.7", "job_a", "a")
    assert sent == ["Global daily dispatch cap reached"]


def test_prewarm_skips_the_gpu_for_a_refused_ip(api, monkeypatch):  # noqa: F811
    """No GPU container for an upload the limits will refuse: the check runs
    before the spawn."""
    import types

    def over(ip):
        raise ratelimit.Limited("too_many_lessons", "no", 60)
    monkeypatch.setattr(ratelimit, "check", over)
    req = types.SimpleNamespace(method="POST", url=types.SimpleNamespace(path="/clips"),
                                headers={}, client=None, state=types.SimpleNamespace())

    async def call_next(_):
        return "response"
    assert asyncio.run(api._prewarm_gpu(req, call_next)) == "response"
    assert api._prewarmed == [] and not hasattr(req.state, "gpu_token")
