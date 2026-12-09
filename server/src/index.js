import express from 'express';
import http from 'node:http';
import fs from 'node:fs';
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
app.use(express.static(path.join(__dirname, '..', 'public')));
// Cualquier otra ruta devuelve la app
app.use((_req, res) => res.sendFile(path.join(__dirname, '..', 'public', 'index.html')));

setupSocket(io);

server.listen(PORT, () => console.log(`Servidor escuchando en el puerto ${PORT}`));
