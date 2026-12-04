/**
 * Atlas — Обсяги Seriate (файл movi03x0.xlsx).
 *
 * Джерело: щоранку ~07:40 noreply@fintyre.it шле «Movimenti Mensili Deposito Seriate»
 * з вкладенням movi03x0.xlsx на скриньку Gruppo Connect (Zimbra). Фільтр у Zimbra
 * depositoseriate пересилає ці листи на Gmail користувача; цей скрипт їх ЧИТАЄ (тільки читає).
 *
 * Файл = рух за поточний місяць до вчора: Data movimento | Ragg. Stat. | Qtà movimentata |
 * Peso totale | In/Out. Кожен новий файл заміняє в Atlas дані за дати, які в ньому є
 * (повторна доставка не створює дублікатів).
 *
 * Аркуші:
 *   «Обсяги (дані)»                — сирі рядки (приховано): дата, категорія, напрям, штук, вага, лист;
 *   «Обсяги по днях (нові зверху)» — один рядок на день: прийом / відвантаження / по категоріях.
 * Коди напрямів (In AP, Out AP, Out2.0, In/Out) показано як у файлі — їх значення не підтверджено.
 */

var MOV_SHEET_ID = '1hrlOUY8juI88KrX3odeA3lydVJgI1Vm2BZbIwdG77wE';
var MOV_QUERY = 'filename:movi03x0';
var MOV_RAW = 'Обсяги (дані)';
var MOV_DAYS = 'Обсяги по днях (нові зверху)';
var MOV_RAW_HEAD = ['Дата', 'Категорія', 'Напрям', 'Штук', 'Вага, кг', 'Лист отримано', 'id листа'];
var MOV_DIRS = ['In', 'In AP', 'Out', 'Out AP', 'Out2.0', 'In/Out'];
var MOV_CATS = ['CON', 'TRU', 'AGR', 'MOT', 'IND', 'ALT'];
var MOV_GG = ['Нд', 'Пн', 'Вт', 'Ср', 'Чт', 'Пт', 'Сб'];

// ------------------------------------------------------------------ xlsx (pure, без XmlService)
function movXmlText_(s) {
  return String(s).replace(/<[^>]+>/g, '')
    .replace(/&#(\d+);/g, function (m, n) { return String.fromCharCode(+n); })
    .replace(/&#x([0-9a-f]+);/gi, function (m, n) { return String.fromCharCode(parseInt(n, 16)); })
    .replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&quot;/g, '"').replace(/&apos;/g, "'").replace(/&amp;/g, '&');
}

/** sheetXml + sharedStringsXml → масив рядків (масив значень за колонками A..). */
function movReadSheet_(sheetXml, sstXml) {
  var sst = [];
  if (sstXml) {
    var si = /<si>([\s\S]*?)<\/si>/g, m;
    while ((m = si.exec(sstXml)) !== null) sst.push(movXmlText_(m[1]));
  }
  var rows = [], rx = /<row\b[^>]*>([\s\S]*?)<\/row>/g, r;
  while ((r = rx.exec(sheetXml)) !== null) {
    var row = [], cx = /<c\b([^>]*?)(?:\/>|>([\s\S]*?)<\/c>)/g, c;
    while ((c = cx.exec(r[1])) !== null) {
      var attrs = c[1], inner = c[2] || '';
      var ref = /\br="([A-Z]+)\d+"/.exec(attrs);
      var col = 0;
      if (ref) for (var i = 0; i < ref[1].length; i++) col = col * 26 + ref[1].charCodeAt(i) - 64;
      col = col ? col - 1 : row.length;
      var t = (/\bt="([^"]+)"/.exec(attrs) || [])[1] || 'n';
      var v = (/<v>([\s\S]*?)<\/v>/.exec(inner) || [])[1];
      var val = null;
      if (t === 'inlineStr') val = movXmlText_((/<is>([\s\S]*?)<\/is>/.exec(inner) || [, ''])[1]);
      else if (t === 's') val = v == null ? null : sst[+v];
      else if (t === 'str') val = v == null ? null : movXmlText_(v);
      else if (t === 'b') val = v === '1';
      else val = v == null || v === '' ? null : Number(v);
      row[col] = val;
    }
    rows.push(row);
  }
  return rows;
}

/** Excel serial → 'yyyy-mm-dd' */
function movSerialToIso_(n) {
  var d = new Date(Math.round((n - 25569) * 86400000));
  return d.toISOString().slice(0, 10);
}

