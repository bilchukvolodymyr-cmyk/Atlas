"""Digests, loop reminders (Apple Reminders faked), ticks from the sheet, people summary."""
from __future__ import annotations

import sqlite3
from datetime import datetime, timedelta

from atlas.core import Store
from atlas.dates import TZ
from atlas.followup import FollowUp, Ledger, evening, morning, people_rows, weekly, _ro
from atlas.ticks import SheetTicks, is_ticked, mark_done, reopen

NOW = datetime(2026, 12, 1, 7, 5, tzinfo=TZ)   # Tuesday


def utc(dt: datetime) -> str:
    return dt.astimezone(TZ).isoformat(timespec="seconds")


def make(tmp_path, clock=None):
    store = Store(tmp_path / "atlas.db", clock=clock or (lambda: utc(NOW - timedelta(days=5))))
    return store


def add(store, ext, actions):
    iid, _ = store.ingest("icloud", ext, ext)
    return store.apply(iid, actions)


def seed(store):
    add(store, "m1", [
        {"type": "create_loop", "kind": "task", "title": "Прострочена", "due_at": "2026-11-29",
         "assigned_by": "Roberto Poli"},
        {"type": "create_loop", "kind": "task", "title": "Сьогоднішня", "due_at": "2026-12-01T15:00",
         "remind_at": "2026-12-01T13:00+01:00"},
        {"type": "create_loop", "kind": "waiting_for", "title": "Відповідь від Луїджі",
         "waiting_on": "Luigi Apicella", "state": "waiting"},
        {"type": "create_loop", "kind": "task", "title": "Без строку"},
        {"type": "create_entry", "kind": "decision", "text": "Шини пакуємо окремо",
         "people": "Roberto Poli"},
        {"type": "create_idea", "title": "Сканер на навантажувач"},
    ])


class FakeRem:
    def __init__(self):
        self.items, self.n = {}, 0

    def create(self, title, notes="", when=None):
        self.n += 1
        rid = f"r{self.n}"
        self.items[rid] = {"title": title, "notes": notes, "when": when, "done": False}
        return rid

    def update(self, rid, title, notes="", when=None):
        if rid not in self.items:
            return False
        self.items[rid].update(title=title, notes=notes, when=when)
        return True

    def complete(self, rid):
        self.items[rid]["done"] = True
        return True

    def completed(self, rids):
        return {r: (self.items[r]["done"] if r in self.items else None) for r in rids}


def test_morning_digest_lists_overdue_today_and_waiting(tmp_path):
    s = make(tmp_path)
    seed(s)
    c = _ro(tmp_path / "atlas.db")
    title, body = morning(c, NOW)
    assert "1 простроч." in title and "1 на сьогодні" in title and "1 чекаю" in title
    assert "Прострочена" in body and "доручив Roberto Poli" in body
    assert "Сьогоднішня" in body and "без відповіді 5 дн." in body
    assert "Усього відкритих справ: 4" in body


def test_evening_and_weekly(tmp_path):
    s = make(tmp_path, clock=lambda: utc(NOW - timedelta(days=40)))
    seed(s)
    s.clock = lambda: utc(NOW - timedelta(hours=1))
    mark_done(s, 2, "sheet", NOW)
    c = _ro(tmp_path / "atlas.db")
    t, body = evening(c, NOW.replace(hour=19))
    assert "закрито 1" in t and "Сьогоднішня" in body
    t, body, ideas = weekly(c, NOW)
    assert ideas == [1] and "Сканер на навантажувач" in body
    assert "Без строку" in body          # stale 40 days, no due date
    # the same idea is not brought back next week
    t, body, ideas = weekly(c, NOW + timedelta(days=7), {1: (NOW).isoformat()})
    assert ideas == []


def test_tick_closes_with_evidence_and_is_idempotent(tmp_path):
    s = make(tmp_path)
    seed(s)
    r = mark_done(s, 1, "sheet", NOW)
    assert r["status"] == "applied"
    loop = s.loop(1)
    assert loop["state"] == "closed"
    types = [e["type"] for e in s.history("loop", 1)]
    assert "evidence_added" in types and "verified" in types
    assert mark_done(s, 1, "sheet", NOW) is None          # already closed
    assert reopen(s, 1, "sheet", NOW)["status"] == "applied"
    assert s.loop(1)["state"] == "active"


def test_tick_from_needs_info_and_waiting_confirmation(tmp_path):
    s = make(tmp_path)
    add(s, "a", [{"type": "create_loop", "kind": "task", "title": "X", "state": "needs_info"}])
    mark_done(s, 1, "sheet", NOW)
    assert s.loop(1)["state"] == "closed"
    add(s, "b", [{"type": "create_loop", "kind": "task", "title": "Y"},
                 {"type": "transition_loop", "id": 2, "to": "done_claimed", "evidence": "зробив"},
                 {"type": "transition_loop", "id": 2, "to": "verifying"},
                 {"type": "ask_question", "object_type": "loop", "object_id": 2, "text": "Так?",
                  "missing_field": "confirm_close"}])
    mark_done(s, 2, "sheet", NOW)
    assert s.loop(2)["state"] == "closed"
    assert s.open_questions() == []


def test_done_words():
    for v in ("TRUE", True, "виконано", "Зроблено.", "fatto", "✅", "x"):
        assert is_ticked(v)
    for v in ("FALSE", False, "", "може", None):
        assert not is_ticked(v)


class FakeReader:
    def __init__(self, rows):
        self.rows = rows

    def values(self, sid, ranges):
        return {ranges[0]: self.rows}


