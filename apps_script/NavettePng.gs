/**
 * Atlas — PNG → сірий PNG у чистому JS (для OCR плану навет).
 * Кольоровий фон клітинок плану (жовтий/зелений/червоний текст) псує OCR Google Drive:
 * на сірій картинці рядки й числа giro розпізнаються значно точніше (перевірено 04.12 і 07.12).
 * Підтримка: 8 біт, без interlace, типи кольору 0/2/3/4/6. Стиснення на виході — stored deflate.
 */

// ---- inflate (RFC 1951), compact
function navInflate_(src) {
  var pos = 0, bitBuf = 0, bitCnt = 0, out = [], LEN_BASE = [3, 4, 5, 6, 7, 8, 9, 10, 11, 13, 15, 17, 19, 23, 27, 31, 35, 43, 51, 59, 67, 83, 99, 115, 131, 163, 195, 227, 258],
    LEN_EXTRA = [0, 0, 0, 0, 0, 0, 0, 0, 1, 1, 1, 1, 2, 2, 2, 2, 3, 3, 3, 3, 4, 4, 4, 4, 5, 5, 5, 5, 0],
    DIST_BASE = [1, 2, 3, 4, 5, 7, 9, 13, 17, 25, 33, 49, 65, 97, 129, 193, 257, 385, 513, 769, 1025, 1537, 2049, 3073, 4097, 6145, 8193, 12289, 16385, 24577],
    DIST_EXTRA = [0, 0, 0, 0, 1, 1, 2, 2, 3, 3, 4, 4, 5, 5, 6, 6, 7, 7, 8, 8, 9, 9, 10, 10, 11, 11, 12, 12, 13, 13],
    CL_ORDER = [16, 17, 18, 0, 8, 7, 9, 6, 10, 5, 11, 4, 12, 3, 13, 2, 14, 1, 15];
  function bits(n) {
    while (bitCnt < n) { if (pos >= src.length) throw new Error('inflate: кінець даних'); bitBuf |= (src[pos++] & 255) << bitCnt; bitCnt += 8; }
    var v = bitBuf & ((1 << n) - 1); bitBuf >>>= n; bitCnt -= n; return v;
  }
  function build(lengths) {
    var counts = [], offs = [], symbols = [], i, max = 0;
    for (i = 0; i <= 15; i++) counts[i] = 0;
    for (i = 0; i < lengths.length; i++) { counts[lengths[i]]++; if (lengths[i] > max) max = lengths[i]; }
    counts[0] = 0; offs[1] = 0;
    for (i = 1; i < 15; i++) offs[i + 1] = offs[i] + counts[i];
    for (i = 0; i < lengths.length; i++) if (lengths[i]) symbols[offs[lengths[i]]++] = i;
    return { counts: counts, symbols: symbols };
  }
  function decode(h) {
    var code = 0, first = 0, index = 0;
    for (var len = 1; len <= 15; len++) {
      code |= bits(1); var c = h.counts[len];
      if (code - c < first) return h.symbols[index + (code - first)];
      index += c; first += c; first <<= 1; code <<= 1;
    }
    throw new Error('inflate: поганий код');
  }
  var fixedL, fixedD;
  (function () {
    var l = [], i; for (i = 0; i < 144; i++) l[i] = 8; for (; i < 256; i++) l[i] = 9; for (; i < 280; i++) l[i] = 7; for (; i < 288; i++) l[i] = 8;
    fixedL = build(l); var d = []; for (i = 0; i < 30; i++) d[i] = 5; fixedD = build(d);
  })();
  var last;
  do {
    last = bits(1); var type = bits(2);
    if (type === 0) {
      bitBuf = 0; bitCnt = 0;
      var len = (src[pos] & 255) | ((src[pos + 1] & 255) << 8); pos += 4;
      for (var k = 0; k < len; k++) out.push(src[pos++] & 255);
    } else {
      var lt, dt;
      if (type === 1) { lt = fixedL; dt = fixedD; }
      else if (type === 2) {
        var hlit = bits(5) + 257, hdist = bits(5) + 1, hclen = bits(4) + 4, cl = [], j;
        for (j = 0; j < 19; j++) cl[j] = 0;
        for (j = 0; j < hclen; j++) cl[CL_ORDER[j]] = bits(3);
        var ch = build(cl), lens = [];
        while (lens.length < hlit + hdist) {
          var sym = decode(ch);
          if (sym < 16) lens.push(sym);
          else if (sym === 16) { var p = lens[lens.length - 1], r = 3 + bits(2); while (r--) lens.push(p); }
          else if (sym === 17) { var z = 3 + bits(3); while (z--) lens.push(0); }
          else { var z2 = 11 + bits(7); while (z2--) lens.push(0); }
        }
        lt = build(lens.slice(0, hlit)); dt = build(lens.slice(hlit));
      } else throw new Error('inflate: тип блоку 3');
      for (;;) {
        var s = decode(lt);
        if (s < 256) out.push(s);
        else if (s === 256) break;
        else {
          s -= 257; var L = LEN_BASE[s] + bits(LEN_EXTRA[s]); var ds = decode(dt); var D = DIST_BASE[ds] + bits(DIST_EXTRA[ds]);
          var st = out.length - D; for (var q = 0; q < L; q++) out.push(out[st + q]);
        }
      }
    }
  } while (!last);
  return out;
}

