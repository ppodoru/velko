const fs = require('node:fs');
const path = require('node:path');

exports.default = async function afterPack(context) {
  if (context.electronPlatformName !== 'win32') return;

  const productName = context.packager.appInfo.productFilename || 'Velko';
  const exePath = path.join(context.appOutDir, `${productName}.exe`);
  const iconPath = path.resolve(context.packager.projectDir, 'assets', 'icon.ico');
  const version = context.packager.appInfo.version || '0.1.0';

  if (!fs.existsSync(exePath) || !fs.existsSync(iconPath)) {
    console.warn('[afterPack] Velko.exe 또는 icon.ico를 찾지 못해 아이콘 적용을 건너뜁니다.');
    return;
  }

  const mod = await import('rcedit');
  const rcedit = mod.rcedit || mod.default;
  await rcedit(exePath, {
    icon: iconPath,
    'file-version': version,
    'product-version': version,
    'version-string': {
      ProductName: 'Velko',
      FileDescription: 'Velko - Local AI Agent Desktop Workspace',
      CompanyName: 'Velko',
      InternalName: 'Velko',
      OriginalFilename: `${productName}.exe`
    }
  });
  console.log(`[afterPack] ${exePath}에 Velko 아이콘 및 버전(${version})을 적용했습니다.`);
};
