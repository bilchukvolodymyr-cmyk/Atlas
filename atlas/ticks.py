"""The user marks a loop done himself: a tick in the Google Sheet or a completed reminder on
the iPhone. Both go through `mark_done`, which keeps the project rules:

  * the tick is stored as a message (inbox) = the evidence, with where and when it came from;
  * the loop goes through the normal states (done_claimed -> verifying -> closed), each step in
    the append-only journal, all in one transaction;
  * a repeated delivery of the same tick is a no-op (inbox external_id = loop id + version).

The tick itself is his own confirmation, so no extra "Так" is asked.

Sheet side ("Цикли (нові зверху)"):
    A = checkbox "✓ Виконано"      (static, written by Atlas, ticked by the user)
    B = the loop id the checkbox was written for (static, hidden)
    C.. = the formula view (C = day, D = loop id)
A tick counts only when B == D in the same row, so a checkbox that is out of line with the
rows (e.g. a new loop pushed rows down and the column was not rewritten yet) is never taken
for another loop.
"""
from __future__ import annotations

import json
import logging
import sqlite3
from datetime import datetime
from pathlib import Path
from typing import Any, Callable

from .core import Store

log = logging.getLogger("atlas.ticks")

VIEW = "Цикли (нові зверху)"
LOOPS_SHEET = "Цикли"        # raw tab; its keys in mirror.db `sent` = loops present in the view
HEADER = ["✓ Виконано", "ID (службове)"]
DONE_WORDS = {"true", "1", "так", "x", "х", "v", "✓", "✔", "✅", "☑", "виконано", "зроблено",
              "готово", "зробив", "done", "fatto", "ok", "ок", "si", "sì"}
SOURCE_TEXT = {"sheet": "галочка в Google-таблиці", "reminders": "виконано в «Нагадуваннях» iPhone"}

# state -> transitions that lead to verifying (closed only through verify_loop)
_PATH = {
    "needs_info": ["active", "done_claimed", "verifying"],
    "dropped": ["active", "done_claimed", "verifying"],
    "active": ["done_claimed", "verifying"],
    "waiting": ["done_claimed", "verifying"],
    "done_claimed": ["verifying"],
    "verifying": [],
}


def is_ticked(value: Any) -> bool:
    if value is True:
        return True
    return str(value or "").strip().casefold().rstrip(".!") in DONE_WORDS


def is_unticked(value: Any) -> bool:
    return value is False or str(value or "").strip().upper() == "FALSE"


def _local(now: datetime | None) -> str:
    from .dates import TZ
    return (now or datetime.now(TZ)).astimezone(TZ).strftime("%d.%m.%Y %H:%M")


def mark_done(store: Store, loop_id: int, source: str, now: datetime | None = None) -> dict | None:
    """Close the loop because the user ticked it. None when it is already closed / unknown."""
    loop = store.loop(loop_id)
    if loop is None or loop["state"] == "closed":
        return None
    how = SOURCE_TEXT.get(source, source)
    text = f"Позначено виконаним ({how}, {_local(now)}): справа #{loop_id} «{loop['title']}»"
    inbox_id, _ = store.ingest(source, f"done:{loop_id}:v{loop['version']}", text)
    actions: list[dict[str, Any]] = []
    for to in _PATH[loop["state"]]:
        a = {"type": "transition_loop", "id": loop_id, "to": to}
        if to == "done_claimed":
            a["evidence"] = text
        actions.append(a)
    actions.append({"type": "verify_loop", "id": loop_id, "evidence": text})
    for q in store.open_questions():
        if (q["object_type"], q["object_id"]) == ("loop", loop_id) and \
                q["missing_field"] == "confirm_close":
            actions.append({"type": "answer_question", "id": q["id"]})
    return store.apply(inbox_id, actions, actor="user")


def claim_done(store: Store, loop_id: int, source: str, now: datetime | None = None) -> dict | None:
    """A completed iPhone reminder may be a dismissed notification, so it only CLAIMS the loop
    done (done_claimed -> verifying) and asks; a tick in the sheet or "так" then closes it."""
    loop = store.loop(loop_id)
    if loop is None or loop["state"] in ("closed", "done_claimed", "verifying"):
        return None
    how = SOURCE_TEXT.get(source, source)
    text = f"Позначено виконаним ({how}, {_local(now)}): справа #{loop_id} «{loop['title']}»"
    inbox_id, _ = store.ingest(source, f"claim:{loop_id}:v{loop['version']}", text)
    actions: list[dict[str, Any]] = []
    for to in _PATH[loop["state"]]:
        a = {"type": "transition_loop", "id": loop_id, "to": to}
        if to == "done_claimed":
            a["evidence"] = text
        actions.append(a)
    actions.append({"type": "ask_question", "object_type": "loop", "object_id": loop_id,
                    "missing_field": "confirm_close",
                    "text": f"Нагадування «{loop['title']}» позначено виконаним на iPhone. Підтверджуєш? "
                            "«Так» або галочка в таблиці — закрию справу."})
    return store.apply(inbox_id, actions, actor="user")


def reopen(store: Store, loop_id: int, source: str, now: datetime | None = None) -> dict | None:
    """The user took the tick off a closed loop: it is open again (journal keeps everything)."""
    loop = store.loop(loop_id)
    if loop is None or loop["state"] != "closed":
        return None
    how = {"sheet": "галочку знято в Google-таблиці"}.get(source, source)
    text = f"Знову відкрито ({how}, {_local(now)}): справа #{loop_id} «{loop['title']}»"
    inbox_id, _ = store.ingest(source, f"reopen:{loop_id}:v{loop['version']}", text)
    return store.apply(inbox_id, [{"type": "transition_loop", "id": loop_id, "to": "active",
                                   "reason": text}], actor="user")