function navCrc32_(arr, from, to) {
  var c, crc = -1, t = navCrc32_.t;
  if (!t) { t = navCrc32_.t = []; for (var n = 0; n < 256; n++) { c = n; for (var k = 0; k < 8; k++) c = c & 1 ? 0xEDB88320 ^ (c >>> 1) : c >>> 1; t[n] = c >>> 0; } }
  for (var i = from; i < to; i++) crc = t[(crc ^ arr[i]) & 255] ^ (crc >>> 8);
  return (crc ^ -1) >>> 0;
}

/** bytes (array of signed/unsigned) of a PNG → bytes of an 8-bit grayscale PNG. */
function navPngToGray_(b) {
  var u = function (i) { return b[i] & 255; }, u32 = function (i) { return ((u(i) << 24) | (u(i + 1) << 16) | (u(i + 2) << 8) | u(i + 3)) >>> 0; };
  if (u(0) !== 137 || u(1) !== 80) throw new Error('не PNG');
  var p = 8, w, h, depth, ctype, inter, idat = [], pal = [];
  while (p < b.length) {
    var len = u32(p), typ = String.fromCharCode(u(p + 4), u(p + 5), u(p + 6), u(p + 7)), d = p + 8;
    if (typ === 'IHDR') { w = u32(d); h = u32(d + 4); depth = u(d + 8); ctype = u(d + 9); inter = u(d + 12); }
    else if (typ === 'PLTE') { for (var i = 0; i < len; i++) pal.push(u(d + i)); }
    else if (typ === 'IDAT') { for (var j = 0; j < len; j++) idat.push(b[d + j]); }
    else if (typ === 'IEND') break;
    p = d + len + 4;
  }
  if (depth !== 8 || inter) throw new Error('PNG: підтримується лише 8 біт без interlace');
  var bpp = { 0: 1, 2: 3, 3: 1, 4: 2, 6: 4 }[ctype];
  if (!bpp) throw new Error('PNG: тип кольору ' + ctype);
  var raw = navInflate_(idat.slice(2)), stride = w * bpp, prev = new Array(stride), cur = new Array(stride), gray = [];
  for (var x0 = 0; x0 < stride; x0++) prev[x0] = 0;
  var o = 0;
  for (var y = 0; y < h; y++) {
    var f = raw[o++];
    for (var x = 0; x < stride; x++) {
      var a = x >= bpp ? cur[x - bpp] : 0, up = prev[x], c = x >= bpp ? prev[x - bpp] : 0, v = raw[o++], r;
      if (f === 0) r = v; else if (f === 1) r = v + a; else if (f === 2) r = v + up; else if (f === 3) r = v + ((a + up) >> 1);
      else { var pp = a + up - c, pa = Math.abs(pp - a), pb = Math.abs(pp - up), pc = Math.abs(pp - c); r = v + (pa <= pb && pa <= pc ? a : pb <= pc ? up : c); }
      cur[x] = r & 255;
    }
    gray.push(0);
    for (var px = 0; px < w; px++) {
      var R, G, B, A = 255, k = px * bpp;
      if (ctype === 0 || ctype === 4) { R = G = B = cur[k]; if (ctype === 4) A = cur[k + 1]; }
      else if (ctype === 3) { R = pal[cur[k] * 3]; G = pal[cur[k] * 3 + 1]; B = pal[cur[k] * 3 + 2]; }
      else { R = cur[k]; G = cur[k + 1]; B = cur[k + 2]; if (ctype === 6) A = cur[k + 3]; }
      var L = (R * 299 + G * 587 + B * 114) / 1000;
      // alpha ignored on purpose: Outlook plan pictures carry alpha=0 on real pixels (like PIL convert('L'))
      gray.push(Math.round(L) & 255);
    }
    var t = prev; prev = cur; cur = t;
  }
  // zlib stream with stored blocks
  var z = [0x78, 0x01], s1 = 1, s2 = 0;
  for (var q = 0; q < gray.length; q += 65535) {
    var n = Math.min(65535, gray.length - q);
    z.push(q + n >= gray.length ? 1 : 0, n & 255, n >> 8, ~n & 255, (~n >> 8) & 255);
    for (var e = 0; e < n; e++) z.push(gray[q + e]);
  }
  for (var g = 0; g < gray.length; g++) { s1 = (s1 + gray[g]) % 65521; s2 = (s2 + s1) % 65521; }
  var ad = ((s2 << 16) | s1) >>> 0; z.push(ad >>> 24, (ad >>> 16) & 255, (ad >>> 8) & 255, ad & 255);
  var outB = [137, 80, 78, 71, 13, 10, 26, 10];
  function chunk(type, data) {
    var l = data.length, st = outB.length;
    outB.push(l >>> 24, (l >>> 16) & 255, (l >>> 8) & 255, l & 255);
    for (var i2 = 0; i2 < 4; i2++) outB.push(type.charCodeAt(i2));
    for (var i3 = 0; i3 < l; i3++) outB.push(data[i3]);
    var crc = navCrc32_(outB, st + 4, outB.length);
    outB.push(crc >>> 24, (crc >>> 16) & 255, (crc >>> 8) & 255, crc & 255);
  }
  chunk('IHDR', [w >>> 24, (w >>> 16) & 255, (w >>> 8) & 255, w & 255, h >>> 24, (h >>> 16) & 255, (h >>> 8) & 255, h & 255, 8, 0, 0, 0, 0]);
  chunk('IDAT', z);
  chunk('IEND', []);
  return outB;
}

if (typeof module !== 'undefined') module.exports = { navPngToGray_: navPngToGray_, navInflate_: navInflate_ };
