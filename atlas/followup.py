"""Atlas speaks first: digests, reminders and resurfaced ideas, so nothing waits for him to ask.

  * morning digest (Mon-Sat 07:00): overdue, due today, waiting for an answer too long,
    loops waiting for his confirmation, open questions;
  * evening summary (Mon-Sat 19:00): what came in and was closed today, what is due tomorrow;
  * weekly review (Sunday 18:00): "what should I follow up on": overdue, waiting, stale loops,
    decisions of the week and up to 3 old ideas brought back (each idea at most once in 4 weeks);
  * a reminder in Apple Reminders for every open loop whose reminder time is still ahead;
    completing it on the iPhone moves the loop to "перевіряю" and asks for confirmation (a
    dismissed notification must not close a loop); a tick in the sheet or "так" closes it;
  * people summary rows for the sheet tab "Люди" (used by atlas.mirror).

Everything here is computed by code from the database: no Claude call, no cost, no invention.
Delivery = Apple Reminders (iPhone notification) + a text copy in ~/Atlas/digests/.
State (what was already sent) lives in ~/Atlas/followup.db, so a restart never repeats a digest.

Run:  python3 -m atlas.followup            (service, LaunchAgent com.atlas.followup)
      python3 -m atlas.followup --print morning|evening|weekly   (show text, send nothing)
"""
from __future__ import annotations

import argparse
import hashlib
import json
import logging
import os
import sqlite3
import time
from datetime import date, datetime, timedelta
from pathlib import Path
from typing import Any, Callable

from .dates import TZ

log = logging.getLogger("atlas.followup")

WEEKDAYS = ["пн", "вт", "ср", "чт", "пт", "сб", "нд"]
WAITING_NUDGE_DAYS = 3
STALE_DAYS = 7
IDEA_AFTER_DAYS = 30
IDEA_REPEAT_DAYS = 28
IDEAS_PER_WEEK = 3
OPEN = ("needs_info", "active", "waiting", "done_claimed", "verifying")

DEFAULT_SCHEDULE = {
    "morning": {"time": "07:00", "days": [0, 1, 2, 3, 4, 5]},
    "evening": {"time": "19:00", "days": [0, 1, 2, 3, 4, 5]},
    "weekly": {"time": "18:00", "days": [6]},
}
LATE_LIMIT = timedelta(hours=3)     # Mac asleep at the time: still send if at most 3 h late


# ---------------------------------------------------------------- small helpers
def _ro(db: str | Path) -> sqlite3.Connection:
    c = sqlite3.connect(f"file:{Path(db).expanduser()}?mode=ro", uri=True, timeout=30)
    c.row_factory = sqlite3.Row
    return c


def _dt(iso: str | None) -> datetime | None:
    """Stored timestamps -> aware local datetime. A bare 'YYYY-MM-DD' -> end of that day."""
    if not iso:
        return None
    try:
        if len(iso) == 10:
            return datetime.combine(date.fromisoformat(iso), datetime.max.time(), TZ)
        dt = datetime.fromisoformat(iso.replace("Z", "+00:00"))
    except ValueError:
        return None
    return dt.replace(tzinfo=TZ) if dt.tzinfo is None else dt.astimezone(TZ)


def _due_day(loop: dict[str, Any]) -> date | None:
    d = loop.get("due_at")
    try:
        return date.fromisoformat(d[:10]) if d else None
    except ValueError:
        return None


def _ddmm(d: date) -> str:
    return f"{d:%d.%m}"


def _due_text(loop: dict[str, Any]) -> str:
    d = loop.get("due_at") or ""
    if not d:
        return ""
    out = f"{d[8:10]}.{d[5:7]}"
    if len(d) > 10:
        out += f" {d[11:16]}"
    return out


def _who(loop: dict[str, Any]) -> str:
    parts = []
    if loop.get("assigned_by"):
        parts.append(f"доручив {loop['assigned_by']}")
    if loop.get("waiting_on"):
        parts.append(f"чекаю на {loop['waiting_on']}")
    return ", ".join(parts)


