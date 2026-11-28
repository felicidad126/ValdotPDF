// Puts the ValdotPDF icon and name into the app's .exe, then signs it if a certificate is set.
// electron-builder normally does both itself, but that step is switched off
// (signAndEditExecutable) because its tools can't be unpacked on Windows without Developer Mode.
//
// Signing: set CSC_LINK (path to a .pfx code-signing certificate) and CSC_KEY_PASSWORD before
// `npm run dist`. This signs ValdotPDF.exe here; electron-builder signs the installer and
// uninstaller with the same certificate. Without them the build is unsigned, as before.
const path = require('path');
const fs = require('fs');
const os = require('os');
const { execFileSync } = require('child_process');
const rcedit = require('rcedit');

const TIMESTAMP_URL = process.env.SIGN_TIMESTAMP_URL || 'http://timestamp.digicert.com';

// signtool.exe from SIGNTOOL_PATH, the Windows SDK, or electron-builder's own download.
function findSigntool() {
  if (process.env.SIGNTOOL_PATH && fs.existsSync(process.env.SIGNTOOL_PATH)) return process.env.SIGNTOOL_PATH;
  const found = [];
  const sdk = path.join(process.env['ProgramFiles(x86)'] || 'C:\\Program Files (x86)', 'Windows Kits', '10', 'bin');
  if (fs.existsSync(sdk)) for (const v of fs.readdirSync(sdk).sort().reverse()) found.push(path.join(sdk, v, 'x64', 'signtool.exe'));
  const cache = path.join(process.env.ELECTRON_BUILDER_CACHE || path.join(os.homedir(), 'AppData', 'Local', 'electron-builder', 'Cache'), 'winCodeSign');
  if (fs.existsSync(cache)) for (const v of fs.readdirSync(cache)) found.push(path.join(cache, v, 'windows-10', 'x64', 'signtool.exe'));
  return found.find(f => fs.existsSync(f)) || null;
}

function sign(file) {
  const cert = process.env.WIN_CSC_LINK || process.env.CSC_LINK;
  if (!cert) { console.log('  • ValdotPDF.exe not signed: no certificate (set CSC_LINK and CSC_KEY_PASSWORD to sign)'); return; }
  if (!fs.existsSync(cert)) throw new Error(`Code-signing certificate not found: ${cert}`);
  const signtool = findSigntool();
  if (!signtool) throw new Error('signtool.exe not found. Install the Windows SDK or set SIGNTOOL_PATH.');
  const args = ['sign', '/f', cert, '/fd', 'sha256', '/d', 'ValdotPDF'];
  const pass = process.env.WIN_CSC_KEY_PASSWORD || process.env.CSC_KEY_PASSWORD;
  if (pass) args.push('/p', pass);
  if (process.env.SIGN_NO_TIMESTAMP !== '1') args.push('/tr', TIMESTAMP_URL, '/td', 'sha256');
  args.push(file);
  execFileSync(signtool, args, { stdio: ['ignore', 'pipe', 'pipe'] });
  console.log(`  • signed ${path.basename(file)}`);
}

exports.default = async function afterPack(context) {
  if (context.electronPlatformName !== 'win32') return;
  const { productFilename, productName, version } = context.packager.appInfo;
  const exe = path.join(context.appOutDir, `${productFilename}.exe`);
  await rcedit(exe, {
    icon: path.join(__dirname, 'icon.ico'),
    'file-version': version,
    'product-version': version,
    'version-string': {
      ProductName: productName,
      FileDescription: productName,
      CompanyName: productName,
      InternalName: productName,
      OriginalFilename: `${productFilename}.exe`,
      LegalCopyright: `© ${new Date().getFullYear()} ${productName}`
    }
  });
  sign(exe);
};
