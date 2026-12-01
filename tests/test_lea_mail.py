from datetime import datetime

from atlas.lea_mail import is_monitor_report, parse

# Excerpt of the real 01/12/2026 11:50 report (numbers unchanged, long parts cut).
BODY = """html,body{margin:0} 01/12/2026, 11:52 -------------------- 1. LAVORO STAMPATO - LEA
Lettura LEA: 01/12/2026, 11:50 LIVELLI DI CONFERMA Stampato LEA recente: 4.663 pz | 252 liste
Volume liste aperte: 4.936 pz | 261 liste Confermato nelle liste ancora aperte: 120 pz
TABELLONE STATO LAVORO | Stato | Quantita | |---|---:| | Aperto stampato | 4.812 pz | 261 liste |
| Residuo attuale | 4.812 pz | | Chiuso DONE | N/D senza lettura storico chiuso |
MOVIMENTO DALLA PRECEDENTE RILEVAZIONE Intervallo reale: 28 min Entrato nello stampato: +643 pz
Completato confermato: 22 pz minimo Uscito dal residuo aperto: 388 pz Variazione residuo: +255 pz
FLUSSO PER POLO | Polo | Inizio | Nuovo | Ridotto | Ora | % ridotto | |---|---:|---:|---:|---:|---:|
| 6A | 2.452 pz | +572 pz | -221 pz | 2.803 pz | 9,01% | | 6B | 1.184 pz | +61 pz | -142 pz | 1.103 pz | 11,99% |
| 6C | 921 pz | +10 pz | -25 pz | 906 pz | 2,71% | BILANCIO PER TIPO DI LAVORO
| Tipo | Inizio | Nuovo | Eseguito confermato | Uscito dal residuo | Ora | |---|---:|---:|---:|---:|---:|
| AP | 1.714 pz | +0 pz | 0 pz | -0 pz | 1.714 pz | | TP | 1.651 pz | +0 pz | 0 pz | -0 pz | 2.202 pz |
| CD | 12 pz | +0 pz | 0 pz | -0 pz | 12 pz | | SD | 706 pz | +0 pz | 17 pz | -362 pz | 420 pz |
| Altro | 474 pz | +0 pz | 5 pz | -26 pz | 464 pz | PRIORITA OPERATIVE | ORARI CONFIGURATI
POLO 1 | 6A 01/12/2026 | 11:50 DA COMPLETARE: 2.803 pz
⏳ BGRE (01/12/2026, 11:38): 7.597 pz nel programma complessivo. 6A : 4.014 pz | 6B : 2.278 pz | 6C : 1.305 pz"""


def test_parse_real_report():
    s = parse("WMS LEA - 01/12/2026, 11:50", BODY)
    assert s.read_at == datetime(2026, 12, 1, 11, 50)
    assert s.residuo == 4812 and s.liste == 261
    assert (s.nuovo, s.uscito, s.confermato, s.variazione, s.intervallo_min) == (643, 388, 22, 255, 28)
    assert s.per_polo == {"6A": 2803, "6B": 1103, "6C": 906}
    assert sum(s.per_polo.values()) == s.residuo
    assert s.per_tipo == {"AP": 1714, "TP": 2202, "CD": 12, "SD": 420, "Altro": 464}
    assert s.bgre_total == 7597 and s.bgre_polo == {"6A": 4014, "6B": 2278, "6C": 1305}


def test_other_mails_are_ignored():
    assert parse("WMS LEA NON DISPONIBILE - 01/12/2026, 11:08", "LEA NON DISPONIBILE") is None
    assert parse("MONITOR FERMO - WMS LEA", "x") is None
    assert parse("WMS LEA - 01/12/2026, 11:50", "nothing useful") is None
    assert is_monitor_report("WMS LEA - 01/12/2026, 11:50")
    assert not is_monitor_report("CUT-OFF LEA - 09/11/2026, 19:11")
