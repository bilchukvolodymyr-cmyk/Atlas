/**
 * Atlas — Препарація (монітор LEA).
 *
 * Кожні 30 хв читає (ТІЛЬКИ ЧИТАЄ) листи монітора «WMS LEA - dd/mm/yyyy, hh:mm»
 * від depositoseriate@gruppoconnect.it і пише в таблицю «Atlas — пам'ять»:
 *   «Препарація (нові зверху)» — рядок на кожен лист, колонка «Бачив»;
 *   «Препарація по днях»       — підсумок за день (перераховується щоразу);
 *   «Giro зараз»               — останній стан по кожному giro з cut-off;
 *   «Giro — довідник»          — giro → назва, cut-off (редагується вручну, має пріоритет).
 *   «Navette сьогодні»         — (тільки читає) план навет: дата, виїзд, tratta, polo, перевізник, giri.
 * Поли: 6A = Polo 1, 6B = Polo 2, 6C = Polo 3.
 * Чесність: LEA не дає DONE/фізичної видачі — «вийшло зі списку» ≠ «зроблено».
 * Пошта не змінюється (без міток, без «прочитано»).
 */

var SHEET_ID = '1hrlOUY8juI88KrX3odeA3lydVJgI1Vm2BZbIwdG77wE';
var QUERY = 'from:depositoseriate@gruppoconnect.it subject:"WMS LEA" newer_than:3d';
var TAB_LOG = 'Препарація (нові зверху)';
var TAB_DAYS = 'Препарація по днях';
var TAB_NOW = 'Giro зараз';
var TAB_MASTER = 'Giro — довідник';
var TAB_NAV = 'Navette сьогодні'; // план навет (PIANO NAVETTE), записує Claude щодня
var POLI = ['6A', '6B', '6C'];
var TIPI = ['AP', 'TP', 'CD', 'SD', 'Altro'];
// Класи шин у «DETTAGLIO PER GIRO» звіту LEA (Consumer = легкові/vettura).
var CLASSI = ['Consumer', 'Truck', 'Agri', 'Moto', 'Sacchetti', 'Camere', 'Calze', 'Industriali', 'Accessori', 'Da classificare'];
var LOG_HEAD = ['Час LEA', 'Залишок разом', 'Polo 1 (6A)', 'Polo 2 (6B)', 'Polo 3 (6C)',
  'AP', 'TP', 'SD', 'Altro', 'Додалось за інтервал', 'Вийшло зі списку', 'Підтверджено (мінімум)',
  'Інтервал, хв', 'BGRE прогноз', 'BGRE P1', 'BGRE P2', 'BGRE P3', 'Бачив', 'id листа',
  'P1 додалось', 'P1 вийшло', 'P2 додалось', 'P2 вийшло', 'P3 додалось', 'P3 вийшло', 'Типи: залишок / вийшло (JSON)'];
var COL_TYPES = 26;
var TAB_TYPES = 'Препарація по типах (дні)';
// Типи роботи LEA (BILANCIO PER TIPO DI LAVORO). Назви — як у таблиці giro.
var TYPE_ORDER = [['SD', 'Same Day (SD)'], ['MR', 'Milk Run (MR)'], ['TP', 'Transit Point (TP)'], ['AP', 'AP'], ['CD', 'CD'], ['Altro', 'Інше (Altro)']];
var COL_SEEN = 18, COL_ID = 19; // фіксовані колонки «Бачив» і «id листа» у журналі (нові колонки — праворуч)

// ------------------------------------------------------------------ parsing (pure)
function int_(s) { return s == null ? null : parseInt(String(s).replace(/\./g, ''), 10); }
function find_(rx, text) { var m = text.match(rx); return m ? int_(m[1]) : null; }

