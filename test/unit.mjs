// Checks the main-process helpers in util.js. Run with: npm test
import { createRequire } from 'module';
const require = createRequire(import.meta.url);
const { safeFileName, isNewer } = require('../util.js');

let ok = true;
const report = (name, pass, got) => { console.log(`${pass ? 'PASS' : 'FAIL'}  ${name}${pass ? '' : `  (got ${JSON.stringify(got)})`}`); ok = ok && pass; };
const eq = (name, got, want) => report(name, got === want, got);

eq('file name: plain name gets .pdf', safeFileName('Invoice 12-edited.pdf'), 'Invoice 12-edited.pdf');
eq('file name: characters Windows forbids are replaced', safeFileName('Q1: costs/plan? <v2>|"x"*-edited.pdf'), 'Q1_ costs_plan_ _v2___x__-edited.pdf');
eq('file name: no folder can be reached through the name', safeFileName('..\\..\\Windows\\evil.pdf'), '.._.._Windows_evil.pdf');
eq('file name: trailing dots and spaces dropped', safeFileName('report. . .pdf'), 'report.pdf');
eq('file name: reserved device name made safe', safeFileName('CON.pdf'), '_CON.pdf');
eq('file name: empty becomes "document"', safeFileName(''), 'document.pdf');
eq('file name: not a string', safeFileName(undefined), 'document.pdf');
report('file name: very long names are shortened', safeFileName('x'.repeat(500)).length === 154, safeFileName('x'.repeat(500)).length);

report('version: higher patch is newer', isNewer('v1.2.2', '1.2.1'));
report('version: higher minor beats higher patch', isNewer('1.3.0', '1.2.9'));
report('version: 1.10 is newer than 1.9', isNewer('1.10.0', '1.9.0'));
report('version: same version is not newer', !isNewer('v1.2.1', '1.2.1'));
report('version: older is not newer', !isNewer('1.1.9', '1.2.1'));
report('version: junk tag is not newer', !isNewer('nightly', '1.2.1'));

console.log(ok ? 'PASS' : 'FAIL');
process.exit(ok ? 0 : 1);
