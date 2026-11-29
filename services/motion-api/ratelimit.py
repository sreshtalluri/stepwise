"""Who may start a GPU run, and how many runs a day there are.

Every reconstruction costs GPU (about $0.25-0.35 a job all-in as of 2026-11:
the L40S stage, the pre-warm's cold start and model load, the export), and a
public URL means anyone can loop a script at `POST /clips`. Two ceilings:

    per client IP   STEPWISE_LIMIT_IP_HOUR   (default 20)  -- an IP is often a
                    STEPWISE_LIMIT_IP_DAY    (default 50)     whole studio or campus
                                                              behind one NAT, so
                                                              these are per network,
                                                              not per person
    everyone        STEPWISE_LIMIT_GLOBAL_DAY (default 200) -- the spend guard:
                                                              worst case ~$70/day,
                                                              and the only ceiling
                                                              a spoofed header
                                                              cannot dodge

And one that is not about our spend: downloads per platform,
STEPWISE_LIMIT_FETCH_HOST_HOUR (default 30), so link lessons never hammer
TikTok or YouTube (`charge_fetch`).

**Only a real dispatch is charged.** `charge()` is called at the top of
`api._store_and_dispatch`, i.e. after both dedupe layers have said "no existing
lesson". A dedupe hit spends no GPU, so it spends no quota either -- re-opening
a lesson you (or a friend) already made must never be what locks you out.

**Storage: the `events` table, no new schema.** A dispatch is recorded as one
`events` row, `name = 'dispatch'`, with `day_hash` = HMAC(secret, UTC date + IP).
That is 001_init.sql's own privacy rule applied here: the IP is hashed with a
salt that rotates daily and then discarded -- there is still no IP column
anywhere. Two differences from the analytics day_hash, both deliberate: the
user agent is left out (it is one header to change, so it would make the limit
optional), and the secret is server-side so the 2^32 IPv4 space cannot simply
be hashed through. `events` rows are not deleted by a removal, so taking a
lesson down does not refund its dispatch.

ponytail: the daily salt means the per-IP counts reset at UTC midnight rather
than rolling -- the price of cross-day unlinkability. Accepted.

**No Postgres configured: allow.** The Volume job backend means no shared
counter across Modal replicas, and an in-memory one would be a limit per
container, which is not a limit. So it allows, and says so once in the log --
the same stance /health takes on missing config.

**A database error: dispatch fails closed, removal fails open.** A dispatch
(charge/check) that cannot count is refused with a 503 "try again shortly":
an outage that allowed every dispatch would turn the global cap -- the spend
guard -- off exactly when nobody is watching it. A removal that cannot count
still goes through: taking a lesson down must never wait on the database.
"""
from __future__ import annotations

import datetime as dt
import hashlib
import hmac
import json
import os

import jobstore

# An arbitrary constant: one advisory lock serialises charge() across replicas
# so two simultaneous requests cannot both read "199" and both dispatch.
_LOCK_KEY = 0x5354_4550  # "STEP"

_warned = False


class Limited(Exception):
    def __init__(self, code: str, message: str, retry_after: int, status: int = 429):
        super().__init__(code)
        self.code, self.message, self.retry_after, self.status = code, message, retry_after, status


def _limit(name: str, default: int) -> int:
    return int(os.environ.get(name) or default)


def origin_key_ok(headers) -> bool:
    """True when this request came through the Cloudflare Worker.

    The Worker (apps/web/app/api/[...path]/route.ts) adds
    `x-stepwise-origin-key`; STEPWISE_ORIGIN_KEY (Modal Secret `stepwise-origin`)
    is the same value. Unset means dev/local: everything is "from the Worker".
    """
    key = os.environ.get("STEPWISE_ORIGIN_KEY")
    if not key:
        return True
    return hmac.compare_digest(headers.get("x-stepwise-origin-key", ""), key)


def client_ip(headers, client_host: str | None) -> str:
    """The address to charge.

    Behind the Worker, the socket peer is Cloudflare and so is any
    CF-Connecting-IP on a Worker subrequest (a fixed Workers egress address,
    which would put every learner in one bucket). So the Worker forwards the
    learner's address as `x-stepwise-client-ip`, and that header is believed
    ONLY alongside a valid origin key -- anyone else could set it. Without
    the Worker (dev, or no key configured) the socket peer is the caller:
    Modal's asgi proxy puts the real address in request.client.host (checked
    live, 2026-09-23).
    """
    if os.environ.get("STEPWISE_ORIGIN_KEY") and origin_key_ok(headers):
        forwarded = headers.get("x-stepwise-client-ip", "").strip()
        if forwarded:
            return forwarded
    return client_host or "unknown"