function parseReport(subject, body) {
  var sm = /^WMS LEA - (\d{2})\/(\d{2})\/(\d{4}), (\d{2}):(\d{2})$/.exec(String(subject || '').trim());
  if (!sm) return null;
  var text = String(body || '').replace(/\s+/g, ' ');
  var lm = /Lettura LEA: (\d{2})\/(\d{2})\/(\d{4}), (\d{2}):(\d{2})/.exec(text) || sm;
  var s = {
    readAt: new Date(+lm[3], +lm[2] - 1, +lm[1], +lm[4], +lm[5]),
    residuo: find_(/\| Residuo attuale \| ([\d.]+) pz/, text),
    nuovo: find_(/Entrato nello stampato: \+?(-?[\d.]+) pz/, text),
    uscito: find_(/Uscito dal residuo aperto: (-?[\d.]+) pz/, text),
    confermato: find_(/Completato confermato: (-?[\d.]+) pz/, text),
    intervallo: find_(/Intervallo reale: (\d+) min/, text),
    polo: {}, flow: {}, tipo: {}, bil: {}, bgre: null, bgrePolo: {}, giri: {}, cutoffs: {}, transfers: []
  };
  POLI.forEach(function (p) {
    var v = find_(new RegExp('\\| ' + p + ' \\| [\\d.]+ pz \\| [+-][\\d.]+ pz \\| -?[\\d.]+ pz \\| ([\\d.]+) pz'), text);
    if (v == null) v = find_(new RegExp('\\| ' + p + ' \\d{2}/\\d{2}/\\d{4} \\| \\d{2}:\\d{2} DA COMPLETARE: ([\\d.]+)'), text);
    if (v != null) s.polo[p] = v;
    // FLUSSO PER POLO: | 6A | Inizio | +Nuovo | -Ridotto | Ora | — за інтервал від попереднього звіту.
    var f = new RegExp('\\| ' + p + ' \\| ([\\d.]+) pz \\| \\+([\\d.]+) pz \\| -([\\d.]+) pz \\| ([\\d.]+) pz').exec(text);
    if (f) s.flow[p] = { inizio: int_(f[1]), nuovo: int_(f[2]), ridotto: int_(f[3]), ora: int_(f[4]) };
  });
  var bil = /BILANCIO PER TIPO DI LAVORO(.*?)PRIORITA/.exec(text);
  if (bil) {
    // Усі рядки балансу: | Tipo | Inizio | Nuovo | Eseguito confermato | Uscito dal residuo | Ora |
    var brx = /\| (\w+) \| ([\d.]+) pz \| [+-]?[\d.]+ pz \| ([\d.]+) pz \| -?([\d.]+) pz \| ([\d.]+) pz/g, b;
    while ((b = brx.exec(bil[1])) !== null) s.bil[b[1]] = [int_(b[5]), int_(b[4]), int_(b[3])]; // ora, uscito, confermato
  }
  if (bil) TIPI.forEach(function (t) {
    var v = find_(new RegExp('\\| ' + t + ' \\| [\\d.]+ pz \\| [+-][\\d.]+ pz \\| [\\d.]+ pz \\| -?[\\d.]+ pz \\| ([\\d.]+) pz'), bil[1]);
    if (v != null) s.tipo[t] = v;
  });
  var bg = /BGRE \([^)]*\): ([\d.]+) pz nel programma complessivo\. 6A : ([\d.]+) pz \| 6B : ([\d.]+) pz \| 6C : ([\d.]+) pz/.exec(text);
  if (bg) { s.bgre = int_(bg[1]); s.bgrePolo = { '6A': int_(bg[2]), '6B': int_(bg[3]), '6C': int_(bg[4]) }; }

  // Per giro: "GIRO 1700 Voce 6A 6B 6C Totale Da completare 29 pz 22 pz 1 pz 52 pz TP 29 pz ..."
  var grx = /GIRO (\S+) Voce 6A 6B 6C Totale Da completare ([\d.]+) pz ([\d.]+) pz ([\d.]+) pz ([\d.]+) pz (AP|MR|TP|CD|SD|Altro)\b/g, g;
  var crxs = new RegExp('(' + CLASSI.join('|') + ') ([\\d.]+) pz ([\\d.]+) pz ([\\d.]+) pz ([\\d.]+) pz', 'g');
  while ((g = grx.exec(text)) !== null) {
    var x = s.giri[g[1]] = { '6A': int_(g[2]), '6B': int_(g[3]), '6C': int_(g[4]), tot: int_(g[5]), tipo: g[6], cls: [] };
    // Рядки класів цього giro: до роздільника «----» або до наступного розділу.
    var rest = text.slice(grx.lastIndex), end = rest.search(/ -{5,}|RIEPILOGO|GIRO \S+ Voce/);
    var block = end < 0 ? rest : rest.slice(0, end), k;
    crxs.lastIndex = 0;
    while ((k = crxs.exec(block)) !== null) {
      if (int_(k[5]) > 0) x.cls.push([k[1], int_(k[2]), int_(k[3]), int_(k[4]), int_(k[5])]);
    }
  }
  // Configured cut-offs: "1. 7123 BS / BG BASSA / CREMA OVEST | SAME DAY | cut-off 12:00 | uscita 13:30 | 40 pz"
  var crx = /\d+\. (\S+) ([^|]+?) \| [^|]+ \| cut-off (\d{2}:\d{2}) \| uscita (\d{2}:\d{2})/g, c;
  while ((c = crx.exec(text)) !== null) s.cutoffs[c[1]] = { name: c[2].trim(), cutoff: c[3], uscita: c[4] };
  // Transfers: "TRASFERIMENTI A POLO 2 | CARICO POMERIGGIO 12:00-13:00 | Giro | Da 6A | Da 6C | DA TRASFERIRE | ... | 6109 | 51 pz | 10 pz | 61 pz |"
  var trx = /TRASFERIMENTI A (POLO \d) \| ([^|]+?) \| Giro \| Da (6[ABC]) \| Da (6[ABC]) \| DA TRASFERIRE \|(.*?)Totale \|/g, t;
  while ((t = trx.exec(text)) !== null) {
    var rrx = /\| (\d{4}\S*) \| ([\d.]+) pz \| ([\d.]+) pz \| ([\d.]+) pz/g, r;
    while ((r = rrx.exec(t[5])) !== null) {
      s.transfers.push({ to: t[1], when: t[2].trim(), giro: r[1], from1: t[3], q1: int_(r[2]), from2: t[4], q2: int_(r[3]), tot: int_(r[4]) });
    }
  }
  if (s.residuo == null && !Object.keys(s.polo).length) return null;
  return s;
}

