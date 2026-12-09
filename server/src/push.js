// Notificaciones push con Firebase Cloud Messaging.
// Se activa solo si existe la variable FIREBASE_SERVICE_ACCOUNT (el JSON de la cuenta de servicio,
// pegado tal cual o en base64). Sin ella, la app funciona igual pero sin avisos con la app cerrada.
import { q } from './db.js';

let messaging = null;
let initTried = false;

async function getMessaging() {
  if (initTried) return messaging;
  initTried = true;
  const raw = (process.env.FIREBASE_SERVICE_ACCOUNT || '').trim();
  if (!raw) {
    console.log('Push desactivado: falta FIREBASE_SERVICE_ACCOUNT');
    return null;
  }
  try {
    const json = raw.startsWith('{') ? raw : Buffer.from(raw, 'base64').toString('utf8');
    const credentials = JSON.parse(json);
    const { initializeApp, cert } = await import('firebase-admin/app');
    const { getMessaging: gm } = await import('firebase-admin/messaging');
    const app = initializeApp({ credential: cert(credentials) });
    messaging = gm(app);
    console.log(`Push activado (proyecto ${credentials.project_id})`);
  } catch (e) {
    console.error('No se pudo iniciar Firebase. Revisa FIREBASE_SERVICE_ACCOUNT:', e.message);
  }
  return messaging;
}
getMessaging();

export const pushEnabled = () => !!messaging;

// Envía un aviso de datos a todos los teléfonos de esos usuarios.
// data: objeto plano; todos los valores se convierten a texto.
export async function pushToUsers(userIds, data, ttlSeconds = 3600) {
  const m = await getMessaging();
  if (!m || !userIds.length) return;
  const { rows } = await q('SELECT token FROM push_tokens WHERE user_id = ANY($1::int[])', [userIds]);
  if (!rows.length) return;
  const tokens = rows.map((r) => r.token);
  const payload = Object.fromEntries(Object.entries(data).map(([k, v]) => [k, v == null ? '' : String(v)]));
  try {
    const res = await m.sendEachForMulticast({
      tokens,
      data: payload,
      android: { priority: 'high', ttl: ttlSeconds * 1000 },
    });
    // Borra los teléfonos que ya no existen (app desinstalada, etc.)
    const dead = [];
    res.responses.forEach((r, i) => {
      const code = r.error?.code || '';
      if (code.includes('registration-token-not-registered') || code.includes('invalid-registration-token') || code.includes('invalid-argument')) dead.push(tokens[i]);
    });
    if (dead.length) await q('DELETE FROM push_tokens WHERE token = ANY($1::text[])', [dead]);
  } catch (e) {
    console.error('Error enviando push:', e.message);
  }
}
