"""BGRE report: "REPORT CONTROLLO STATI AVANZAMENTO 7L VALORIZZATI" (xlsx from Fintyre).

The file lists, per giro / polo / business, how many pieces are still to be planned, planned (W1)
and prepared (W3). Atlas turns one file into one snapshot: totals per polo and per cut-off, and
the change against the previous snapshot. Pure functions, no I/O besides reading the xlsx.

Polo codes (from the user's own LEA monitor): 6A = Polo 1, 6B = Polo 2, 6C = Polo 3.
"""
from __future__ import annotations

from dataclasses import dataclass, field
from datetime import datetime
from typing import Any, Iterable

POLO_NAMES = {"6A": "Polo 1", "6B": "Polo 2", "6C": "Polo 3"}
KINDS = ("da_pianificare", "pianificate", "preparate")
_HEADERS = {
    "data": "Data Elaborazione",
    "ora": "Ora Elaborazione",
    "polo": "Polo",
    "giro": "Codice Giro",
    "descr": "Descrizione Giro",
    "cutoff": "Cut OFF",
    "business": "Business",
    "da_pianificare": "Qta DA PIANIFICARE",
    "pianificate": "Qta W1 PIANIFICATE",
    "preparate": "Qta W3 PREPARATE",
    "partenza": "Partenza",
}


class BgreError(ValueError):
    pass


@dataclass
class Snapshot:
    taken_at: datetime
    rows: int
    by_polo: dict[str, dict[str, int]] = field(default_factory=dict)
    by_cutoff: dict[str, dict[str, int]] = field(default_factory=dict)

    @property
    def total(self) -> dict[str, int]:
        return {k: sum(p[k] for p in self.by_polo.values()) for k in KINDS}

    def open_qty(self, polo: str | None = None) -> int:
        """Pieces not prepared yet = to plan + planned (W1)."""
        src = self.total if polo is None else self.by_polo.get(polo, dict.fromkeys(KINDS, 0))
        return src["da_pianificare"] + src["pianificate"]


def _norm(s: Any) -> str:
    return " ".join(str(s or "").split()).upper()


def _num(v: Any) -> float:
    if v in (None, ""):
        return 0.0
    if isinstance(v, (int, float)):
        return float(v)
    return float(str(v).replace(".", "").replace(",", "."))


def _when(data: Any, ora: Any) -> datetime:
    d = str(int(data)) if isinstance(data, float) else str(data).strip()
    t = str(ora or "00:00").strip()
    try:
        return datetime.strptime(f"{d[:8]} {t[:5]}", "%Y%m%d %H:%M")
    except ValueError as exc:
        raise BgreError(f"bad date/time {data!r} {ora!r}") from exc


def parse_rows(rows: Iterable[tuple]) -> Snapshot:
    """rows = the sheet's rows as tuples (title row, header row, data...)."""
    it = iter(rows)
    idx: dict[str, int] | None = None
    for row in it:
        names = [_norm(c) for c in row]
        if _norm(_HEADERS["polo"]) in names and _norm(_HEADERS["preparate"]) in names:
            missing = [h for h in _HEADERS.values() if _norm(h) not in names]
            if missing:
                raise BgreError(f"missing columns: {missing}")
            idx = {k: names.index(_norm(h)) for k, h in _HEADERS.items()}
            break
    if idx is None:
        raise BgreError("header row not found")

    snap: Snapshot | None = None
    count = 0
    by_polo: dict[str, dict[str, int]] = {}
    by_cut: dict[str, dict[str, int]] = {}
    acc_p: dict[str, dict[str, float]] = {}
    acc_c: dict[str, dict[str, float]] = {}
    for row in it:
        if not row or row[idx["polo"]] in (None, ""):
            continue
        when = _when(row[idx["data"]], row[idx["ora"]])
        if snap is None:
            snap = Snapshot(taken_at=when, rows=0)
        polo = str(row[idx["polo"]]).strip().upper()
        cut = str(row[idx["cutoff"]] or "").strip() or "—"
        for key, acc in ((polo, acc_p), (cut, acc_c)):
            a = acc.setdefault(key, dict.fromkeys(KINDS, 0.0))
            for k in KINDS:
                a[k] += _num(row[idx[k]])
        count += 1
    if snap is None:
        raise BgreError("no data rows")
    snap.rows = count
    for src, dst in ((acc_p, by_polo), (acc_c, by_cut)):
        for key, a in src.items():
            dst[key] = {k: int(round(v)) for k, v in a.items()}
    snap.by_polo = dict(sorted(by_polo.items()))
    snap.by_cutoff = dict(sorted(by_cut.items()))
    return snap


def parse_xlsx(path: str) -> Snapshot:
    import openpyxl  # local import: only needed when a file is actually read

    wb = openpyxl.load_workbook(path, data_only=True)  # read_only trusts a wrong <dimension> in these files
    try:
        return parse_rows(wb.worksheets[0].iter_rows(values_only=True))
    finally:
        wb.close()


@dataclass
class Change:
    open_delta: int                # change of not-yet-prepared pieces, all poli
    prepared_delta: int            # change of prepared pieces, all poli
    per_polo_open: dict[str, int]
    minutes: float


def compare(prev: Snapshot | None, cur: Snapshot) -> Change | None:
    if prev is None:
        return None
    polos = sorted(set(prev.by_polo) | set(cur.by_polo))
    return Change(
        open_delta=cur.open_qty() - prev.open_qty(),
        prepared_delta=cur.total["preparate"] - prev.total["preparate"],
        per_polo_open={p: cur.open_qty(p) - prev.open_qty(p) for p in polos},
        minutes=(cur.taken_at - prev.taken_at).total_seconds() / 60,
    )


def worth_notifying(change: Change | None, *, threshold_pct: float = 20.0,
                    threshold_abs: int = 500, prev_open: int = 0) -> bool:
    """Rare by design: only when the open quantity jumps by >= threshold_abs pieces AND
    >= threshold_pct percent of what was open before. Quiet hours / rate limits are the
    caller's job (they depend on the clock, not on the data)."""
    if change is None:
        return False
    delta = abs(change.open_delta)
    if delta < threshold_abs:
        return False
    base = max(prev_open, 1)
    return delta * 100.0 / base >= threshold_pct


def summary_line(s: Snapshot) -> str:
    parts = []
    for polo, v in s.by_polo.items():
        name = POLO_NAMES.get(polo, polo)
        parts.append(f"{name}: не сплан. {v['da_pianificare']}, W1 {v['pianificate']}, "
                     f"готово {v['preparate']}")
    return f"{s.taken_at:%d.%m %H:%M} · " + " | ".join(parts)