// ------------------------------------------------------------------ sheet helpers
function tab_(ss, name, head) {
  var sh = ss.getSheetByName(name);
  if (!sh) {
    sh = ss.insertSheet(name);
    if (head) {
      sh.getRange(1, 1, 1, head.length).setValues([head]).setFontWeight('bold')
        .setBackground('#0b4f4a').setFontColor('#ffffff').setWrap(true);
      sh.setFrozenRows(1);
    }
  }
  return sh;
}

function seenIds_(sh) {
  var n = sh.getLastRow();
  if (n < 2) return {};
  var ids = sh.getRange(2, COL_ID, Math.min(n - 1, 2000), 1).getValues();
  var seen = {};
  ids.forEach(function (r) { if (r[0]) seen[r[0]] = true; });
  return seen;
}

function flowCells_(s) {
  var out = [];
  POLI.forEach(function (p) { var f = s.flow[p]; out.push(f ? f.nuovo : '', f ? f.ridotto : ''); });
  out.push(Object.keys(s.bil).length ? JSON.stringify(s.bil) : '');
  return out;
}

/** Журнал створено до 04.12 — дописати заголовки нових колонок, якщо їх ще нема. */
function ensureLogHead_(log) {
  if (log.getMaxColumns() < LOG_HEAD.length) log.insertColumnsAfter(log.getMaxColumns(), LOG_HEAD.length - log.getMaxColumns());
  var h = log.getRange(1, 1, 1, LOG_HEAD.length);
  if (h.getValues()[0][LOG_HEAD.length - 1] !== LOG_HEAD[LOG_HEAD.length - 1]) {
    h.setValues([LOG_HEAD]).setFontWeight('bold').setBackground('#0b4f4a').setFontColor('#ffffff').setWrap(true);
  }
}

// ------------------------------------------------------------------ main (trigger)
function runPreparazione() {
  var lock = LockService.getScriptLock();
  if (!lock.tryLock(30000)) return;
  try {
    var ss = SpreadsheetApp.openById(SHEET_ID);
    var log = tab_(ss, TAB_LOG, LOG_HEAD);
    ensureLogHead_(log);
    var seen = seenIds_(log);
    // Денний ліміт Gmail у Google (01.12 скрипт упирався в нього з 15:48): читаємо ТІЛЬКИ нові листи,
    // тіло листа — лише для ще не записаних. Межа зберігається у властивостях скрипта.
    var props = PropertiesService.getScriptProperties();
    var since = +props.getProperty('lastMsgMs') || (Date.now() - 8 * 3600000);
    var msgs = [];
    GmailApp.search(QUERY + ' after:' + Math.floor(since / 1000 - 120), 0, 30).forEach(function (th) {
      th.getMessages().forEach(function (m) {
        var d = m.getDate();
        if (d.getTime() > since - 1000) msgs.push({ m: m, d: d, id: m.getId() });
      });
    });
    msgs.sort(function (a, b) { return a.d - b.d; });
    var latest = null, added = 0, maxMs = since;
    msgs.forEach(function (o) {
      var m = o.m;
      maxMs = Math.max(maxMs, o.d.getTime());
      if (seen[o.id]) return;
      var s = parseReport(m.getSubject(), m.getPlainBody());
      if (!s) return;
      latest = { s: s, id: o.id };
      log.insertRowBefore(2);
      log.getRange(2, 1, 1, LOG_HEAD.length).setValues([[
        s.readAt, s.residuo, s.polo['6A'], s.polo['6B'], s.polo['6C'],
        s.tipo.AP, s.tipo.TP, s.tipo.SD, s.tipo.Altro, s.nuovo, s.uscito, s.confermato,
        s.intervallo, s.bgre, s.bgrePolo['6A'], s.bgrePolo['6B'], s.bgrePolo['6C'], false, o.id].concat(flowCells_(s))]
        .map(function (r) { return r.map(function (v) { return v == null ? '' : v; }); }));
      log.getRange(2, COL_SEEN).insertCheckboxes();
      log.getRange(2, 1).setNumberFormat('dd.MM.yyyy HH:mm');
      added++;
    });
    if (latest) {
      updateMaster_(ss, latest.s);
      writeNow_(ss, latest.s);
    }
    if (added) { writeDays_(ss, log); writeTypes_(ss, log); }
    props.setProperty('lastMsgMs', String(maxMs));
    console.log('runPreparazione: messages=' + msgs.length + ' added=' + added);
  } finally {
    lock.releaseLock();
  }
}