/** Рядки аркуша → [{date:'yyyy-mm-dd', cat, dir, qty, kg}]. Кидає помилку, якщо формат змінився. */
function movParseRows_(rows) {
  var hi = -1;
  for (var i = 0; i < Math.min(rows.length, 10); i++) {
    if (rows[i] && /Data movimento/i.test(String(rows[i][0] || ''))) { hi = i; break; }
  }
  if (hi < 0) throw new Error('movi03x0: не знайдено заголовок «Data movimento»');
  var h = rows[hi].map(function (x) { return String(x || '').trim(); });
  var want = ['Data movimento', 'Ragg. Stat.', 'Qtà movimentata', 'Peso totale', 'In/Out'];
  for (var k = 0; k < want.length; k++) {
    if (h[k].toLowerCase() !== want[k].toLowerCase()) throw new Error('movi03x0: колонка ' + (k + 1) + ' = «' + h[k] + '», очікував «' + want[k] + '»');
  }
  var out = [];
  for (var j = hi + 1; j < rows.length; j++) {
    var r = rows[j];
    if (!r || r[0] == null || r[0] === '') continue;
    var date;
    if (typeof r[0] === 'number') date = movSerialToIso_(r[0]);
    else {
      var dm = /^(\d{2})\/(\d{2})\/(\d{4})/.exec(String(r[0]));
      if (!dm) continue;
      date = dm[3] + '-' + dm[2] + '-' + dm[1];
    }
    out.push({ date: date, cat: String(r[1] || '').trim(), dir: String(r[4] || '').trim(),
      qty: Number(r[2]) || 0, kg: Number(r[3]) || 0 });
  }
  return out;
}

/** Блоб xlsx → записи. */
function movParseXlsx_(blob) {
  var files = Utilities.unzip(blob.setContentType('application/zip'));
  var sheet = null, sst = null;
  files.forEach(function (f) {
    var n = f.getName();
    if (n === 'xl/worksheets/sheet1.xml') sheet = f.getDataAsString('UTF-8');
    if (n === 'xl/sharedStrings.xml') sst = f.getDataAsString('UTF-8');
  });
  if (!sheet) throw new Error('movi03x0: у файлі немає xl/worksheets/sheet1.xml');
  return movParseRows_(movReadSheet_(sheet, sst));
}

/** Об'єднання: записи нового файлу заміняють усі старі рядки за ті самі дати. */
function movMerge_(oldRows, recs, received, msgId) {
  var dates = {};
  recs.forEach(function (x) { dates[x.date] = true; });
  var kept = oldRows.filter(function (r) { return !dates[r[0]]; });
  recs.forEach(function (x) { kept.push([x.date, x.cat, x.dir, x.qty, x.kg, received, msgId]); });
  kept.sort(function (a, b) {
    return a[0] < b[0] ? -1 : a[0] > b[0] ? 1 : a[1] < b[1] ? -1 : a[1] > b[1] ? 1 : a[2] < b[2] ? -1 : a[2] > b[2] ? 1 : 0;
  });
  return kept;
}

/** 'yyyy-mm-dd' + n днів */
function movAddDay_(iso, n) {
  var d = new Date(Date.UTC(+iso.slice(0, 4), +iso.slice(5, 7) - 1, +iso.slice(8, 10) + n));
  return d.toISOString().slice(0, 10);
}

/**
 * Сирі рядки → таблиця по днях (нові зверху).
 * Кожен робочий день (Пн–Сб) від першого дня з даними до lastIso показано окремим рядком;
 * якщо за день файлу немає — рядок з позначкою «❌ файлу немає» і порожніми числами (не нулі).
 */