def _ip_hash(conn, ip: str, today: dt.date) -> bytes:
    """HMAC under today's RANDOM salt (analytics_salts: one per UTC day, older ones
    deleted), so a past day's hash cannot be recomputed by anyone, us included --
    which is what /privacy promises. It used a fixed secret (falling back to
    DATABASE_URL) before 2026-09-25."""
    import analytics  # here, not at the top: analytics imports this module
    return hmac.new(analytics._salt_for(conn, today), f"{today.isoformat()}|{ip}".encode(),
                    hashlib.sha256).digest()


def _loosely(seconds: int) -> str:
    # DESIGN.md §7c: time stated loosely, never a countdown.
    return "in about an hour" if seconds <= 3600 else f"in about {round(seconds / 3600)} hours"


def check(ip: str) -> None:
    """Raise Limited if `ip` could not dispatch now; record nothing.

    For work that costs us before the dispatch does -- the link door's
    download. charge() still decides at dispatch; this only stops an IP that
    is already over from making us fetch a video first.
    """
    _guarded(lambda: _charge(ip, None, None), fail_closed=True)


def charge(ip: str, job_id: str, clip_id: str) -> None:
    """Record one dispatch for `ip`, or raise Limited without recording it."""
    _guarded(lambda: _charge(ip, job_id, clip_id), fail_closed=True)


def charge_removal(ip: str, clip_id: str, relationship: str) -> None:
    """Record one takedown for `ip`, or raise Limited without recording it.

    A removal deletes a lesson for everyone holding its link, and with no
    accounts anyone holding the link can ask (OPEN-DECISIONS D5/D7). One
    person clearing out every lesson they were shared is the abuse this caps:
    STEPWISE_LIMIT_REMOVALS_IP_DAY (default 5). Same `events` table, same
    daily-salted day_hash, name 'removal'; `props` holds the relationship
    category only -- never the free-text reason.
    """
    _guarded(lambda: _charge_removal(ip, clip_id, relationship))


def charge_fetch(host: str) -> None:
    """Record one download from `host` (yt-dlp's extractor: "tiktok",
    "youtube"), or raise Limited without recording it.

    One cap per platform for everyone together, so link lessons never hammer
    TikTok or YouTube however many people paste at once
    (legal-public-learning.md §6(b)5): STEPWISE_LIMIT_FETCH_HOST_HOUR
    (default 30, a rolling hour). Charged before the download, and kept even if
    the download then fails: the request reached the platform either way. A
    dedupe hit downloads nothing and is not charged. The metadata probe before
    it is not counted. `events` row name 'fetch', `props` = the host only: no
    IP hash, no clip.
    """
    _guarded(lambda: _charge_fetch(host), fail_closed=True)


def _guarded(fn, fail_closed: bool = False) -> None:
    global _warned
    if not jobstore.postgres_enabled():
        if not _warned:
            print("[ratelimit] no postgres job backend -- dispatch limits are OFF")
            _warned = True
        return
    try:
        fn()
    except Limited:
        raise
    except Exception as e:  # noqa: BLE001
        if not fail_closed:
            print(f"[ratelimit] could not check limits, allowing: {type(e).__name__}: {e}")
            return
        print(f"[ratelimit] could not check limits, refusing dispatch: {type(e).__name__}: {e}")
        _once_a_day("db", "Dispatch refused: rate-limit database unreachable",
                    error=type(e).__name__)
        raise Limited("limits_unavailable",
                      "We can't start new lessons right this minute. Try again shortly -- "
                      "lessons already made still open.", 60, status=503) from None


_SENT: dict[str, dt.date] = {}


def _once_a_day(what: str, text: str, **tags) -> None:
    """A Sentry message the first time `what` happens each UTC day, per
    container (the analytics PostHog-cap pattern). Never raises."""
    today = dt.datetime.now(dt.timezone.utc).date()
    if _SENT.get(what) == today:
        return
    _SENT[what] = today
    try:
        import observability
        observability.message(text, "web", level="warning", **tags)
    except Exception:  # noqa: BLE001 -- an alert must never break a request
        pass


