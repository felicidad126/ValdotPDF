// Small helpers for the main process, kept free of Electron so the tests can load them.

// A name Windows accepts as a file name, ending in .pdf.
function safeFileName(name) {
  let s = String(name ?? '').replace(/[<>:"/\\|?*\x00-\x1f]/g, '_').trim().replace(/\.pdf$/i, '').replace(/[. ]+$/, '');
  s = s.slice(0, 150).replace(/[. ]+$/, '') || 'document';
  if (/^(con|prn|aux|nul|com\d|lpt\d)$/i.test(s)) s = '_' + s;
  return s + '.pdf';
}

// true when version a ("v1.3.0", "1.3.0") is newer than b ("1.2.1")
function isNewer(a, b) {
  const parts = v => String(v).trim().replace(/^v/i, '').split('-')[0].split('.').map(n => parseInt(n, 10) || 0);
  const pa = parts(a), pb = parts(b);
  for (let i = 0; i < 3; i++) if ((pa[i] || 0) !== (pb[i] || 0)) return (pa[i] || 0) > (pb[i] || 0);
  return false;
}

module.exports = { safeFileName, isNewer };