function updateMaster_(ss, s) {
  var sh = tab_(ss, TAB_MASTER, ['Giro', 'Назва', 'Cut-off', 'Uscita', 'Джерело', 'Примітка']);
  var vals = sh.getLastRow() > 1 ? sh.getRange(2, 1, sh.getLastRow() - 1, 5).getValues() : [];
  var have = {};
  vals.forEach(function (r) { have[String(r[0])] = true; });
  var rows = [];
  Object.keys(s.cutoffs).forEach(function (g) {
    if (!have[g]) rows.push([g, s.cutoffs[g].name, s.cutoffs[g].cutoff, s.cutoffs[g].uscita, 'монітор', '']);
  });
  if (rows.length) sh.getRange(sh.getLastRow() + 1, 1, rows.length, 6).setNumberFormat('@').setValues(rows);
}

function master_(ss) {
  var sh = ss.getSheetByName(TAB_MASTER), map = {};
  if (!sh || sh.getLastRow() < 2) return map;
  // Manual rows win: rows whose source is not 'монітор'/'BGRE' are read last.
  var vals = sh.getRange(2, 1, sh.getLastRow() - 1, 5).getDisplayValues();
  var rank = function (src) { return src === 'BGRE' ? 0 : src === 'монітор' ? 1 : 2; };
  vals.sort(function (a, b) { return rank(a[4]) - rank(b[4]); });
  vals.forEach(function (r) { if (r[0]) map[r[0]] = { name: r[1], cutoff: r[2], uscita: r[3] }; });
  return map;
}

function minutesTo_(now, hhmm) {
  if (!/^\d{1,2}:\d{2}$/.test(hhmm || '')) return null;
  var p = hhmm.split(':');
  var t = new Date(now.getFullYear(), now.getMonth(), now.getDate(), +p[0], +p[1]);
  return Math.round((t - now) / 60000);
}

/** «Navette сьогодні» → { giro: [{at: Date, time, tratta, polo, vettore}] }, sorted by departure. */
function navette_(ss) {
  var sh = ss.getSheetByName(TAB_NAV), map = {};
  if (!sh || sh.getLastRow() < 2) return map;
  sh.getRange(2, 1, sh.getLastRow() - 1, 7).getDisplayValues().forEach(function (r) {
    var d = /^(\d{2})\.(\d{2})\.(\d{4})$/.exec(r[0]), t = /^(\d{1,2}):(\d{2})$/.exec(r[1]);
    if (!d || !t) return;
    var n = { at: new Date(+d[3], +d[2] - 1, +d[1], +t[1], +t[2]), time: r[1], tratta: r[2], polo: r[3], vettore: r[5] };
    String(r[6]).split(/[\/,;]+/).forEach(function (g) {
      g = g.trim();
      if (g) (map[g] = map[g] || []).push(n);
    });
  });
  Object.keys(map).forEach(function (g) { map[g].sort(function (a, b) { return a.at - b.at; }); });
  return map;
}

/** Next departure after `now` (+ later ones as short times) or null. */
function nextNav_(list, now) {
  var up = (list || []).filter(function (n) { return n.at >= now; });
  if (!up.length) return null;
  var f = up[0], more = up.slice(1).map(function (n) { return n.time + ' ' + n.polo; });
  return {
    mins: Math.round((f.at - now) / 60000),
    text: f.time + ' ' + f.tratta + ' (' + f.polo + (f.vettore ? ', ' + f.vettore : '') + ')' + (more.length ? ' · ще: ' + more.join(', ') : '')
  };
}