def _line(loop: dict[str, Any], extra: str = "") -> str:
    bits = [b for b in (f"строк {_due_text(loop)}" if loop.get("due_at") else "", _who(loop), extra) if b]
    return f"• {loop['title']}" + (f" ({'; '.join(bits)})" if bits else "") + f" [#{loop['id']}]"


def _open_loops(c: sqlite3.Connection) -> list[dict[str, Any]]:
    return [dict(r) for r in c.execute(
        f"SELECT * FROM loops WHERE state IN ({','.join('?' * len(OPEN))}) "
        "ORDER BY due_at IS NULL, due_at, id", OPEN)]


def _section(title: str, lines: list[str], limit: int = 12) -> list[str]:
    if not lines:
        return []
    out = [f"{title} ({len(lines)}):"] + lines[:limit]
    if len(lines) > limit:
        out.append(f"  …і ще {len(lines) - limit} (див. таблицю «Цикли»)")
    return out + [""]


def _overdue(loop: dict[str, Any], now: datetime) -> bool:
    due = _dt(loop.get("due_at"))
    return due is not None and due < now and loop["state"] not in ("done_claimed", "verifying")


def _waiting_days(loop: dict[str, Any], now: datetime) -> int | None:
    if loop["state"] != "waiting" and loop["kind"] != "waiting_for":
        return None
    if loop["state"] in ("done_claimed", "verifying"):
        return None
    upd = _dt(loop.get("updated_at"))
    return (now - upd).days if upd else None


# ---------------------------------------------------------------- digests
def morning(c: sqlite3.Connection, now: datetime) -> tuple[str, str]:
    today = now.date()
    loops = _open_loops(c)
    overdue = [_line(l) for l in loops if _overdue(l, now)]
    due_today = [_line(l) for l in loops if _due_day(l) == today and not _overdue(l, now)
                 and l["state"] not in ("done_claimed", "verifying")]   # listed under "підтверди"
    waiting = []
    for l in loops:
        days = _waiting_days(l, now)
        if days is not None and days >= WAITING_NUDGE_DAYS:
            waiting.append(_line(l, f"без відповіді {days} дн. — перепитати?"))
    confirm = [_line(l) for l in loops if l["state"] in ("done_claimed", "verifying")]
    questions = [f"• {r['text']}" for r in c.execute(
        "SELECT text FROM questions WHERE status='open' ORDER BY id DESC LIMIT 5")]
    body: list[str] = []
    body += _section("Прострочено", overdue)
    body += _section("На сьогодні", due_today)
    body += _section("Чекаю відповідь надто довго", waiting)
    body += _section("Кажуть, що зроблено — підтверди (галочка в таблиці або «так»)", confirm)
    body += _section("Atlas питає", questions, limit=5)
    body.append(f"Усього відкритих справ: {len(loops)}.")
    if not (overdue or due_today or waiting or confirm):
        body.insert(0, "Термінового нічого. ")
    title = (f"Atlas · {WEEKDAYS[today.weekday()]} {_ddmm(today)}: "
             f"{len(overdue)} простроч., {len(due_today)} на сьогодні, {len(waiting)} чекаю")
    return title, "\n".join(body).strip()


def _closed_between(c: sqlite3.Connection, start: datetime, end: datetime) -> list[dict[str, Any]]:
    out = []
    for e in c.execute("SELECT object_id, payload, at FROM events WHERE object_type='loop' "
                       "AND type='state_changed' ORDER BY id"):
        at = _dt(e["at"])
        p = json.loads(e["payload"])
        if at and start <= at < end and p.get("to") == "closed":
            out.append(p.get("after") or {"id": e["object_id"], "title": "?"})
    return out


def _created_between(c: sqlite3.Connection, start: datetime, end: datetime) -> list[dict[str, Any]]:
    out = []
    for e in c.execute("SELECT payload, at FROM events WHERE object_type='loop' AND type='created' "
                       "ORDER BY id"):
        at = _dt(e["at"])
        if at and start <= at < end:
            out.append(json.loads(e["payload"]).get("after") or {})
    return out


