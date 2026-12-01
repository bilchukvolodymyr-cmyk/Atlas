"""Snapshots from the user's own LEA monitor mails ("WMS LEA - dd/mm/yyyy, hh:mm").

The monitor (on the user's second computer) reads LEA every ~30 minutes and mails a text report
from depositoseriate@gruppoconnect.it. Atlas keeps only the numbers it needs for the
"Препарація" tabs. Everything is read from the text exactly; a value that is not found stays
None (never guessed). Polo codes: 6A = Polo 1, 6B = Polo 2, 6C = Polo 3.

Honesty note, from the monitor itself: LEA does not expose DONE / physical delivery, so
"uscito dal residuo" is NOT "completed". The sheet labels it "вийшло зі списку".
"""
from __future__ import annotations

import re
from dataclasses import asdict, dataclass, field
from datetime import datetime

POLI = ("6A", "6B", "6C")
TIPI = ("AP", "TP", "CD", "SD", "Altro")
SUBJECT = re.compile(r"^WMS LEA - (\d{2}/\d{2}/\d{4}), (\d{2}:\d{2})$")
_N = r"(-?[\d.]+)"


def _int(s: str | None) -> int | None:
    return None if s is None else int(s.replace(".", ""))


def _find(rx: str, text: str) -> int | None:
    m = re.search(rx, text)
    return _int(m.group(1)) if m else None


@dataclass
class LeaSnapshot:
    read_at: datetime
    residuo: int | None = None                    # open printed residue, pieces
    liste: int | None = None
    nuovo: int | None = None                      # entered since previous reading
    uscito: int | None = None                     # left the open residue (not "done")
    confermato: int | None = None                 # confirmed done, a minimum
    variazione: int | None = None
    intervallo_min: int | None = None
    per_polo: dict[str, int] = field(default_factory=dict)
    per_tipo: dict[str, int] = field(default_factory=dict)
    bgre_total: int | None = None
    bgre_polo: dict[str, int] = field(default_factory=dict)

    def as_row(self) -> dict:
        d = asdict(self)
        d["read_at"] = self.read_at.isoformat(timespec="minutes")
        return d


def is_monitor_report(subject: str) -> bool:
    return bool(SUBJECT.match((subject or "").strip()))


def parse(subject: str, body: str) -> LeaSnapshot | None:
    """None for anything that is not a full monitor report (e.g. "LEA NON DISPONIBILE")."""
    m = SUBJECT.match((subject or "").strip())
    if not m:
        return None
    text = " ".join((body or "").split())
    lettura = re.search(r"Lettura LEA: (\d{2}/\d{2}/\d{4}), (\d{2}:\d{2})", text)
    d, t = (lettura.groups() if lettura else m.groups())
    s = LeaSnapshot(read_at=datetime.strptime(f"{d} {t}", "%d/%m/%Y %H:%M"))

    s.residuo = _find(r"\| Residuo attuale \| " + _N + " pz", text)
    s.liste = _find(r"Volume liste aperte: [\d.]+ pz \| (\d+) liste", text)
    s.intervallo_min = _find(r"Intervallo reale: (\d+) min", text)
    s.nuovo = _find(r"Entrato nello stampato: \+?" + _N + " pz", text)
    s.confermato = _find(r"Completato confermato: " + _N + " pz", text)
    s.uscito = _find(r"Uscito dal residuo aperto: " + _N + " pz", text)
    s.variazione = _find(r"Variazione residuo: \+?" + _N + " pz", text)

    for polo in POLI:
        v = _find(r"\| " + polo + r" \| [\d.]+ pz \| [+-][\d.]+ pz \| -?[\d.]+ pz \| " + _N + " pz", text)
        if v is None:   # fallback: the "POLO n | 6X ... DA COMPLETARE: x pz" block
            v = _find(r"\| " + polo + r" \d{2}/\d{2}/\d{4} \| \d{2}:\d{2} DA COMPLETARE: " + _N, text)
        if v is not None:
            s.per_polo[polo] = v

    bil = re.search(r"BILANCIO PER TIPO DI LAVORO(.*?)PRIORITA", text)
    if bil:
        for tipo in TIPI:
            v = _find(r"\| " + tipo + r" \| [\d.]+ pz \| [+-][\d.]+ pz \| [\d.]+ pz \| -?[\d.]+ pz \| "
                      + _N + " pz", bil.group(1))
            if v is not None:
                s.per_tipo[tipo] = v

    bg = re.search(r"BGRE \([^)]*\): " + _N + r" pz nel programma complessivo\. 6A : " + _N
                   + r" pz \| 6B : " + _N + r" pz \| 6C : " + _N + " pz", text)
    if bg:
        s.bgre_total = _int(bg.group(1))
        s.bgre_polo = dict(zip(POLI, (_int(bg.group(i)) for i in (2, 3, 4))))

    if s.residuo is None and not s.per_polo:
        return None
    return s