function writeNow_(ss, s) {
  var sh = tab_(ss, TAB_NOW, null);
  sh.clear();
  sh.clearConditionalFormatRules();
  var m = master_(ss);
  var tr = {};
  s.transfers.forEach(function (t) {
    tr[t.giro] = (tr[t.giro] ? tr[t.giro] + '; ' : '') + t.tot + ' pz → ' + t.to + ' (' + t.when + ')';
  });
  var now = s.readAt, nav = navette_(ss);
  var keys = {};
  Object.keys(s.giri).forEach(function (g) { if (s.giri[g].tot > 0) keys[g] = true; });
  var rows = Object.keys(keys).map(function (g) {
    var x = s.giri[g] || { '6A': 0, '6B': 0, '6C': 0, tot: 0, tipo: '' }, info = m[g] || m[g.replace(/_61$/, '')] || {};
    var mins = minutesTo_(now, info.cutoff), nx = nextNav_(nav[g] || nav[g.replace(/_61$/, '')], now);
    var lvl = function (v) { return v <= 60 ? 'ТЕРМІНОВО' : v <= 120 ? 'скоро' : 'ок'; };
    // Без cut-off: терміновість від часу виїзду навети (рішення користувача 01.12).
    var stato = mins != null ? (mins < 0 ? 'cut-off минув' : lvl(mins)) : nx ? lvl(nx.mins) : 'без cut-off';
    return [g, info.name || '', info.cutoff || '', mins == null ? '' : mins, x['6A'], x['6B'], x['6C'], x.tot, x.tipo, tr[g] || '', stato,
      nx ? nx.text : '', nx ? nx.mins : '',
      (x.cls || []).map(function (c) { return c[0] + ' ' + c[1] + '/' + c[2] + '/' + c[3]; }).join(' · ')];
  });
  var order = { 'ТЕРМІНОВО': 0, 'скоро': 1, 'ок': 2, 'без cut-off': 3, 'cut-off минув': 4 };
  rows.sort(function (a, b) {
    var ka = a[3] !== '' ? a[3] : a[12] !== '' ? a[12] : 9999, kb = b[3] !== '' ? b[3] : b[12] !== '' ? b[12] : 9999;
    return (order[a[10]] - order[b[10]]) || (ka - kb) || (b[7] - a[7]);
  });
  var head = ['Giro', 'Назва', 'Cut-off', 'Хв до cut-off', 'Polo 1 (6A)', 'Polo 2 (6B)', 'Polo 3 (6C)', 'Разом', 'Тип', 'Перенести', 'Стан', 'Виїзд навети', 'Хв до виїзду', 'Класи шин, pz (6A/6B/6C)'];
  sh.getRange(1, 1).setValue('Стан LEA на ' + Utilities.formatDate(now, Session.getScriptTimeZone(), 'dd.MM.yyyy HH:mm')
    + ' · залишок ' + (s.residuo || 0) + ' pz · Polo 1: ' + (s.polo['6A'] || 0) + ' · Polo 2: ' + (s.polo['6B'] || 0)
    + ' · Polo 3: ' + (s.polo['6C'] || 0) + ' · BGRE прогноз: ' + (s.bgre || '—')).setFontWeight('bold');
  sh.getRange(2, 1).setValue('Залишок = відкриті надруковані списки в LEA. «Перенести» — колли CREATED між поли. Cut-off: «Giro — довідник». Виїзд: «Navette сьогодні».')
    .setFontColor('#666666');
  sh.getRange(3, 1, 1, head.length).setValues([head]).setFontWeight('bold').setBackground('#0b4f4a').setFontColor('#ffffff');
  sh.setFrozenRows(3);
  if (rows.length) {
    var rg = sh.getRange(4, 1, rows.length, head.length);
    sh.getRange(4, 1, rows.length, 3).setNumberFormat('@');
    rg.setValues(rows);
    var rules = [];
    [['ТЕРМІНОВО', '#f4c7c3'], ['скоро', '#fce8b2'], ['cut-off минув', '#e0e0e0']].forEach(function (p) {
      rules.push(SpreadsheetApp.newConditionalFormatRule().whenFormulaSatisfied('=$K4="' + p[0] + '"')
        .setBackground(p[1]).setRanges([sh.getRange('A4:N' + (3 + rows.length))]).build());
    });
    sh.setConditionalFormatRules(rules);
  }
  sh.setColumnWidth(2, 260); sh.setColumnWidth(10, 220); sh.setColumnWidth(12, 300); sh.setColumnWidth(14, 320);
}