def evening(c: sqlite3.Connection, now: datetime) -> tuple[str, str]:
    today = now.date()
    start = datetime.combine(today, datetime.min.time(), TZ)
    end = start + timedelta(days=1)
    msgs = sum(1 for r in c.execute("SELECT received_at FROM inbox")
               if (d := _dt(r["received_at"])) and start <= d < end)
    created = _created_between(c, start, end)
    closed = _closed_between(c, start, end)
    loops = _open_loops(c)
    tomorrow = today + timedelta(days=1)
    if tomorrow.weekday() == 6:          # Sunday off: show Monday
        tomorrow += timedelta(days=1)
    due_next = [_line(l) for l in loops if _due_day(l) == tomorrow]
    overdue = [l for l in loops if _overdue(l, now)]
    body = [f"Сьогодні надійшло записів: {msgs}. Нових справ: {len(created)}. Закрито: {len(closed)}.", ""]
    body += _section("Закрито сьогодні", [f"• {l.get('title', '?')} [#{l.get('id')}]" for l in closed])
    body += _section("Нове сьогодні", [f"• {l.get('title', '?')} [#{l.get('id')}]" for l in created])
    body += _section(f"На {WEEKDAYS[tomorrow.weekday()]} {_ddmm(tomorrow)}", due_next)
    if overdue:
        body.append(f"Ще прострочено: {len(overdue)} (список — у ранковому огляді).")
    title = (f"Atlas · підсумок {_ddmm(today)}: закрито {len(closed)}, нових {len(created)}, "
             f"на завтра {len(due_next)}")
    return title, "\n".join(body).strip()


def weekly(c: sqlite3.Connection, now: datetime, surfaced: dict[int, str] | None = None
           ) -> tuple[str, str, list[int]]:
    """Returns (title, body, ids of ideas brought back)."""
    surfaced = surfaced or {}
    end = now
    start = now - timedelta(days=7)
    created = _created_between(c, start, end)
    closed = _closed_between(c, start, end)
    loops = _open_loops(c)
    overdue = [_line(l) for l in loops if _overdue(l, now)]
    waiting = []
    for l in loops:
        days = _waiting_days(l, now)
        if days is not None and days >= WAITING_NUDGE_DAYS:
            waiting.append(_line(l, f"без відповіді {days} дн."))
    stale = []
    for l in loops:
        upd = _dt(l.get("updated_at"))
        if not l.get("due_at") and l["state"] in ("active", "needs_info") and upd \
                and (now - upd).days >= STALE_DAYS:
            stale.append(_line(l, f"без руху {(now - upd).days} дн."))
    decisions = []
    for r in c.execute("SELECT e.*, i.received_at FROM entries e JOIN inbox i ON i.id=e.inbox_id "
                       "WHERE e.kind='decision' ORDER BY e.id"):
        at = _dt(r["received_at"])
        if at and start <= at < end:
            who = f" ({r['people']})" if "people" in r.keys() and r["people"] else ""
            decisions.append(f"• {r['text'][:160]}{who}")
    ideas = []
    for r in c.execute("SELECT * FROM ideas WHERE status IN ('new','exploring','planned') "
                       "ORDER BY last_touched_at, id"):
        touched = _dt(r["last_touched_at"])
        if not touched or (now - touched).days < IDEA_AFTER_DAYS:
            continue
        if (s := _dt(surfaced.get(r["id"]))) and (now - s).days < IDEA_REPEAT_DAYS:
            continue
        ideas.append(r)
        if len(ideas) >= IDEAS_PER_WEEK:
            break
    body = [f"За тиждень: нових справ {len(created)}, закрито {len(closed)}, "
            f"відкритих зараз {len(loops)}.", ""]
    body += _section("Прострочено", overdue)
    body += _section("Чекаю відповідь (перепитати)", waiting)
    body += _section("Без строку й без руху тиждень+ (зробити, призначити строк чи скасувати?)", stale)
    body += _section("Рішення тижня", decisions)
    body += _section("Ідеї, до яких давно не повертався",
                     [f"• {i['title']} — з {i['last_touched_at'][:10]} [ідея #{i['id']}]" for i in ideas])
    title = (f"Atlas · тиждень до {_ddmm(now.date())}: підтягнути {len(overdue) + len(waiting) + len(stale)}"
             f", закрито {len(closed)}")
    return title, "\n".join(body).strip(), [i["id"] for i in ideas]


