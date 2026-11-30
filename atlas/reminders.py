"""Apple Reminders on the Mac (list "Atlas"), synced by iCloud to the iPhone: real iPhone
notifications without Telegram, without an app and without payment.

Only osascript is used (built into macOS). Every call is one small script; arguments are
passed as argv (never pasted into the script text), so a title with quotes cannot break it.
macOS asks once to allow Atlas to control Reminders.
"""
from __future__ import annotations

import subprocess
from datetime import datetime
from typing import Any

LIST = "Atlas"


class RemindersError(Exception):
    pass


_ENSURE = '''
on ensureList(n)
  tell application "Reminders"
    if not (exists list n) then make new list with properties {name:n}
    return list n
  end tell
end ensureList
'''

_DATE = '''
on mkDate(y, mo, d, hh, mi)
  set t to current date
  set day of t to 1
  set year of t to (y as integer)
  set month of t to (mo as integer)
  set day of t to (d as integer)
  set time of t to ((hh as integer) * 3600 + (mi as integer) * 60)
  return t
end mkDate
'''

CREATE = _ENSURE + _DATE + '''
on run argv
  set {lst, ttl, nts, y, mo, d, hh, mi} to argv
  set L to my ensureList(lst)
  tell application "Reminders"
    if y is "" then
      set r to make new reminder at end of reminders of L with properties {name:ttl, body:nts}
    else
      set dt to my mkDate(y, mo, d, hh, mi)
      set r to make new reminder at end of reminders of L with properties {name:ttl, body:nts, remind me date:dt}
    end if
    return id of r
  end tell
end run
'''

UPDATE = _DATE + '''
on run argv
  set {rid, ttl, nts, y, mo, d, hh, mi} to argv
  tell application "Reminders"
    try
      set r to reminder id rid
    on error
      return "missing"
    end try
    set name of r to ttl
    set body of r to nts
    if y is not "" then set remind me date of r to my mkDate(y, mo, d, hh, mi)
    return "ok"
  end tell
end run
'''

COMPLETE = '''
on run argv
  tell application "Reminders"
    try
      set completed of (reminder id (item 1 of argv)) to true
    on error
      return "missing"
    end try
    return "ok"
  end tell
end run
'''

STATUS = '''
on run argv
  set out to ""
  tell application "Reminders"
    repeat with rid in argv
      try
        set c to completed of (reminder id (rid as text))
        if c then
          set out to out & rid & "=1" & linefeed
        else
          set out to out & rid & "=0" & linefeed
        end if
      on error
        set out to out & rid & "=missing" & linefeed
      end try
    end repeat
  end tell
  return out
end run
'''


def _parts(when: datetime | None) -> list[str]:
    if when is None:
        return ["", "", "", "", ""]
    return [str(when.year), str(when.month), str(when.day), str(when.hour), str(when.minute)]


class AppleReminders:
    def __init__(self, list_name: str = LIST, runner: Any = None, timeout: float = 60.0):
        self.list_name, self.timeout = list_name, timeout
        self.runner = runner or subprocess.run

    def _osa(self, script: str, args: list[str]) -> str:
        try:
            proc = self.runner(["osascript", "-", *args], input=script, capture_output=True,
                               text=True, encoding="utf-8", timeout=self.timeout)
        except Exception as exc:
            raise RemindersError(f"osascript: {type(exc).__name__}: {exc}") from exc
        if proc.returncode != 0:
            raise RemindersError(f"osascript exit {proc.returncode}: {(proc.stderr or '')[:300]}")
        return (proc.stdout or "").strip()

    def create(self, title: str, notes: str = "", when: datetime | None = None) -> str:
        rid = self._osa(CREATE, [self.list_name, title, notes, *_parts(when)])
        if not rid:
            raise RemindersError("Reminders returned no id")
        return rid

    def update(self, rid: str, title: str, notes: str = "", when: datetime | None = None) -> bool:
        return self._osa(UPDATE, [rid, title, notes, *_parts(when)]) == "ok"

    def complete(self, rid: str) -> bool:
        return self._osa(COMPLETE, [rid]) == "ok"

    def completed(self, rids: list[str]) -> dict[str, bool | None]:
        """rid -> True (done on the iPhone), False (still open), None (deleted by the user)."""
        if not rids:
            return {}
        out: dict[str, bool | None] = {}
        for line in self._osa(STATUS, rids).splitlines():
            rid, _, v = line.strip().rpartition("=")
            if rid:
                out[rid] = None if v == "missing" else v == "1"
        return out
