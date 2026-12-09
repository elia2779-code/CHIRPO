// Ajusta el proyecto Android que genera Capacitor (npx cap add android):
//  - código nativo de CHIRPO (carpeta native/): walkie en segundo plano, notificaciones y llamadas
//  - permisos, servicios y Firebase
//  - colores, íconos y pantalla de inicio naranjas (generados desde SVG)
// Uso: node scripts/prepare-android.mjs
import fs from 'node:fs';
import path from 'node:path';
import { execSync } from 'node:child_process';
import sharp from 'sharp';

const main = 'android/app/src/main';
if (!fs.existsSync(main)) {
  console.error('Primero corre: npx cap add android');
  process.exit(1);
}

// 1) Código nativo
const javaDir = `${main}/java/com/chatapp/walkie`;
fs.mkdirSync(javaDir, { recursive: true });
for (const f of fs.readdirSync('native/java')) fs.copyFileSync(`native/java/${f}`, path.join(javaDir, f));
fs.mkdirSync(`${main}/res/drawable`, { recursive: true });
for (const f of fs.readdirSync('native/res/drawable')) fs.copyFileSync(`native/res/drawable/${f}`, `${main}/res/drawable/${f}`);

// 2) Permisos y componentes en el AndroidManifest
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
    <!-- Segundo plano y notificaciones -->
    <uses-permission android:name="android.permission.WAKE_LOCK" />
    <uses-permission android:name="android.permission.POST_NOTIFICATIONS" />
    <uses-permission android:name="android.permission.FOREGROUND_SERVICE" />
    <uses-permission android:name="android.permission.FOREGROUND_SERVICE_MICROPHONE" />
    <uses-permission android:name="android.permission.FOREGROUND_SERVICE_MEDIA_PLAYBACK" />
    <uses-permission android:name="android.permission.USE_FULL_SCREEN_INTENT" />
    <uses-permission android:name="android.permission.VIBRATE" />
    <!-- Actualizarse sola y pedir que no la duerma el ahorro de batería -->
    <uses-permission android:name="android.permission.REQUEST_INSTALL_PACKAGES" />
    <uses-permission android:name="android.permission.REQUEST_IGNORE_BATTERY_OPTIMIZATIONS" />
    <uses-feature android:name="android.hardware.camera" android:required="false" />
    <uses-feature android:name="android.hardware.microphone" android:required="false" />`
  );
}
if (!manifest.includes('WalkieService')) {
  manifest = manifest.replace(
    '</application>',
    `    <service android:name=".WalkieService" android:exported="false" android:foregroundServiceType="microphone|mediaPlayback" />
        <service android:name=".ChirpoMessagingService" android:exported="false">
            <intent-filter>
                <action android:name="com.google.firebase.MESSAGING_EVENT" />
            </intent-filter>
        </service>
        <receiver android:name=".CallActionReceiver" android:exported="false" />
    </application>`
  );
}
fs.writeFileSync(manifestPath, manifest);

// 3) Firebase Cloud Messaging (notificaciones con la app cerrada)
const gradlePath = 'android/app/build.gradle';
let gradle = fs.readFileSync(gradlePath, 'utf8');
if (!gradle.includes('firebase-messaging')) {
  gradle = gradle.replace(
    /dependencies \{\n/,
    `dependencies {\n    implementation platform('com.google.firebase:firebase-bom:33.7.0')\n    implementation 'com.google.firebase:firebase-messaging'\n`
  );
  fs.writeFileSync(gradlePath, gradle);
}
const gs = process.env.GOOGLE_SERVICES_JSON;
if (gs && gs.trim()) {
  fs.writeFileSync('android/app/google-services.json', gs.trim());
  console.log('google-services.json agregado (notificaciones push activadas)');
} else {
  console.log('Sin google-services.json: la APK funciona pero sin avisos con la app cerrada');
}

// 4) Versión, firma fija y actualizaciones automáticas
//    APP_VERSION_CODE: número que sube en cada compilación (lo pone GitHub Actions)
//    ANDROID_KEYSTORE_BASE64: llave de firma (secreto de GitHub). Siempre la misma llave = se puede actualizar encima.
const versionCode = Number(process.env.APP_VERSION_CODE || 1);
const versionName = process.env.APP_VERSION_NAME || '1.0';
gradle = fs.readFileSync(gradlePath, 'utf8')
  .replace(/versionCode \d+/, `versionCode ${versionCode}`)
  .replace(/versionName "[^"]*"/, `versionName "${versionName}"`);
const keystore = (process.env.ANDROID_KEYSTORE_BASE64 || '').replace(/\s+/g, '');
if (keystore) {
  const bytes = Buffer.from(keystore, 'base64');
  // Una llave válida es texto base64 que, decodificado, empieza con 0x30 (formato PKCS12)
  if (!/^[A-Za-z0-9+/]+=*$/.test(keystore) || bytes[0] !== 0x30 || bytes.length < 1000) {
    console.error('\n*** El secreto ANDROID_KEYSTORE_BASE64 no es válido. ***');
    console.error('Abre el archivo ANDROID_KEYSTORE_BASE64.txt con el Bloc de notas, copia TODO (Ctrl+A, Ctrl+C)');
    console.error('y pégalo de nuevo en GitHub: Settings > Secrets and variables > Actions > ANDROID_KEYSTORE_BASE64 > Update.');
    console.error(`(Se recibieron ${keystore.length} caracteres; la llave correcta tiene unos 3468 y empieza con "MII")\n`);
    process.exit(1);
  }
  fs.writeFileSync('android/app/chirpo.keystore', bytes);
  if (!gradle.includes('signingConfigs')) {
    gradle = gradle.replace(/(\n\s*buildTypes \{)/, `
    signingConfigs {
        chirpo {
            storeFile file('chirpo.keystore')
            storePassword 'chirpo-store'
            keyAlias 'chirpo'
            keyPassword 'chirpo-store'
        }
    }$1
        debug {
            signingConfig signingConfigs.chirpo
        }`);
  }
  console.log(`Firma fija activada (versión ${versionName}, código ${versionCode})`);
} else {
  console.log('Sin llave de firma: cada APK sale con una firma distinta (no se puede actualizar encima)');
}
fs.writeFileSync(gradlePath, gradle);
const repo = process.env.GITHUB_REPOSITORY;
const updateUrl = keystore && repo ? `https://github.com/${repo}/releases/latest/download/version.json` : '';
fs.writeFileSync(`${main}/res/values/chirpo.xml`, `<?xml version="1.0" encoding="utf-8"?>
<resources>
    <string name="chirpo_update_url" translatable="false">${updateUrl}</string>
</resources>
`);

// 5) Colores
fs.writeFileSync(`${main}/res/values/colors.xml`, `<?xml version="1.0" encoding="utf-8"?>
<resources>
    <color name="colorPrimary">#F97316</color>
    <color name="colorPrimaryDark">#C2410C</color>
    <color name="colorAccent">#F97316</color>
</resources>
`);

// 6) Íconos y pantalla de inicio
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