# ---------------------------------------------------------------- people (sheet tab «Люди»)
PEOPLE_HEADER = ["Людина", "Доручив(ла) мені — відкриті", "Чекаю від неї/нього — відкриті",
                 "Прострочено", "Закрито справ з цією людиною", "Рішення (кількість)",
                 "Остання справа (дата)", "Відкриті справи"]


def _norm_name(name: str) -> str:
    return " ".join(name.replace(".", " ").split()).casefold()


def people_rows(c: sqlite3.Connection, now: datetime | None = None) -> dict[str, list[Any]]:
    now = now or datetime.now(TZ)
    people: dict[str, dict[str, Any]] = {}

    def person(name: str) -> dict[str, Any]:
        key = _norm_name(name)
        return people.setdefault(key, {"name": name.strip(), "from": 0, "wait": 0, "over": 0,
                                       "closed": 0, "dec": 0, "last": "", "open": []})

    for l in c.execute("SELECT * FROM loops ORDER BY id"):
        l = dict(l)
        names = {n for n in (l["assigned_by"], l["waiting_on"]) if n and n.strip()}
        for n in names:
            p = person(n)
            p["last"] = max(p["last"], (l["updated_at"] or "")[:10])
            if l["state"] in OPEN:
                if l["assigned_by"] and _norm_name(l["assigned_by"]) == _norm_name(n):
                    p["from"] += 1
                if l["waiting_on"] and _norm_name(l["waiting_on"]) == _norm_name(n):
                    p["wait"] += 1
                if _overdue(l, now):
                    p["over"] += 1
                p["open"].append(f"#{l['id']} {l['title']}")
            elif l["state"] == "closed":
                p["closed"] += 1
    try:
        for r in c.execute("SELECT people FROM entries WHERE kind='decision' AND people IS NOT NULL"):
            if r["people"].strip():
                person(r["people"])["dec"] += 1
    except sqlite3.OperationalError:     # database from before the `people` column
        pass
    return {key: [p["name"], p["from"], p["wait"], p["over"], p["closed"], p["dec"], p["last"],
                  "; ".join(p["open"])]
            for key, p in people.items()}


# ---------------------------------------------------------------- service
class Ledger:
    def __init__(self, path: str | Path):
        self.path = str(Path(path).expanduser())
        with self._c() as c:
            c.execute("CREATE TABLE IF NOT EXISTS sent (key TEXT PRIMARY KEY, at TEXT NOT NULL)")
            c.execute("CREATE TABLE IF NOT EXISTS rem (key TEXT PRIMARY KEY, rid TEXT, "
                      "hash TEXT NOT NULL, state TEXT NOT NULL DEFAULT 'open')")
            c.execute("CREATE TABLE IF NOT EXISTS ideas (idea_id INTEGER PRIMARY KEY, at TEXT NOT NULL)")

    def _c(self) -> sqlite3.Connection:
        return sqlite3.connect(self.path, timeout=30)

    def was_sent(self, key: str) -> bool:
        with self._c() as c:
            return c.execute("SELECT 1 FROM sent WHERE key=?", (key,)).fetchone() is not None

    def mark_sent(self, key: str, at: str) -> None:
        with self._c() as c:
            c.execute("INSERT OR REPLACE INTO sent(key, at) VALUES (?,?)", (key, at))

    def reminders(self) -> dict[str, tuple[str, str, str]]:
        with self._c() as c:
            return {r[0]: (r[1], r[2], r[3]) for r in c.execute("SELECT key, rid, hash, state FROM rem")}

    def put_reminder(self, key: str, rid: str, h: str, state: str = "open") -> None:
        with self._c() as c:
            c.execute("INSERT OR REPLACE INTO rem(key, rid, hash, state) VALUES (?,?,?,?)",
                      (key, rid, h, state))

    def surfaced(self) -> dict[int, str]:
        with self._c() as c:
            return {r[0]: r[1] for r in c.execute("SELECT idea_id, at FROM ideas")}

    def mark_surfaced(self, ids: list[int], at: str) -> None:
        with self._c() as c:
            c.executemany("INSERT OR REPLACE INTO ideas(idea_id, at) VALUES (?,?)", [(i, at) for i in ids])


