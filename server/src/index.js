import express from 'express';
import http from 'node:http';
import fs from 'node:fs';
import crypto from 'node:crypto';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { Server } from 'socket.io';
import { initDb } from './db.js';
import { apiRouter, UPLOAD_DIR } from './routes.js';
import { setupSocket } from './socket.js';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const PORT = Number(process.env.PORT || 3000);

// Un error en un evento no debe tumbar todo el servidor
process.on('unhandledRejection', (err) => console.error('Error no manejado:', err));

fs.mkdirSync(UPLOAD_DIR, { recursive: true });
await initDb();

const app = express();
app.set('trust proxy', true);
const server = http.createServer(app);
const io = new Server(server, { maxHttpBufferSize: 1e6 });

app.get('/health', (_req, res) => res.json({ ok: true }));
app.use('/api', apiRouter(io));
app.use('/uploads', express.static(UPLOAD_DIR, { maxAge: '7d', index: false }), (_req, res) => res.status(404).end());
// La página principal lleva la "versión" de app.js y style.css en la dirección (?v=...).
// Así, cuando se actualiza el servidor, los teléfonos y navegadores nunca mezclan archivos viejos con nuevos.
const PUBLIC = path.join(__dirname, '..', 'public');
const VERSION = crypto.createHash('sha1')
  .update(fs.readFileSync(path.join(PUBLIC, 'app.js')))
  .update(fs.readFileSync(path.join(PUBLIC, 'style.css')))
  .digest('hex').slice(0, 10);
const INDEX_HTML = fs.readFileSync(path.join(PUBLIC, 'index.html'), 'utf8')
  .replace('src="/app.js"', `src="/app.js?v=${VERSION}"`)
  .replace('href="/style.css"', `href="/style.css?v=${VERSION}"`);
const sendIndex = (_req, res) => {
  res.set('Cache-Control', 'no-cache, no-store, must-revalidate');
  res.type('html').send(INDEX_HTML);
};
app.get(['/', '/index.html'], sendIndex);
app.get('/version', (_req, res) => res.set('Cache-Control', 'no-store').json({ version: VERSION }));
app.use((req, res, next) => {
  if (/\?v=/.test(req.originalUrl)) res.set('Cache-Control', 'public, max-age=31536000, immutable');
  next();
});
app.use(express.static(PUBLIC, {
  index: false,
  cacheControl: false,
  setHeaders: (res, file) => {
    // Archivos con versión en la dirección: se pueden guardar mucho tiempo. El resto se revisa siempre.
    if (!res.getHeader('Cache-Control')) res.set('Cache-Control', 'no-cache');
  },
}));
// Cualquier otra ruta devuelve la app
app.use(sendIndex);

setupSocket(io);

server.listen(PORT, () => console.log(`Servidor escuchando en el puerto ${PORT}`));