def _charge(ip: str, job_id: str, clip_id: str) -> None:
    now = dt.datetime.now(dt.timezone.utc)
    midnight = dt.datetime.combine(now.date() + dt.timedelta(days=1), dt.time(), dt.timezone.utc)
    ip_hour, ip_day, global_day = (_limit("STEPWISE_LIMIT_IP_HOUR", 20),
                                   _limit("STEPWISE_LIMIT_IP_DAY", 50),
                                   _limit("STEPWISE_LIMIT_GLOBAL_DAY", 200))

    with jobstore.connection() as conn, conn.transaction():
        conn.execute("SELECT pg_advisory_xact_lock(%s)", (_LOCK_KEY,))
        ip_hash = _ip_hash(conn, ip, now.date())

        def window(hours: int, by_ip: bool):
            sql = ("SELECT count(*), min(occurred_at) FROM events "
                   "WHERE name = 'dispatch' AND occurred_at > now() - make_interval(hours => %s)")
            args: tuple = (hours,)
            if by_ip:
                sql += " AND day_hash = %s"
                args += (ip_hash,)
            return conn.execute(sql, args).fetchone()

        def wait(oldest, hours: int, cap=None) -> int:
            # When the oldest counted dispatch ages out, a slot frees up.
            free_at = (oldest or now) + dt.timedelta(hours=hours)  # None: a limit of 0
            if cap is not None:
                free_at = min(free_at, cap)
            return max(60, int((free_at - now).total_seconds()))

        n, oldest = window(24, by_ip=False)
        if n >= global_day:
            s = wait(oldest, 24)
            _once_a_day("cap", "Global daily dispatch cap reached", cap=str(global_day))
            raise Limited("daily_limit_reached",
                          "New lessons are paused for now — today's limit is reached. "
                          f"Try again {_loosely(s)}. Lessons already made still open.", s)
        n, oldest = window(24, by_ip=True)
        if n >= ip_day:
            s = wait(oldest, 24, cap=midnight)  # the salt rotates at midnight
            raise Limited("too_many_lessons",
                          f"{ip_day} lessons have been started from this network today, which is the limit. "
                          f"Try again {_loosely(s)}.", s)
        n, oldest = window(1, by_ip=True)
        if n >= ip_hour:
            s = wait(oldest, 1, cap=midnight)
            raise Limited("too_many_lessons",
                          f"{ip_hour} lessons have been started from this network in the last hour, which is the limit. "
                          f"Try again {_loosely(s)}.", s)

        if job_id is None:
            return  # check(): nothing to record
        conn.execute("INSERT INTO events (name, clip_id, job_id, day_hash) "
                     "VALUES ('dispatch', %s, %s, %s)", (clip_id, job_id, ip_hash))


def _charge_fetch(host: str) -> None:
    from ingest import _HOST_NAMES
    now = dt.datetime.now(dt.timezone.utc)
    cap = _limit("STEPWISE_LIMIT_FETCH_HOST_HOUR", 30)
    with jobstore.connection() as conn, conn.transaction():
        conn.execute("SELECT pg_advisory_xact_lock(%s)", (_LOCK_KEY,))
        n, oldest = conn.execute(
            "SELECT count(*), min(occurred_at) FROM events WHERE name = 'fetch' "
            "AND props->>'host' = %s AND occurred_at > now() - interval '1 hour'", (host,)).fetchone()
        if n >= cap:
            s = max(60, int(((oldest or now) + dt.timedelta(hours=1) - now).total_seconds()))
            raise Limited("fetch_limit_reached",
                          f"We fetch only so many {_HOST_NAMES.get(host, host)} videos an hour, and "
                          f"that many have been fetched. Try again {_loosely(s)}, or add the video as a file.", s)
        conn.execute("INSERT INTO events (name, props) VALUES ('fetch', %s::jsonb)",
                     (json.dumps({"host": host}),))


def _charge_removal(ip: str, clip_id: str, relationship: str) -> None:
    now = dt.datetime.now(dt.timezone.utc)
    midnight = dt.datetime.combine(now.date() + dt.timedelta(days=1), dt.time(), dt.timezone.utc)
    cap = _limit("STEPWISE_LIMIT_REMOVALS_IP_DAY", 5)
    with jobstore.connection() as conn, conn.transaction():
        conn.execute("SELECT pg_advisory_xact_lock(%s)", (_LOCK_KEY,))
        ip_hash = _ip_hash(conn, ip, now.date())
        n = conn.execute("SELECT count(*) FROM events WHERE name = 'removal' AND day_hash = %s "
                         "AND occurred_at > now() - interval '24 hours'", (ip_hash,)).fetchone()[0]
        if n >= cap:
            # The salt rotates at midnight, so that is when this IP's count resets.
            s = max(60, int((midnight - now).total_seconds()))
            raise Limited("too_many_removals",
                          f"You have removed {cap} lessons today, which is the limit. "
                          f"Try again {_loosely(s)}.", s)
        conn.execute("INSERT INTO events (name, clip_id, day_hash, props) "
                     "VALUES ('removal', %s, %s, %s::jsonb)",
                     (clip_id, ip_hash, json.dumps({"relationship": relationship})))