function writeDays_(ss, log) {
  var n = log.getLastRow();
  if (n < 2) return;
  var vals = log.getRange(2, 1, n - 1, LOG_HEAD.length).getValues();
  var tz = Session.getScriptTimeZone(), days = {};
  vals.forEach(function (r) {
    if (!(r[0] instanceof Date)) return;
    var d = Utilities.formatDate(r[0], tz, 'yyyy-MM-dd');
    (days[d] || (days[d] = [])).push(r);
  });
  var WD = ['Нд', 'Пн', 'Вт', 'Ср', 'Чт', 'Пт', 'Сб'], PN = ['Polo 1', 'Polo 2', 'Polo 3'];
  var MESI = ['Січень', 'Лютий', 'Березень', 'Квітень', 'Травень', 'Червень', 'Липень', 'Серпень', 'Вересень', 'Жовтень', 'Листопад', 'Грудень'];
  var head = ['День', 'День тижня', 'Звітів LEA', 'Перший – останній звіт'];
  PN.forEach(function (p) { head.push(p + ': початок дня', p + ': додалось', p + ': вийшло зі списку', p + ': кінець дня'); });
  head.push('Разом: початок дня', 'Разом: додалось', 'Разом: вийшло зі списку', 'Разом: кінець дня',
    'Підтверджено LEA (мінімум)', 'Перевірка: початок + додалось − вийшло − кінець', 'BGRE прогноз (макс.)', 'Примітка');
  var W = head.length, num = function (v) { return v === '' || v == null ? null : +v; };
  var rows = [], months = {};
  Object.keys(days).sort().reverse().forEach(function (d) {
    var rs = days[d].sort(function (a, b) { return a[0] - b[0]; }), first = rs[0], last = rs[rs.length - 1];
    var later = rs.slice(1), miss = later.filter(function (r) { return r[19] === '' || r[19] == null; }).length;
    var full = later.length > miss;
    var row = [new Date(+d.slice(0, 4), +d.slice(5, 7) - 1, +d.slice(8, 10)), WD[first[0].getDay()], rs.length,
      Utilities.formatDate(first[0], tz, 'HH:mm') + ' – ' + Utilities.formatDate(last[0], tz, 'HH:mm')];
    var tot = [0, 0, 0, 0], ok = true;
    [0, 1, 2].forEach(function (i) {
      var st = num(first[2 + i]), en = num(last[2 + i]), add = 0, out = 0;
      later.forEach(function (r) { add += +r[19 + 2 * i] || 0; out += +r[20 + 2 * i] || 0; });
      if (st == null || en == null) ok = false;
      row.push(st == null ? '' : st, full ? add : '', full ? out : '', en == null ? '' : en);
      tot[0] += st || 0; tot[1] += add; tot[2] += out; tot[3] += en || 0;
    });
    var conf = 0; later.forEach(function (r) { conf += +r[11] || 0; });
    var bgre = Math.max.apply(null, rs.map(function (r) { return +r[13] || 0; }));
    var note = !later.length ? 'лише 1 звіт за день' : !full ? 'по полях немає даних «додалось/вийшло» (старі листи)' :
      miss ? miss + ' звіт(и) без даних по полях — тому перевірка ≠ 0' : '';
    row.push(tot[0], full ? tot[1] : '', full ? tot[2] : '', tot[3], conf,
      full && ok ? tot[0] + tot[1] - tot[2] - tot[3] : '', bgre || '', note);
    var mk = d.slice(0, 7);
    var m = months[mk] || (months[mk] = { add: [0, 0, 0, 0], out: [0, 0, 0, 0], conf: 0, n: 0, rows: [] });
    if (full) [0, 1, 2].forEach(function (i) { m.add[i] += row[5 + 4 * i]; m.out[i] += row[6 + 4 * i]; });
    if (full) { m.add[3] += tot[1]; m.out[3] += tot[2]; }
    m.conf += conf; m.n++; m.rows.push(row);
  });
  var monthRows = [];
  Object.keys(months).sort().reverse().forEach(function (mk) {
    var m = months[mk], t = [MESI[+mk.slice(5) - 1] + ' ' + mk.slice(0, 4) + ' — разом', '', m.n + ' дн.', ''];
    [0, 1, 2, 3].forEach(function (i) { t.push('', m.add[i], m.out[i], ''); });
    t.push(m.conf, '', '', 'сума по днях');
    monthRows.push(rows.length + 3);
    rows.push(t);
    m.rows.forEach(function (r) { rows.push(r); });
  });
  var sh = tab_(ss, TAB_DAYS, null);
  if (sh.getFilter()) sh.getFilter().remove();
  sh.clear();
  if (sh.getMaxColumns() < W) sh.insertColumnsAfter(sh.getMaxColumns(), W - sh.getMaxColumns());
  sh.getRange(1, 1).setValue('Джерело — звіти монітора LEA (кожні ~30 хв; дані є з 01.12.2026). ' +
    'Початок / кінець дня = залишок відкритих надрукованих списків у першому / останньому звіті дня. ' +
    'Додалось = нові надруковані списки за день. Вийшло зі списку = на скільки зменшився залишок; LEA не підтверджує, ' +
    'що все це фізично приготовлено (частину могли скасувати або перенести). Підтверджено LEA = мінімум, позначений у LEA виконаним. ' +
    'Для кожного Polo: початок + додалось − вийшло = кінець.').setWrap(true).setFontStyle('italic');
  sh.getRange(1, 1, 1, W).merge();
  sh.setRowHeight(1, 60);
  sh.getRange(2, 1, 1, W).setValues([head]).setFontWeight('bold').setBackground('#0b4f4a').setFontColor('#ffffff').setWrap(true);
  sh.setFrozenColumns(0); sh.setFrozenRows(2);
  if (rows.length) {
    sh.getRange(3, 1, rows.length, W).setValues(rows);
    sh.getRange(3, 1, rows.length, 1).setNumberFormat('dd.MM.yyyy');
    sh.getRange(3, 3, rows.length, W - 3).setHorizontalAlignment('right');
    monthRows.forEach(function (r) { sh.getRange(r, 1, 1, W).setFontWeight('bold').setBackground('#e6f2f1'); });
  }
  var colors = ['#e8f0fe', '#fef7e0', '#f3e8fd', '#e6f4ea'];
  [0, 1, 2, 3].forEach(function (i) { sh.getRange(2, 5 + 4 * i, 1, 4).setBackground(['#1a56b0', '#b06f00', '#7b3fb0', '#1e7a3c'][i]);
    if (rows.length) sh.getRange(3, 5 + 4 * i, rows.length, 4).setBackground(colors[i]); });
  monthRows.forEach(function (r) { sh.getRange(r, 1, 1, W).setBackground('#cfe3e1'); });
  sh.setColumnWidth(1, 150); sh.setColumnWidth(4, 110); sh.setColumnWidth(W, 260);
}