class SheetTicks:
    """Reads the checkbox column of the loops view and writes it back in line with the rows."""

    def __init__(self, db: str | Path, reader: Any, writer: Callable[[str, dict], dict],
                 spreadsheet_id: str, mirror_state: str | Path | None = None,
                 clock: Callable[[], datetime] | None = None):
        self.db = str(Path(db).expanduser())
        self.reader, self.writer, self.spreadsheet_id = reader, writer, spreadsheet_id
        self.state = Path(mirror_state).expanduser() if mirror_state else \
            Path(self.db).with_name("mirror.db")
        self.clock = clock
        s = sqlite3.connect(self.state, timeout=30)
        s.execute("CREATE TABLE IF NOT EXISTS ticks (rownum INTEGER PRIMARY KEY, "
                  "loop_id INTEGER NOT NULL, value INTEGER NOT NULL)")
        s.commit()
        s.close()

    # ---------------------------------------------------------------- what the view shows
    def _view_ids(self) -> list[int]:
        """Loop ids in the order the view shows them: rows already in the raw tab, newest first."""
        s = sqlite3.connect(self.state, timeout=30)
        try:
            keys = [r[0] for r in s.execute("SELECT key FROM sent WHERE sheet=? AND key!='__header__'",
                                            (LOOPS_SHEET,))]
        except sqlite3.OperationalError:
            keys = []
        finally:
            s.close()
        return sorted((int(k) for k in keys if str(k).isdigit()), reverse=True)

    def _written(self) -> dict[int, tuple[int, int]]:
        s = sqlite3.connect(self.state, timeout=30)
        try:
            return {r[0]: (r[1], r[2]) for r in s.execute("SELECT rownum, loop_id, value FROM ticks")}
        finally:
            s.close()

    # ---------------------------------------------------------------- read the user's ticks
    def read_and_apply(self) -> dict[str, int]:
        n = len(self._view_ids())
        out = {"closed": 0, "reopened": 0, "skipped": 0}
        if not n:
            return out
        rng = f"'{VIEW}'!A2:D{n + 1}"
        values = self.reader.values(self.spreadsheet_id, [rng])[rng]
        written = self._written()
        now = self.clock() if self.clock else None
        store = Store(self.db)
        try:
            for i, row in enumerate(values, start=2):
                row = list(row) + ["", "", "", ""]
                tick, wid, fid = row[0], str(row[1]).strip(), str(row[3]).strip()
                if not wid or wid != fid or not wid.isdigit():
                    if is_ticked(tick):
                        out["skipped"] += 1        # out of line: rewritten below, never guessed
                    continue
                loop_id = int(wid)
                loop = store.loop(loop_id)
                if loop is None:
                    continue
                if is_ticked(tick) and loop["state"] != "closed":
                    try:
                        if mark_done(store, loop_id, "sheet", now):
                            out["closed"] += 1
                    except Exception as exc:   # one bad row must not stop the others
                        log.warning("tick loop %s: %s", loop_id, exc)
                elif is_unticked(tick) and loop["state"] == "closed" and \
                        written.get(i) == (loop_id, 1):
                    try:
                        if reopen(store, loop_id, "sheet", now):
                            out["reopened"] += 1
                    except Exception as exc:
                        log.warning("untick loop %s: %s", loop_id, exc)
                elif str(tick).strip() and not is_ticked(tick) and not is_unticked(tick):
                    self._forget(i)                # text that is not a "done" word: put the box back
        finally:
            store.close()
        if any(out.values()):
            log.info("sheet ticks: %s", out)
        return out

    def _forget(self, rownum: int) -> None:
        s = sqlite3.connect(self.state, timeout=30)
        with s:
            s.execute("DELETE FROM ticks WHERE rownum=?", (rownum,))
        s.close()

    # ---------------------------------------------------------------- write the column back
    def write_column(self) -> int:
        """Checkbox + id for every row of the view; only rows that changed are sent."""
        ids = self._view_ids()
        if not ids:
            return 0
        c = sqlite3.connect(f"file:{self.db}?mode=ro", uri=True, timeout=30)
        try:
            closed = {r[0] for r in c.execute("SELECT id FROM loops WHERE state='closed'")}
        finally:
            c.close()
        written = self._written()
        rows, at = [], []
        for pos, loop_id in enumerate(ids, start=2):
            want = (loop_id, 1 if loop_id in closed else 0)
            if written.get(pos) != want:
                rows.append([bool(want[1]), loop_id])
                at.append(pos)
        if not rows:
            return 0
        self.writer("", {"sheets": {VIEW: {"header": HEADER, "rows": rows, "at": at}}})
        s = sqlite3.connect(self.state, timeout=30)
        with s:
            s.executemany("INSERT OR REPLACE INTO ticks(rownum, loop_id, value) VALUES (?,?,?)",
                          [(n, r[1], int(r[0])) for n, r in zip(at, rows)])
        s.close()
        log.info("sheet ticks column: %s rows written", len(rows))
        return len(rows)


def report(d: dict[str, int]) -> str:
    return json.dumps(d, ensure_ascii=False)