def test_sheet_ticks_only_when_ids_line_up(tmp_path):
    s = make(tmp_path)
    seed(s)
    state = tmp_path / "mirror.db"
    m = sqlite3.connect(state)
    m.execute("CREATE TABLE sent (sheet TEXT, key TEXT, hash TEXT, PRIMARY KEY(sheet,key))")
    m.executemany("INSERT INTO sent VALUES ('Цикли', ?, 'h')", [("1",), ("2",), ("3",), ("4",)])
    m.commit()
    m.close()
    writes = []
    rows = [["TRUE", "4", "01.12.2026", "4"],        # ticked, aligned -> closes loop 4
            ["TRUE", "2", "01.12.2026", "3"],        # ticked but out of line -> ignored
            ["зроблено", "2", "x", "2"],              # word -> closes loop 2
            ["FALSE", "1", "x", "1"]]
    t = SheetTicks(tmp_path / "atlas.db", FakeReader(rows), lambda u, p: writes.append(p) or {"ok": True},
                   "SID", mirror_state=state)
    out = t.read_and_apply()
    assert out == {"closed": 2, "reopened": 0, "skipped": 1}
    s2 = Store(tmp_path / "atlas.db")
    assert s2.loop(4)["state"] == "closed" and s2.loop(3)["state"] == "waiting"
    assert t.write_column() == 4
    part = writes[0]["sheets"]["Цикли (нові зверху)"]
    assert part["rows"] == [[True, 4], [False, 3], [True, 2], [False, 1]] and part["at"] == [2, 3, 4, 5]
    assert t.write_column() == 0                     # nothing changed -> no Claude call


def test_reminders_created_updated_and_completion_closes_loop(tmp_path):
    s = make(tmp_path)
    seed(s)
    rem = FakeRem()
    f = FollowUp(tmp_path / "atlas.db", rem, Ledger(tmp_path / "f.db"), digests_dir=tmp_path / "d",
                 clock=lambda: NOW)
    out = f.sync_loop_reminders(NOW)
    assert out["created"] == 1
    rid = next(iter(rem.items))
    assert rem.items[rid]["title"] == "Сьогоднішня"
    assert f.sync_loop_reminders(NOW)["created"] == 0          # idempotent
    rem.items[rid]["done"] = True                              # ticked on the iPhone
    out = f.sync_loop_reminders(NOW)
    assert out["closed_loops"] == 1
    s2 = Store(tmp_path / "atlas.db")
    assert s2.loop(2)["state"] == "verifying"            # asks first, never closes by itself
    assert any(q["missing_field"] == "confirm_close" for q in s2.open_questions())
    mark_done(s2, 2, "sheet", NOW)                        # tick in the sheet confirms
    assert s2.loop(2)["state"] == "closed" and s2.open_questions() == []


def test_no_reminder_for_a_time_already_past(tmp_path):
    s = make(tmp_path)
    seed(s)
    rem = FakeRem()
    f = FollowUp(tmp_path / "atlas.db", rem, Ledger(tmp_path / "f.db"), digests_dir=tmp_path / "d")
    assert f.sync_loop_reminders(NOW.replace(hour=14))["created"] == 0   # 13:00 already past
    assert rem.items == {}


def test_digest_once_per_day_and_old_one_completed(tmp_path):
    s = make(tmp_path)
    seed(s)
    rem = FakeRem()
    f = FollowUp(tmp_path / "atlas.db", rem, Ledger(tmp_path / "f.db"), digests_dir=tmp_path / "d")
    assert f.due_digests(NOW) == ["morning"]
    f.send_digest("morning", NOW)
    assert f.due_digests(NOW) == []
    nxt = NOW + timedelta(days=1)
    assert f.due_digests(nxt) == ["morning"]
    f.send_digest("morning", nxt)
    assert rem.items["r1"]["done"] is True and rem.items["r2"]["done"] is False
    assert (tmp_path / "d" / "2026-12-01-morning.txt").exists()
    # late by more than 3 hours (Mac was asleep): skipped
    assert f.due_digests(NOW.replace(hour=11)) == []
    assert f.due_digests(NOW.replace(hour=19, minute=30)) == ["evening"]


def test_people_rows(tmp_path):
    s = make(tmp_path)
    seed(s)
    rows = people_rows(_ro(tmp_path / "atlas.db"), NOW)
    rp = rows["roberto poli"]
    assert rp[0] == "Roberto Poli" and rp[1] == 1 and rp[3] == 1 and rp[5] == 1
    assert rows["luigi apicella"][2] == 1


def test_auto_mirror_reads_ticks_before_rows_and_writes_column_after(tmp_path):
    from atlas.mirror import AutoMirror
    order = []

    class T:
        def read_and_apply(self):
            order.append("read")

        def write_column(self):
            order.append("column")

    class M:
        def sync(self):
            order.append("rows")
            return {"sent": 0}

    noon = datetime(2026, 12, 1, 12, 0, tzinfo=TZ).timestamp()
    a = AutoMirror(tmp_path / "a.db", path=tmp_path / "none.json", clock=lambda: noon, ticks=T())
    a.mirror = M()
    a.sync()
    a.sync()                         # second pass inside 10 min: no second read
    assert order == ["read", "rows", "column", "rows", "column"]
    night = datetime(2026, 12, 1, 23, 30, tzinfo=TZ).timestamp()
    b = AutoMirror(tmp_path / "a.db", path=tmp_path / "none.json", clock=lambda: night, ticks=T())
    b.mirror = M()
    order.clear()
    b.sync()
    assert order == ["rows", "column"]
