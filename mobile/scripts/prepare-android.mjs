// Ajusta el proyecto Android que genera Capacitor (npx cap add android):
//  - permisos de micrófono y cámara
//  - colores naranjas
//  - íconos y pantalla de inicio naranjas (generados desde SVG)
// Uso: node scripts/prepare-android.mjs
import fs from 'node:fs';
import { execSync } from 'node:child_process';
import sharp from 'sharp';

const main = 'android/app/src/main';
if (!fs.existsSync(main)) {
  console.error('Primero corre: npx cap add android');
  process.exit(1);
}

// 1) Permisos
const manifestPath = `${main}/AndroidManifest.xml`;
let manifest = fs.readFileSync(manifestPath, 'utf8');
if (!manifest.includes('RECORD_AUDIO')) {
  manifest = manifest.replace(
    '<uses-permission android:name="android.permission.INTERNET" />',
    `<uses-permission android:name="android.permission.INTERNET" />
    <!-- Micrófono (notas de voz, walkie-talkie, llamadas) y cámara (videollamadas) -->
    <uses-permission android:name="android.permission.RECORD_AUDIO" />
    <uses-permission android:name="android.permission.MODIFY_AUDIO_SETTINGS" />
    <uses-permission android:name="android.permission.CAMERA" />
    <uses-permission android:name="android.permission.WAKE_LOCK" />
    <uses-feature android:name="android.hardware.camera" android:required="false" />
    <uses-feature android:name="android.hardware.microphone" android:required="false" />`
  );
  fs.writeFileSync(manifestPath, manifest);
}

// 2) Colores
fs.writeFileSync(`${main}/res/values/colors.xml`, `<?xml version="1.0" encoding="utf-8"?>
<resources>
    <color name="colorPrimary">#F97316</color>
    <color name="colorPrimaryDark">#C2410C</color>
    <color name="colorAccent">#F97316</color>
</resources>
`);

// 3) Íconos y pantalla de inicio
const ORANGE = '#f97316';
const BUBBLE = '<path fill="#fff" d="M256 112c-82 0-148 60-148 134 0 30 11 58 30 80l-16 64 68-26c20 10 42 16 66 16 82 0 148-60 148-134s-66-134-148-134zm-70 156a22 22 0 1 1 0-44 22 22 0 0 1 0 44zm70 0a22 22 0 1 1 0-44 22 22 0 0 1 0 44zm70 0a22 22 0 1 1 0-44 22 22 0 0 1 0 44z"/>';
const svg = (size, bg, scale) => {
  const off = 256 * (1 - scale);
  return Buffer.from(`<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 512 512" width="${size}" height="${size}">${bg ? `<rect width="512" height="512" fill="${ORANGE}"/>` : ''}<g transform="translate(${off} ${off}) scale(${scale})">${scale ? BUBBLE : ''}</g></svg>`);
};
fs.mkdirSync('assets', { recursive: true });
await sharp(svg(1024, true, 1)).png().toFile('assets/icon-only.png');
await sharp(svg(1024, false, 0.62)).png().toFile('assets/icon-foreground.png');
await sharp(svg(1024, true, 0)).png().toFile('assets/icon-background.png');
for (const name of ['splash.png', 'splash-dark.png']) {
  await sharp(svg(2732, true, 0.26)).png().toFile(`assets/${name}`);
}
execSync(`npx capacitor-assets generate --android --iconBackgroundColor "${ORANGE}" --splashBackgroundColor "${ORANGE}"`, { stdio: 'inherit' });

console.log('Proyecto Android listo');
