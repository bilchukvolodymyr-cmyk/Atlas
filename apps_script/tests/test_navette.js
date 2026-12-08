// node apps_script/tests/test_navette.js — parser vs plans 04.12 and 07.12 (checked against the pictures)
const fs = require('fs'), path = require('path'), assert = require('assert');
const { parseNavOcr_ } = require('../Navette.gs');
const read = f => fs.readFileSync(path.join(__dirname, f), 'utf8');
function check(file, day, exp) {
  const r = parseNavOcr_(read(file), new Date(2026, 11, day));
  assert.deepStrictEqual(r.problems, []);
  assert.strictEqual(r.rows.length, exp.length);
  r.rows.forEach((row, i) => {
    const [d, t, polo, vett, giri] = exp[i];
    assert.deepStrictEqual([row[0], row[1], row[3], row[5], row[6]], [d, t, polo, vett, giri], file + ' row ' + (i + 1));
  });
}
check('navette_ocr_0412.txt', 4, [
  ['04.12.2026', '16:30', 'POLO1', 'TRANSVIT', '6565 / 6149'],
  ['04.12.2026', '18:30', 'POLO1', 'GRENDI', '6177 / 6177_61 / 5400'],
  ['04.12.2026', '18:30', 'POLO2', 'GASTIN', '7168 / 6171'],
  ['04.12.2026', '18:30', 'POLO1', 'TRANSVIT', '6149 / 6149_61 / 5149 / 7149 / 9149 / 6500'],
  ['04.12.2026', '20:00', 'POLO2', 'ECOTRASPORTI', '6159 / 8159'],
  ['04.12.2026', '21:00', 'POLO2', 'BRIVIO', '7162 / 7261 / 6170'],
  ['04.12.2026', '21:00', 'POLO1', 'VELLA', '7168 / 6800 / 6801 / 6171 / 6171_61'],
  ['04.12.2026', '21:30', 'POLO2', 'BRIVIO', '6133 / 6211 / 8000'],
  ['04.12.2026', '22:00', 'POLO2', 'BRIVIO', '6200 / 6300 / 6133 / 6133_61 / 8301 / 9301'],
  ['04.12.2026', '23:00', 'POLO1', 'VELLA', '7050 / 1901 / 1902 / 1800 / 1804 / 1870 / 6161_61 / 4600 / 6184_61 / 1700 / 1701 / 1702 / 6138_61 / 6000 / 6003 / 6010 / 6080 / 5992 / 6167_61 / 7000 / 7001 / 7002 / 7003 / 7020 / 7010'],
  ['04.12.2026', '23:30', 'POLO1', 'ROBUSTELLI', '8210 / 8211 / 8212'],
  ['05.12.2026', '00:00', 'POLO1', 'BRIVIO', '6175 / 6114 / 8114'],
  ['05.12.2026', '03:00', 'POLO2', 'VELLA', '6565 / 6149'],
  ['05.12.2026', '06:00', 'POLO2', 'VELLA', '6136 / 6136_61 / 6710 / 7721 / 7730']]);
check('navette_ocr_0712.txt', 7, [
  ['07.12.2026', '16:30', 'POLO1', 'TRANSVIT', '6565 / 6149'],
  ['07.12.2026', '17:00', 'POLO1', 'GRENDI', '6177 / 6177_61 / 5400'],
  ['07.12.2026', '18:30', 'POLO2', 'GASTIN', '7168 / 6171'],
  ['07.12.2026', '18:30', 'POLO2', 'TRANSVIT', '6149 / 6149_61 / 5149 / 7149 / 9149 / 6500'],
  ['07.12.2026', '19:00', 'POLO2', 'BRIVIO', '7162 / 7261 / 6170'],
  ['07.12.2026', '20:00', 'POLO1', 'ECOTRASPORTI', '6159 / 8159'],
  ['07.12.2026', '21:00', 'POLO1', 'VELLA', '7168 / 6800 / 6801 / 6171 / 6171_61'],
  ['07.12.2026', '21:00', 'POLO1', 'VELLA', '7050 / 7000 / 7001 / 7002 / 7003 / 4600 / 6184_61 / 7010 / 7020'],
  ['07.12.2026', '21:30', 'POLO2', 'BRIVIO', '6133 / 6211 / 8000'],
  ['07.12.2026', '22:00', 'POLO2', 'BRIVIO', '6200 / 6300 / 6133 / 6133_61 / 8301 / 9301'],
  ['07.12.2026', '23:00', 'POLO2', 'VELLA', '7050 / 1901 / 1902 / 1800 / 1804 / 1870 / 6161_61 / 1700 / 1701 / 1702 / 6138_61 / 6000 / 6003 / 6010 / 6080 / 5992 / 6167_61'],
  ['07.12.2026', '23:30', 'POLO1', 'ROBUSTELLI', '8210 / 8211 / 8212'],
  ['08.12.2026', '00:00', 'POLO1', 'BRIVIO', '6175 / 6114 / 8114'],
  ['08.12.2026', '03:00', 'POLO2', 'VELLA', '6565 / 6149'],
  ['08.12.2026', '06:00', 'POLO2', 'VELLA', '6136 / 6136_61 / 6710 / 7721 / 7730']]);
// broken OCR (a time lost) must refuse to write
const broken = read('navette_ocr_0712.txt').replace('\n20:00', '\n');
assert.ok(parseNavOcr_(broken, new Date(2026, 11, 7)).problems.length > 0);
console.log('OK navette parser');