function movDays_(raw, lastIso) {
  var by = {};
  raw.forEach(function (r) {
    var d = by[r[0]] || (by[r[0]] = { dir: {}, catIn: {}, catOut: {}, kgIn: 0, kgOut: 0, inn: 0, out: 0, other: 0, src: '' });
    var dir = r[2], q = Number(r[3]) || 0, kg = Number(r[4]) || 0;
    d.dir[dir] = (d.dir[dir] || 0) + q;
    if (/^In( AP)?$/.test(dir)) { d.inn += q; d.kgIn += kg; d.catIn[r[1]] = (d.catIn[r[1]] || 0) + q; }
    else if (/^Out/.test(dir)) { d.out += q; d.kgOut += kg; d.catOut[r[1]] = (d.catOut[r[1]] || 0) + q; }
    else d.other += q;
    var s = r[5] instanceof Date ? Utilities.formatDate(r[5], 'Europe/Rome', 'yyyy-MM-dd HH:mm') : String(r[5] || '');
    if (s > d.src) d.src = s;
  });
  var head = ['Дата', 'День', 'Дані', 'Прийнято, шт (In + In AP)', 'Відвантажено, шт (Out + Out AP + Out2.0)',
    'Вага прийнято, т', 'Вага відвантажено, т'];
  MOV_DIRS.forEach(function (x) { head.push(x); });
  MOV_CATS.forEach(function (c) { head.push(c + ' прийнято'); head.push(c + ' відвантажено'); });
  var keys = Object.keys(by).sort();
  if (!keys.length) return { head: head, rows: [] };
  var last = lastIso && lastIso > keys[keys.length - 1] ? lastIso : keys[keys.length - 1];
  var all = [];
  for (var k = keys[0]; k <= last; k = movAddDay_(k, 1)) {
    var wd = new Date(Date.UTC(+k.slice(0, 4), +k.slice(5, 7) - 1, +k.slice(8, 10))).getUTCDay();
    if (by[k] || wd !== 0) all.push(k);
  }
  var rows = all.reverse().map(function (k) {
    var p = k.split('-'), dt = new Date(+p[0], +p[1] - 1, +p[2]);
    var wd = new Date(Date.UTC(+p[0], +p[1] - 1, +p[2])).getUTCDay();
    var d = by[k], n = head.length;
    if (!d) {
      var empty = [dt, MOV_GG[wd], '❌ файлу немає'];
      while (empty.length < n) empty.push('');
      return empty;
    }
    var src = d.src ? '✅ файл ' + d.src.slice(8, 10) + '.' + d.src.slice(5, 7) : '✅';
    var row = [dt, MOV_GG[wd], src, d.inn, d.out, Math.round(d.kgIn) / 1000, Math.round(d.kgOut) / 1000];
    MOV_DIRS.forEach(function (x) { row.push(d.dir[x] || 0); });
    MOV_CATS.forEach(function (c) { row.push(d.catIn[c] || 0); row.push(d.catOut[c] || 0); });
    return row;
  });
  return { head: head, rows: rows };
}

// ------------------------------------------------------------------ sheet I/O
function movParseStamp_(s) {
  var m = /^(\d{4})-(\d{2})-(\d{2}) (\d{2}):(\d{2})/.exec(String(s || ''));
  return m ? new Date(+m[1], +m[2] - 1, +m[3], +m[4], +m[5]) : String(s || '');
}

function movTab_(ss, name, head, hidden) {
  var sh = ss.getSheetByName(name);
  if (!sh) {
    sh = ss.insertSheet(name);
    sh.getRange(1, 1, 1, head.length).setValues([head]).setFontWeight('bold')
      .setBackground('#0f4c5c').setFontColor('#ffffff').setWrap(true);
    sh.setFrozenRows(1);
    if (hidden) sh.hideSheet();
  }
  return sh;
}

function movReadRaw_(sh) {
  var n = sh.getLastRow() - 1;
  if (n < 1) return [];
  return sh.getRange(2, 1, n, MOV_RAW_HEAD.length).getValues().map(function (r) {
    if (r[0] instanceof Date) r[0] = Utilities.formatDate(r[0], 'Europe/Rome', 'yyyy-MM-dd');
    return r;
  }).filter(function (r) { return r[0]; });
}

function movWrite_(ss, raw) {
  var shR = movTab_(ss, MOV_RAW, MOV_RAW_HEAD, true);
  var old = shR.getLastRow();
  if (old > 1) shR.getRange(2, 1, old - 1, MOV_RAW_HEAD.length).clearContent();
  if (raw.length) {
    // Дата як справжня дата (Рим), «Лист отримано» як дата-час — щоб «Стан джерел» міг брати MAX.
    shR.getRange(2, 1, raw.length, MOV_RAW_HEAD.length).setValues(raw.map(function (r) {
      var p = String(r[0]).split('-');
      var rec = r[5] instanceof Date ? r[5] : movParseStamp_(r[5]);
      return [new Date(+p[0], +p[1] - 1, +p[2]), r[1], r[2], Number(r[3]), Number(r[4]), rec, String(r[6])];
    }));
    shR.getRange(2, 1, raw.length, 1).setNumberFormat('dd.MM.yyyy');
    shR.getRange(2, 6, raw.length, 1).setNumberFormat('dd.MM.yyyy HH:mm');
  }
  movWriteDays_(ss, raw);
}

function movWriteDays_(ss, raw) {
  var y = new Date(); y.setDate(y.getDate() - 1);
  var t = movDays_(raw, Utilities.formatDate(y, 'Europe/Rome', 'yyyy-MM-dd'));
  var shD = movTab_(ss, MOV_DAYS, t.head, false);
  shD.getRange(1, 1, 1, t.head.length).setValues([t.head]);
  if (shD.getFilter()) shD.getFilter().remove();
  var oldD = shD.getLastRow();
  if (oldD > 1) shD.getRange(2, 1, oldD - 1, shD.getLastColumn()).clearContent();
  if (t.rows.length) {
    shD.getRange(2, 1, t.rows.length, t.head.length).setValues(t.rows);
    shD.getRange(2, 1, t.rows.length, 1).setNumberFormat('dd.MM.yyyy');
    shD.getRange(2, 4, t.rows.length, 2).setNumberFormat('#,##0');
    shD.getRange(2, 6, t.rows.length, 2).setNumberFormat('#,##0.0');
    shD.getRange(2, 8, t.rows.length, t.head.length - 7).setNumberFormat('#,##0');
  }
  shD.getRange(1, 1, Math.max(2, t.rows.length + 1), t.head.length).createFilter();
}