/** «Препарація по типах (дні)»: по днях для кожного типу роботи — початок, додалось, вийшло зі списку, кінець. */
function writeTypes_(ss, log) {
  var n = log.getLastRow();
  if (n < 2) return;
  var vals = log.getRange(2, 1, n - 1, LOG_HEAD.length).getValues();
  var tz = Session.getScriptTimeZone(), days = {};
  vals.forEach(function (r) {
    if (!(r[0] instanceof Date) || !r[COL_TYPES - 1]) return;
    var b; try { b = JSON.parse(r[COL_TYPES - 1]); } catch (e) { return; }
    var d = Utilities.formatDate(r[0], tz, 'yyyy-MM-dd');
    (days[d] || (days[d] = [])).push({ t: r[0], b: b });
  });
  var WD = ['Нд', 'Пн', 'Вт', 'Ср', 'Чт', 'Пт', 'Сб'];
  var head = ['День', 'День тижня', 'Звітів LEA', 'Перший – останній звіт'];
  TYPE_ORDER.forEach(function (t) { head.push(t[1] + ': початок дня', t[1] + ': додалось', t[1] + ': вийшло зі списку', t[1] + ': кінець дня'); });
  head.push('Примітка');
  var W = head.length, rows = [], tot = {}, nd = 0;
  Object.keys(days).sort().reverse().forEach(function (d) {
    var rs = days[d].sort(function (a, b) { return a.t - b.t; }), first = rs[0], last = rs[rs.length - 1];
    var row = [new Date(+d.slice(0, 4), +d.slice(5, 7) - 1, +d.slice(8, 10)), WD[first.t.getDay()], rs.length,
      Utilities.formatDate(first.t, tz, 'HH:mm') + ' – ' + Utilities.formatDate(last.t, tz, 'HH:mm')];
    TYPE_ORDER.forEach(function (tt) {
      var k = tt[0], st = first.b[k] ? first.b[k][0] : 0, en = last.b[k] ? last.b[k][0] : 0, out = 0;
      rs.slice(1).forEach(function (x) { out += x.b[k] ? x.b[k][1] : 0; });
      var add = en - st + out; // LEA не дає «нове» по типах — рахуємо: кінець − початок + вийшло
      row.push(st, add, out, en);
      var T = tot[k] || (tot[k] = [0, 0]); T[0] += add; T[1] += out;
    });
    var neg = row.some(function (v, i) { return i > 4 && (i - 5) % 4 === 0 && v < 0; });
    row.push(rs.length < 2 ? 'лише 1 звіт за день' : neg ? 'від’ємне «додалось»: пропущені звіти або giro змінило тип — цифри «додалось» неточні' : '');
    rows.push(row); nd++;
  });
  var sum = ['Разом за всі дні', '', nd + ' дн.', ''];
  TYPE_ORDER.forEach(function (tt) { var T = tot[tt[0]] || [0, 0]; sum.push('', T[0], T[1], ''); });
  sum.push('сума по днях');
  rows.unshift(sum);
  var sh = tab_(ss, TAB_TYPES, null);
  if (sh.getFilter()) sh.getFilter().remove();
  sh.clear();
  if (sh.getMaxColumns() < W) sh.insertColumnsAfter(sh.getMaxColumns(), W - sh.getMaxColumns());
  sh.getRange(1, 1).setValue('Джерело — звіти монітора LEA, таблиця «BILANCIO PER TIPO DI LAVORO» (усі поли разом, штуки). ' +
    'Початок / кінець дня = залишок відкритих надрукованих списків цього типу в першому / останньому звіті дня. ' +
    'Вийшло зі списку = сума «Uscito dal residuo» за день (LEA не підтверджує, що все фізично приготовлено). ' +
    'Додалось розраховано: кінець − початок + вийшло (LEA по типах «нове» не рахує). Тип giro — як у LEA (SD, MR, TP, AP, CD, Altro).')
    .setWrap(true).setFontStyle('italic');
  sh.getRange(1, 1, 1, W).merge();
  sh.setRowHeight(1, 60);
  sh.getRange(2, 1, 1, W).setValues([head]).setFontWeight('bold').setBackground('#0b4f4a').setFontColor('#ffffff').setWrap(true);
  sh.setFrozenColumns(0); sh.setFrozenRows(2);
  sh.getRange(3, 1, rows.length, W).setValues(rows);
  sh.getRange(4, 1, rows.length - 1, 1).setNumberFormat('dd.MM.yyyy');
  sh.getRange(3, 3, rows.length, W - 3).setHorizontalAlignment('right');
  var hc = ['#1a56b0', '#b06f00', '#1e7a3c', '#7b3fb0', '#5f6368', '#5f6368'], bc = ['#e8f0fe', '#fef7e0', '#e6f4ea', '#f3e8fd', '#f1f3f4', '#f8f9fa'];
  TYPE_ORDER.forEach(function (t, i) {
    sh.getRange(2, 5 + 4 * i, 1, 4).setBackground(hc[i]);
    sh.getRange(4, 5 + 4 * i, rows.length - 1, 4).setBackground(bc[i]);
  });
  sh.getRange(3, 1, 1, W).setFontWeight('bold').setBackground('#cfe3e1');
  sh.setColumnWidth(1, 150); sh.setColumnWidth(4, 110); sh.setColumnWidth(W, 200);
}

