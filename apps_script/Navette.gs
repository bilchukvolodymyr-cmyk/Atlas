/**
 * Atlas — план навет (PIANO NAVETTE) без Claude.
 *
 * Кожні 30 хв (Пн–Сб, 11:00–19:59) шукає найновіший лист «PIANO NAVETTE DD/MM» від Марроне/Пінья
 * за 4 дні (догрузка пропущеного), бере вбудовану картинку-таблицю, розпізнає текст безкоштовним
 * OCR Google Drive (тимчасовий Google Doc, одразу видаляється), розбирає рядки і переписує
 * аркуш «Navette сьогодні». Пошта лише читається. Лист, уже записаний, повторно не обробляється.
 *
 * Надійність OCR: час виїзду, giro, перевізник, Polo — перевіряються підрахунком (кількість має
 * збігатися з кількістю навет). Якщо не збігається — аркуш НЕ змінюється, у J1 пишеться попередження.
 * «Як вантажити» і назва навети — найкраще зусилля; нерозпізнане лишається порожнім.
 */

var NAV_QUERY = 'subject:"PIANO NAVETTE" (from:michele.marrone@fintyre.it OR from:ugo.pigna@fintyre.it) newer_than:4d';
var NAV_TAB = 'Navette сьогодні';
var NAV_PROP = 'navLastMsgId';
var NAV_SHEET_ID = '1hrlOUY8juI88KrX3odeA3lydVJgI1Vm2BZbIwdG77wE';

// ------------------------------------------------------------------ parsing (pure, tested in node)

var NAV_RX = {
  time: /^\s*(\d{1,2}):(\d{2})\s*$/,
  date: /(\d{2})\/(\d{2})\/(\d{4})/,
  giro: /\bGIRO\b/,
  seq: /CARICO\s+POLO\s*\d/g,
  polo: /POLO([123])(?![\d.])/g,
  // OCR often spoils SFUSO (SPUSO, SPUGO, SRUSO, SKUSO, SUNO) — accept S + 2..4 letters + O
  mod: /^\s*(CESTE\s*\+\s*S[A-Z]{2,4}O|CESTE|S[A-Z]{2,4}O)\s*$/,
  giroList: /^[\s\d_\/+\-.]+$/
};
// Carriers seen in plans (Dec 2026). Unknown carrier → fallback to the line next to GIRO.
var NAV_VETTORI = ['TRANSVIT', 'GRENDI', 'GASTIN', 'BRIVIO', 'ECOTRASPORTI', 'VELLA', 'ROBUSTELLI'];
var NAV_NOT_VETTORE = /^(CESTE|SFUSO|POLO\d?|DATA|TRATTA|CARICO|SEQUENZA|VETTORE|USCITA|TGT ORA|=|1\.?)$/;

function navClean_(s) { return String(s).replace(/[|]/g, ' ').replace(/\s+/g, ' ').trim(); }

/** Giro numbers from a GIRO cell text: «GIRO 7050+ 1901/1902 + 6161_61» → «7050 / 1901 / 1902 / 6161_61». */
function navGiri_(s) {
  var out = [], seen = {};
  (String(s).replace(/(\d)\._/g, '$1_').match(/\b\d{4}(?:_\d{2})?\b/g) || []).forEach(function (g) {
    if (!seen[g]) { seen[g] = 1; out.push(g); }
  });
  return out.join(' / ');
}

function navMod_(s) { return /S[A-Z]{2,4}O$/.test(s) ? (/CESTE/.test(s) ? 'CESTE + SFUSO' : 'SFUSO') : 'CESTE'; }