// ------------------------------------------------------------------ entry points
/** Тригер: шукає нові листи з movi03x0 і оновлює аркуші. */
function runMovimenti() {
  var lock = LockService.getScriptLock();
  if (!lock.tryLock(20000)) return;
  try {
    var props = PropertiesService.getScriptProperties();
    var last = Number(props.getProperty('movLastMs') || 0);
    var q = MOV_QUERY + (last ? ' after:' + Math.floor(last / 1000 - 3600) : '');
    var msgs = [];
    GmailApp.search(q, 0, 50).forEach(function (th) {
      th.getMessages().forEach(function (m) {
        var d = m.getDate().getTime();
        if (d > last) msgs.push({ m: m, d: d });
      });
    });
    if (!msgs.length) {
      // Раз на день перебудувати аркуш, щоб нові дні без файлу з'являлись як «❌ файлу немає».
      var today = Utilities.formatDate(new Date(), 'Europe/Rome', 'yyyy-MM-dd');
      if (props.getProperty('movDaysOn') !== today) {
        var ss0 = SpreadsheetApp.openById(MOV_SHEET_ID);
        movWriteDays_(ss0, movReadRaw_(movTab_(ss0, MOV_RAW, MOV_RAW_HEAD, true)));
        props.setProperty('movDaysOn', today);
      }
      return;
    }
    msgs.sort(function (a, b) { return a.d - b.d; });
    var ss = SpreadsheetApp.openById(MOV_SHEET_ID);
    var raw = movReadRaw_(movTab_(ss, MOV_RAW, MOV_RAW_HEAD, true));
    var maxD = last, changed = false;
    msgs.forEach(function (o) {
      o.m.getAttachments().forEach(function (a) {
        if (!/^movi03x0.*\.xlsx$/i.test(a.getName())) return;
        var recs = movParseXlsx_(a.copyBlob());
        if (!recs.length) return;
        raw = movMerge_(raw, recs, Utilities.formatDate(new Date(o.d), 'Europe/Rome', 'yyyy-MM-dd HH:mm'), o.m.getId());
        changed = true;
      });
      maxD = Math.max(maxD, o.d);
    });
    if (changed) movWrite_(ss, raw);
    props.setProperty('movLastMs', String(maxD));
  } finally {
    lock.releaseLock();
  }
}

/** Один раз: повний прохід по всіх листах з movi03x0 і тригер runMovimenti щогодини. */
function setupMovimenti() {
  PropertiesService.getScriptProperties().deleteProperty('movLastMs');
  runMovimenti();
  ScriptApp.getProjectTriggers().forEach(function (t) {
    if (t.getHandlerFunction() === 'runMovimenti') ScriptApp.deleteTrigger(t);
  });
  ScriptApp.newTrigger('runMovimenti').timeBased().everyHours(1).create();
}

/** Разове завантаження історії: files = [{id, rec:'yyyy-MM-dd HH:mm', recs:[[дата,кат,напрям,шт,кг],...]}] у хронологічному порядку. */
function movImportFiles_(files) {
  var ss = SpreadsheetApp.openById(MOV_SHEET_ID);
  var raw = movReadRaw_(movTab_(ss, MOV_RAW, MOV_RAW_HEAD, true));
  files.forEach(function (f) {
    raw = movMerge_(raw, f.recs.map(function (r) { return { date: r[0], cat: r[1], dir: r[2], qty: r[3], kg: r[4] }; }), f.rec, 'zimbra:' + f.id);
  });
  movWrite_(ss, raw);
  return raw.length;
}

/** Перерахувати аркуш по днях (без нових листів) — щоранку, щоб з'являлись рядки «файлу немає». */
function movRefreshDays() {
  var ss = SpreadsheetApp.openById(MOV_SHEET_ID);
  movWriteDays_(ss, movReadRaw_(movTab_(ss, MOV_RAW, MOV_RAW_HEAD, true)));
}

if (typeof module !== 'undefined') module.exports = { movReadSheet_: movReadSheet_, movParseRows_: movParseRows_, movMerge_: movMerge_, movDays_: movDays_ };