/** Один раз вручну: дописати в журнал «додалось / вийшло» по полях для листів, записаних до 04.12. */
function backfillFlussi() {
  var ss = SpreadsheetApp.openById(SHEET_ID), log = ss.getSheetByName(TAB_LOG);
  ensureLogHead_(log);
  var n = log.getLastRow(), t0 = Date.now(), done = 0, left = 0;
  var ids = log.getRange(2, COL_ID, n - 1, 1).getValues();
  var fl = log.getRange(2, COL_ID + 1, n - 1, 7).getValues();
  for (var i = 0; i < ids.length; i++) {
    if (!ids[i][0] || (fl[i][0] !== '' && fl[i][6] !== '')) continue;
    if (Date.now() - t0 > 270000) { left++; continue; }
    var m = GmailApp.getMessageById(ids[i][0]);
    var s = m && parseReport(m.getSubject(), m.getPlainBody());
    if (s) { fl[i] = flowCells_(s); done++; }
  }
  log.getRange(2, COL_ID + 1, n - 1, 7).setValues(fl);
  writeDays_(ss, log);
  writeTypes_(ss, log);
  console.log('backfillFlussi: done=' + done + ' left=' + left);
}

/** Run once by hand: trigger every 30 min. */
function setupPreparazione() {
  ScriptApp.getProjectTriggers().forEach(function (t) {
    if (t.getHandlerFunction() === 'runPreparazione') ScriptApp.deleteTrigger(t);
  });
  ScriptApp.newTrigger('runPreparazione').timeBased().everyMinutes(30).create();
  runPreparazione();
}

// ------------------------------------------------------------------ phone page (web app)
/** Phone page: reads «Giro зараз» (already written by runPreparazione) and shows it per polo. */
function doGet(e) {
  var ss = SpreadsheetApp.openById(SHEET_ID), sh = ss.getSheetByName(TAB_NOW);
  var head = sh ? sh.getRange(1, 1).getDisplayValue() : '';
  var n = sh ? sh.getLastRow() : 0;
  var rows = n >= 4 ? sh.getRange(4, 1, n - 3, 14).getDisplayValues() : [];
  var t = HtmlService.createTemplateFromFile('Telefono');
  t.data = JSON.stringify({ head: head, rows: rows });
  return t.evaluate().setTitle('Препарація').addMetaTag('viewport', 'width=device-width, initial-scale=1');
}