def _h(*parts: Any) -> str:
    return hashlib.sha256(json.dumps(parts, ensure_ascii=False, default=str).encode()).hexdigest()[:16]


class FollowUp:
    def __init__(self, db: str | Path, reminders: Any, ledger: Ledger | None = None,
                 digests_dir: str | Path | None = None, schedule: dict | None = None,
                 clock: Callable[[], datetime] | None = None):
        self.db = str(Path(db).expanduser())
        self.rem = reminders
        self.ledger = ledger or Ledger(Path(self.db).with_name("followup.db"))
        self.dir = Path(digests_dir).expanduser() if digests_dir else Path(self.db).with_name("digests")
        self.schedule = schedule or DEFAULT_SCHEDULE
        self.clock = clock or (lambda: datetime.now(TZ))

    # -- digests
    def due_digests(self, now: datetime) -> list[str]:
        out = []
        for kind, s in self.schedule.items():
            if now.weekday() not in s.get("days", []):
                continue
            hh, mm = (int(x) for x in s["time"].split(":"))
            at = now.replace(hour=hh, minute=mm, second=0, microsecond=0)
            if at <= now <= at + LATE_LIMIT and not self.ledger.was_sent(f"{kind}:{now.date()}"):
                out.append(kind)
        return out

    def build(self, kind: str, now: datetime) -> tuple[str, str, list[int]]:
        c = _ro(self.db)
        try:
            if kind == "morning":
                return (*morning(c, now), [])
            if kind == "evening":
                return (*evening(c, now), [])
            return weekly(c, now, self.ledger.surfaced())
        finally:
            c.close()

    def send_digest(self, kind: str, now: datetime) -> str:
        title, body, ideas = self.build(kind, now)
        self.dir.mkdir(parents=True, exist_ok=True)
        (self.dir / f"{now:%Y-%m-%d}-{kind}.txt").write_text(f"{title}\n\n{body}\n", encoding="utf-8")
        # the previous digest of the same kind is done: keep the list short
        for key, (rid, _h0, state) in self.ledger.reminders().items():
            if key.startswith(f"digest:{kind}:") and state == "open" and rid:
                try:
                    self.rem.complete(rid)
                except Exception as exc:
                    log.warning("complete old digest %s: %s", key, exc)
                self.ledger.put_reminder(key, rid, _h0, "done")
        rid = self.rem.create(title, body, now)
        self.ledger.put_reminder(f"digest:{kind}:{now.date()}", rid, _h(title, body))
        self.ledger.mark_sent(f"{kind}:{now.date()}", now.isoformat(timespec="minutes"))
        if ideas:
            self.ledger.mark_surfaced(ideas, now.isoformat(timespec="minutes"))
        log.info("digest %s sent: %s", kind, title)
        return title

    # -- one reminder per open loop with a reminder time
    def sync_loop_reminders(self, now: datetime) -> dict[str, int]:
        from .core import Store
        from .ticks import claim_done
        out = {"created": 0, "updated": 0, "completed": 0, "closed_loops": 0}
        known = self.ledger.reminders()
        loop_keys = {k: v for k, v in known.items() if k.startswith("loop:") and v[2] == "open"}
        # 1) done on the iPhone -> the loop is done (his own act = confirmation)
        if loop_keys:
            status = self.rem.completed([v[0] for v in loop_keys.values() if v[0]])
            store = Store(self.db)
            try:
                for key, (rid, h, _s) in loop_keys.items():
                    st = status.get(rid)
                    if st is None and rid in status:          # deleted by the user: leave it
                        self.ledger.put_reminder(key, rid, h, "gone")
                    elif st:
                        loop_id = int(key.split(":")[1])
                        try:
                            if claim_done(store, loop_id, "reminders", now):
                                out["closed_loops"] += 1
                        except Exception as exc:
                            log.warning("reminder done -> loop %s: %s", loop_id, exc)
                        self.ledger.put_reminder(key, rid, h, "done")
            finally:
                store.close()
            known = self.ledger.reminders()
        # 2) create / update / complete
        c = _ro(self.db)
        try:
            loops = [dict(r) for r in c.execute("SELECT * FROM loops")]
        finally:
            c.close()
        for l in loops:
            key = f"loop:{l['id']}"
            have = known.get(key)
            if l["state"] not in OPEN:
                if have and have[2] == "open" and have[0]:
                    try:
                        self.rem.complete(have[0])
                        out["completed"] += 1
                    except Exception as exc:
                        log.warning("complete reminder %s: %s", key, exc)
                        continue
                    self.ledger.put_reminder(key, have[0], have[1], "done")
                continue
            when = _dt(l.get("remind_at"))
            if when is None:
                continue
            if have is None and when <= now:
                # its time has passed: a new reminder would fire at once and could be dismissed
                # by a tap meant for the notification; the digests list it instead
                continue
            title = l["title"]
            notes = "; ".join(x for x in (f"Строк: {_due_text(l)}" if l.get("due_at") else "",
                                          _who(l), f"Atlas, справа #{l['id']}. Познач виконаним тут "
                                          "або галочкою в таблиці.") if x)
            h = _h(title, notes, when.isoformat())
            if have is None:
                rid = self.rem.create(title, notes, when)
                self.ledger.put_reminder(key, rid, h)
                out["created"] += 1
            elif have[2] == "open" and have[1] != h:
                if self.rem.update(have[0], title, notes, when):
                    self.ledger.put_reminder(key, have[0], h)
                    out["updated"] += 1
                else:
                    self.ledger.put_reminder(key, have[0], h, "gone")
        if any(out.values()):
            log.info("reminders: %s", out)
        return out

    def tick(self) -> None:
        now = self.clock()
        try:
            self.sync_loop_reminders(now)
        except Exception as exc:
            log.warning("loop reminders failed, will retry: %s", exc)
        for kind in self.due_digests(now):
            try:
                self.send_digest(kind, now)
            except Exception as exc:
                log.warning("digest %s failed, will retry: %s", kind, exc)

    def run_forever(self, interval: float = 60.0) -> None:
        log.info("follow-up service: digests %s", self.schedule)
        while True:
            self.tick()
            time.sleep(interval)