function navIsTrattaCandidate_(l) {
  var t = navClean_(l);
  if (!t || NAV_RX.time.test(t) || NAV_RX.giro.test(t) || /CARICO\s+POLO/.test(t) || NAV_RX.mod.test(t)) return false;
  if (/^POLO\d$/.test(t) || /^1\.?$/.test(t) || NAV_RX.date.test(t) || NAV_RX.giroList.test(t)) return false;
  if (/^(DATA|TRATTA|CARICO|SEQUENZA|VETTORE|USCITA|TGT ORA|GIRO\+G:H|MODALIT|POLO CHIUSURA|# POLI)/i.test(t)) return false;
  return true;
}

/**
 * OCR text of the plan picture → {rows: [...], problems: [...]}.
 * planDate: Date of the plan (DD/MM from the subject). Rows: [date dd.MM.yyyy, HH:MM, tratta, polo, mod, vettore, giri, seq].
 */
function parseNavOcr_(text, planDate) {
  var lines = String(text).replace(/\r/g, '').split('\n').map(function (l) { return l.replace(/\\(.)/g, '$1'); })
    .filter(function (l) { return navClean_(l) !== ''; });
  var times = [], giri = [], dates = [], seqs = [], polos = [], vetts = [], mods = [];
  lines.forEach(function (l, i) {
    var t = navClean_(l), m;
    if ((m = NAV_RX.time.exec(t))) times.push({ i: i, v: ('0' + m[1]).slice(-2) + ':' + m[2] });
    if (NAV_RX.giro.test(t)) {
      var k = t.search(NAV_RX.giro), body = t.slice(k);
      // continuation lines that hold only giro numbers (long cells wrap)
      for (var j = i + 1; j < lines.length && j <= i + 3; j++) {
        var n = navClean_(lines[j]);
        if (NAV_RX.giroList.test(n) && /\d{4}/.test(n) && !NAV_RX.time.test(n) && !NAV_RX.date.test(n)) body += ' ' + n;
        else if (!NAV_RX.time.test(n)) break;
      }
      giri.push({ i: i, prefix: navClean_(t.slice(0, k)), body: body, v: navGiri_(body) });
    } else if (giri.length && NAV_RX.giroList.test(t) && /\d{4}/.test(t) && /[\/+]/.test(t) && !NAV_RX.date.test(t)) {
      // wrapped giro cell that OCR put elsewhere: belongs to the latest GIRO
      var g0 = giri[giri.length - 1];
      if (g0.body.indexOf(t) < 0) { g0.body += ' ' + t; g0.v = navGiri_(g0.body); }
    }
    if (NAV_VETTORI.indexOf(t) >= 0 || (NAV_RX.giro.test(t) && NAV_VETTORI.indexOf(navClean_(t.slice(0, t.search(NAV_RX.giro)))) >= 0))
      vetts.push({ i: i, v: NAV_RX.giro.test(t) ? navClean_(t.slice(0, t.search(NAV_RX.giro))) : t });
    if ((m = NAV_RX.mod.exec(t.replace(/[.:,;]/g, '')))) mods.push({ i: i, v: navMod_(m[1]) });
    if (NAV_RX.date.test(t)) dates.push({ i: i, rest: navClean_(t.replace(NAV_RX.date, '')) });
    var sm, sx = new RegExp(NAV_RX.seq.source, 'g'), starts = [];
    while ((sm = sx.exec(t))) starts.push(sm.index);
    starts.forEach(function (s, q) {
      var piece = t.slice(s, q + 1 < starts.length ? starts[q + 1] : t.length);
      seqs.push({ i: i, v: navClean_(piece.replace(/\bPOLO[123]\b/g, ' ').replace(/^CARICO\s+POLO\s*\d\.?\s*[-–—.]*\s*/, '')) });
    });
    var pm, px = new RegExp(NAV_RX.polo.source, 'g');
    while ((pm = px.exec(t))) polos.push({ i: i, v: 'POLO' + pm[1] });
  });

  var n = times.length, problems = [];
  [['дат', dates], ['giro', giri], ['Polo', polos], ['«Sequenza»', seqs]].forEach(function (p) {
    if (p[1].length !== n) problems.push('часів виїзду ' + n + ', а ' + p[0] + ' ' + p[1].length);
  });
  if (!n) problems.push('не знайдено жодного часу виїзду');
  if (problems.length) return { rows: [], problems: problems };

  // departures must go forward in time (after 23:xx come night hours of the next day)
  var prevMin = -1, wrapped = false, rows = [];
  for (var r = 0; r < n; r++) {
    var hm = times[r].v.split(':'), mins = +hm[0] * 60 + +hm[1];
    if (mins < prevMin) {
      if (!wrapped && mins < 8 * 60) wrapped = true;
      else problems.push('час ' + times[r].v + ' йде раніше за попередній');
    }
    prevMin = mins;
    var d = new Date(planDate.getFullYear(), planDate.getMonth(), planDate.getDate() + (+hm[0] < 8 ? 1 : 0));
    var day = ('0' + d.getDate()).slice(-2) + '.' + ('0' + (d.getMonth() + 1)).slice(-2) + '.' + d.getFullYear();

    // window of lines that belong to this row's giro cell
    var lo = r ? giri[r - 1].i + 1 : 0, hi = giri[r].i;
    var vett = vetts.length === n ? vetts[r].v : giri[r].prefix;
    if (!vett) {
      for (var w = hi - 1; w >= lo; w--) {
        var c = navClean_(lines[w]);
        if (/^[A-Z][A-Z .&'-]{2,25}$/.test(c) && !NAV_NOT_VETTORE.test(c) && !NAV_RX.mod.test(c)) { vett = c; break; }
      }
    }
    var mod = mods.length === n ? mods[r].v : '';
    if (mods.length !== n) for (var w2 = Math.max(lo, seqs[r].i); w2 < hi; w2++) {
      var mm = NAV_RX.mod.exec(navClean_(lines[w2]).replace(/[.:,;]/g, ''));
      if (mm) { mod = navMod_(mm[1]); break; }
    }
    // tratta: text after the date; else the line before/after the date line
    var di = dates[r].i, rest = dates[r].rest, before = di > 0 ? lines[di - 1] : '', after = lines[di + 1] || '';
    var tratta = rest;
    if (rest && /^(ORE|\(|H\s)/.test(rest) && navIsTrattaCandidate_(before)) tratta = navClean_(before) + ' ' + rest;
    else if (!rest) {
      // a line starting with «(» is the tail of the previous row's tratta, e.g. «(PARTENZA ORE 16:30)»
      var okB = navIsTrattaCandidate_(before) && !/^\(/.test(navClean_(before));
      tratta = okB ? navClean_(before) : navIsTrattaCandidate_(after) ? navClean_(after) : '';
    }

    var note = [];
    if (!giri[r].v) note.push('giro');
    if (!vett) note.push('перевізник');
    if (!tratta) note.push('навета');
    rows.push([day, times[r].v, tratta, polos[r].v, mod, vett, giri[r].v,
      seqs[r].v + (note.length ? ' (перевірити: ' + note.join(', ') + ')' : '')]);
  }
  return { rows: rows, problems: problems };
}

// ------------------------------------------------------------------ Google side

/** Plan date from subject «PIANO NAVETTE 07/12» (year from the mail date). */
function navPlanDate_(subject, mailDate) {
  var m = /(\d{1,2})\/(\d{1,2})/.exec(subject || '');
  if (!m) return new Date(mailDate.getFullYear(), mailDate.getMonth(), mailDate.getDate());
  var y = mailDate.getFullYear();
  if (+m[2] === 12 && mailDate.getMonth() === 0) y--;
  return new Date(y, +m[2] - 1, +m[1]);
}

function navOcr_(blob) {
  // grey picture: coloured cells make Drive OCR mix up rows and digits (tested 04.12 / 07.12)
  if (/png/i.test(blob.getContentType())) {
    var g = navPngToGray_(blob.getBytes()).map(function (v) { return v > 127 ? v - 256 : v; });
    blob = Utilities.newBlob(g, 'image/png', 'navette-gray.png');
  }
  var file = Drive.Files.create({ name: 'atlas-ocr-navette-tmp', mimeType: MimeType.GOOGLE_DOCS }, blob, { ocrLanguage: 'it' });
  try {
    return DocumentApp.openById(file.id).getBody().getText();
  } finally {
    try { Drive.Files.remove(file.id); } catch (e) { DriveApp.getFileById(file.id).setTrashed(true); }
  }
}

/** Biggest inline/attached image of the mail = the plan (the small one is the signature). */
function navPicture_(msg) {
  var imgs = msg.getAttachments({ includeInlineImages: true, includeAttachments: true })
    .filter(function (a) { return /^image\//.test(a.getContentType()); });
  imgs.sort(function (a, b) { return b.getSize() - a.getSize(); });
  return imgs.length ? imgs[0] : null;
}

function navLatestMessage_() {
  var best = null;
  GmailApp.search(NAV_QUERY, 0, 10).forEach(function (th) {
    th.getMessages().forEach(function (m) {
      if (!/PIANO NAVETTE/i.test(m.getSubject())) return;
      if (!/(marrone|pigna)@fintyre\.it/i.test(m.getFrom())) return;
      if (!best || m.getDate() > best.getDate()) best = m;
    });
  });
  return best;
}

/** Trigger entry. force=true re-reads even an already processed mail. */
function runNavette(force) {
  var now = new Date(), dow = now.getDay(), h = now.getHours();
  if (force !== true && (dow === 0 || h < 11 || h > 19)) return 'поза годинами';
  var props = PropertiesService.getScriptProperties();
  var msg = navLatestMessage_();
  if (!msg) return 'листа нема';
  if (force !== true && props.getProperty(NAV_PROP) === msg.getId()) return 'вже записано';
  var res = navWriteFromMessage_(msg);
  if (res.ok) props.setProperty(NAV_PROP, msg.getId());
  return res.text;
}

function navWriteFromMessage_(msg) {
  var ss = SpreadsheetApp.openById(NAV_SHEET_ID), sh = ss.getSheetByName(NAV_TAB);
  var planDate = navPlanDate_(msg.getSubject(), msg.getDate());
  var dd = Utilities.formatDate(planDate, 'Europe/Rome', 'dd/MM');
  var sender = /marrone/i.test(msg.getFrom()) ? 'Michele Marrone' : /pigna/i.test(msg.getFrom()) ? 'Ugo Pigna' : msg.getFrom();
  // never replace a newer plan with an older one
  var cur = sh.getLastRow() >= 2 ? String(sh.getRange(2, 9).getDisplayValue()) : '';
  var cm = /PIANO NAVETTE (\d{2})\/(\d{2})/.exec(cur);
  if (cm) {
    var curDate = new Date(planDate.getFullYear() - (+cm[2] === 12 && planDate.getMonth() === 0 ? 1 : 0), +cm[2] - 1, +cm[1]);
    if (curDate > planDate) return { ok: true, text: 'в аркуші новіший план (' + cm[1] + '/' + cm[2] + ')' };
  }
  var pic = navPicture_(msg);
  if (!pic) return navWarn_(sh, 'PIANO NAVETTE ' + dd + ': у листі нема картинки плану');
  var parsed = parseNavOcr_(navOcr_(pic.copyBlob()), planDate);
  if (parsed.problems.length) return navWarn_(sh, 'PIANO NAVETTE ' + dd + ' не записано (OCR): ' + parsed.problems.join('; ') + ' — дивись лист');
  var src = 'PIANO NAVETTE ' + dd + ' (' + sender + ')';
  var rows = parsed.rows.map(function (r) { return r.concat([src]); });
  sh.getRange('A2:I200').clearContent();
  sh.getRange(2, 1, rows.length, 9).setNumberFormat('@').setValues(rows);
  sh.getRange('J1').setValue('OCR ' + Utilities.formatDate(new Date(), 'Europe/Rome', 'dd.MM HH:mm') + ': ' + src + ', навет ' + rows.length);
  SpreadsheetApp.flush();
  return { ok: true, text: src + ': записано ' + rows.length + ' навет' };
}

function navWarn_(sh, text) {
  sh.getRange('J1').setValue('⚠️ ' + text);
  return { ok: false, text: text };
}

/** Run once from the editor: creates the 30-min trigger (idempotent). */
function setupNavette() {
  var has = ScriptApp.getProjectTriggers().some(function (t) { return t.getHandlerFunction() === 'runNavette'; });
  if (!has) ScriptApp.newTrigger('runNavette').timeBased().everyMinutes(30).create();
  return runNavette(true);
}

/** Test from the editor without writing: OCR + parse of the newest plan, result in the log. */
function testNavette() {
  var msg = navLatestMessage_();
  if (!msg) return Logger.log('листа нема');
  var r = parseNavOcr_(navOcr_(navPicture_(msg).copyBlob()), navPlanDate_(msg.getSubject(), msg.getDate()));
  Logger.log(msg.getSubject() + '\n' + JSON.stringify(r, null, 1));
}

if (typeof module !== 'undefined') module.exports = { parseNavOcr_: parseNavOcr_, navGiri_: navGiri_, navPlanDate_: navPlanDate_ };
