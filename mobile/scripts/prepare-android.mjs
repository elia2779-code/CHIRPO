// Ajusta el proyecto Android que genera Capacitor (npx cap add android):
//  - código nativo de CHIRPO (carpeta native/): walkie en segundo plano, notificaciones y llamadas
//  - permisos, servicios y Firebase
//  - colores, logo, íconos y pantalla de inicio (carpeta branding/)
// Uso: node scripts/prepare-android.mjs
import fs from 'node:fs';
import path from 'node:path';
import { execSync } from 'node:child_process';

const main = 'android/app/src/main';
if (!fs.existsSync(main)) {
  console.error('Primero corre: npx cap add android');
  process.exit(1);
}

// 1) Código nativo
const javaDir = `${main}/java/com/chatapp/walkie`;
fs.mkdirSync(javaDir, { recursive: true });
for (const f of fs.readdirSync('native/java')) fs.copyFileSync(`native/java/${f}`, path.join(javaDir, f));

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
    <!-- Compartir ubicación en el chat -->
    <uses-permission android:name="android.permission.ACCESS_COARSE_LOCATION" />
    <uses-permission android:name="android.permission.ACCESS_FINE_LOCATION" />
    <uses-feature android:name="android.hardware.location.gps" android:required="false" />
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

// 6) Logo: íconos, ícono de notificaciones y pantalla de inicio (desde la carpeta branding/)
fs.mkdirSync('assets', { recursive: true });
for (const f of ['icon-only.png', 'icon-foreground.png', 'icon-background.png', 'splash.png']) fs.copyFileSync(`branding/${f}`, `assets/${f}`);
fs.copyFileSync('branding/splash.png', 'assets/splash-dark.png');
for (const d of fs.readdirSync('branding/notif')) {
  fs.mkdirSync(`${main}/res/${d}`, { recursive: true });
  fs.copyFileSync(`branding/notif/${d}/ic_stat_chirpo.png`, `${main}/res/${d}/ic_stat_chirpo.png`);
}
execSync('npx capacitor-assets generate --android --iconBackgroundColor "#ff5a00" --splashBackgroundColor "#ff5a00"', { stdio: 'inherit' });

console.log('Proyecto Android listo');
