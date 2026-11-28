// Puts the ValdotPDF icon and name into the app's .exe. electron-builder normally does this
// itself, but that step is switched off (signAndEditExecutable) because its signing tools
// can't be unpacked on Windows without Developer Mode.
const path = require('path');
const rcedit = require('rcedit');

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
};