def load_config(path: str | Path = "~/Atlas/followup.json") -> dict[str, Any]:
    p = Path(path).expanduser()
    return json.loads(p.read_text(encoding="utf-8")) if p.exists() else {}


def main(argv: list[str] | None = None) -> int:
    p = argparse.ArgumentParser(prog="atlas-followup")
    p.add_argument("--db", default=os.environ.get("ATLAS_DB", "~/Atlas/atlas.db"))
    p.add_argument("--config", default="~/Atlas/followup.json")
    p.add_argument("--print", choices=["morning", "evening", "weekly"],
                   help="print one digest now and send nothing")
    p.add_argument("--send", choices=["morning", "evening", "weekly"],
                   help="send one digest now (test)")
    p.add_argument("--once", action="store_true", help="one pass (reminders + due digests)")
    args = p.parse_args(argv)
    logging.basicConfig(level=logging.INFO, format="%(asctime)s %(levelname)s %(name)s %(message)s")
    cfg = load_config(args.config)
    db = str(Path(args.db).expanduser())
    if args.print:
        c = _ro(db)
        try:
            now = datetime.now(TZ)
            res = {"morning": lambda: morning(c, now), "evening": lambda: evening(c, now),
                   "weekly": lambda: weekly(c, now)[:2]}[args.print]()
        finally:
            c.close()
        print(res[0] + "\n\n" + res[1])
        return 0
    from .reminders import AppleReminders
    schedule = {**DEFAULT_SCHEDULE, **cfg.get("schedule", {})}
    f = FollowUp(db, AppleReminders(cfg.get("list", "Atlas")), schedule=schedule)
    if args.send:
        print(f.send_digest(args.send, datetime.now(TZ)))
        return 0
    if args.once:
        f.tick()
        return 0
    f.run_forever(float(cfg.get("interval_seconds", 60)))
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
