from datetime import datetime

import pytest

from atlas.bgre import BgreError, compare, parse_rows, summary_line, worth_notifying

HEAD = ("Società", "Data Elaborazione", "Ora Elaborazione", "Codice Deposito", "Causale", "Polo",
        "Codice Giro", "Descrizione Giro", "Consegna anche Sabato (6666)", "Tipo giro", "Cut OFF",
        "Flusso", "Business", "Qta  DA PIANIFICARE", "Qta W1 PIANIFICATE", "Qta W3 PREPARATE",
        "Peso DA PIANIFICARE", "Peso W1 PIANIFICATE", "Peso W3 PREPARATE", "Macro Rotta",
        "CUT-OFF ROTTA", "GG Partenza", "Partenza", "Tipo Rotta", "Descrizione")


def row(polo, cut, a, b, c, ora="18:13"):
    return ("FINTYRE", 20261130.0, ora, "61", "7L", polo, "0080", "G", "", "TP", cut, "", "CON",
            float(a), float(b), float(c), 0.0, 0.0, 0.0, "7010", "18:00", "G0", "20:00", "TP", "X")


def sheet(*rows):
    return [("SITUAZIONE STATI AVANZAMENTO DISTINTE TUTTO VALORIZZATO",), HEAD, *rows]


def test_totals_per_polo_and_cutoff():
    s = parse_rows(sheet(row("6A", "19:00", 1, 4, 19), row("6B", "19:00", 0, 0, 13),
                         row("6A", "11:30", 2, 0, 2), (None,) * 25))
    assert s.taken_at == datetime(2026, 11, 30, 18, 13)
    assert s.rows == 3
    assert s.by_polo["6A"] == {"da_pianificare": 3, "pianificate": 4, "preparate": 21}
    assert s.by_cutoff["19:00"]["preparate"] == 32
    assert s.total == {"da_pianificare": 3, "pianificate": 4, "preparate": 34}
    assert s.open_qty() == 7 and s.open_qty("6B") == 0
    assert "Polo 1" in summary_line(s)


def test_header_missing_is_an_error():
    with pytest.raises(BgreError):
        parse_rows([("nothing",), ("a", "b")])
    with pytest.raises(BgreError):
        parse_rows(sheet())


def test_compare_and_rare_notifications():
    a = parse_rows(sheet(row("6A", "19:00", 1000, 2000, 0, "17:43")))
    b = parse_rows(sheet(row("6A", "19:00", 1000, 1900, 100, "18:13")))
    c = parse_rows(sheet(row("6A", "19:00", 2000, 2500, 100, "18:43")))
    assert compare(None, a) is None
    ch = compare(a, b)
    assert ch.open_delta == -100 and ch.prepared_delta == 100 and ch.minutes == 30
    assert not worth_notifying(ch, prev_open=a.open_qty())          # small change: silent
    ch2 = compare(b, c)
    assert ch2.per_polo_open == {"6A": 1600}
    assert worth_notifying(ch2, prev_open=b.open_qty())             # +1600 of 2900: notify
