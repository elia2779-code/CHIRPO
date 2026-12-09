// Uso: npm run configure -- https://chat.midominio.com
// Escribe la dirección de tu servidor en capacitor.config.json (la app la abre al iniciar).
import fs from 'node:fs';

const raw = process.argv[2] || process.env.SERVER_URL;
if (!raw) {
  console.error('Falta la dirección del servidor.\nUso: npm run configure -- https://chat.midominio.com');
  process.exit(1);
}
let url;
try { url = new URL(raw); } catch { console.error('Dirección inválida: ' + raw); process.exit(1); }
if (url.protocol !== 'https:') {
  console.error('La dirección debe empezar con https:// (el micrófono y la cámara solo funcionan con HTTPS).');
  process.exit(1);
}

const config = {
  appId: 'com.chatapp.walkie',
  appName: 'CHIRPO',
  webDir: 'www',
  server: {
    url: url.origin,
    allowNavigation: [url.hostname],
    errorPath: 'error.html',
  },
  // La app no se dibuja debajo de la barra de notificaciones
  android: { allowMixedContent: false, adjustMarginsForEdgeToEdge: 'force' },
};
fs.writeFileSync('www/server.js', `window.SERVER_URL = ${JSON.stringify(url.origin)};\n`);
fs.writeFileSync('capacitor.config.json', JSON.stringify(config, null, 2) + '\n');
console.log(`Listo: la app abrirá ${url.origin}`);
