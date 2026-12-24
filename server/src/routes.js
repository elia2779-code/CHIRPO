import express from 'express';
import bcrypt from 'bcryptjs';
import multer from 'multer';
import crypto from 'node:crypto';
import path from 'node:path';
import fs from 'node:fs';
import { q, mapMessage, isMember, memberIds, getChatsForUser, contactIds, adminOf } from './db.js';
import { endPendingCall, getPendingCall } from './calls.js';
import { signToken, requireAuth } from './auth.js';

export const UPLOAD_DIR = process.env.UPLOAD_DIR || path.resolve('uploads');
const MAX_MB = Number(process.env.MAX_UPLOAD_MB || 25);

const upload = multer({
  storage: multer.diskStorage({
    destination: UPLOAD_DIR,
    // Nombre aleatorio imposible de adivinar; se conserva la extensión
    filename: (_req, file, cb) => {
      const ext = path.extname(file.originalname).toLowerCase().replace(/[^.a-z0-9]/g, '').slice(0, 10);
      cb(null, crypto.randomUUID() + ext);
    },
  }),
  limits: { fileSize: MAX_MB * 1024 * 1024 },
});

const publicUser = (u) => ({
  id: u.id, username: u.username, displayName: u.display_name, lastSeen: u.last_seen,
  avatarUrl: u.avatar_url || null, about: u.about || '',
});

const avatarUpload = multer({
  storage: multer.diskStorage({
    destination: UPLOAD_DIR,
    filename: (_req, _file, cb) => cb(null, `avatar-${crypto.randomUUID()}.jpg`),
  }),
  limits: { fileSize: 5 * 1024 * 1024 },
  fileFilter: (_req, file, cb) => cb(null, /^image\/(jpeg|png|webp)$/.test(file.mimetype)),
});

export function apiRouter(io) {
  const r = express.Router();
  r.use(express.json({ limit: '1mb' }));

  // ---------- Autenticación ----------
  r.post('/register', async (req, res) => {
    const username = String(req.body.username || '').trim().toLowerCase();
    const displayName = String(req.body.displayName || '').trim() || username;
    const password = String(req.body.password || '');
    if (!/^[a-z0-9_.]{3,30}$/.test(username))
      return res.status(400).json({ error: 'Usuario: 3-30 caracteres (letras, números, _ o .)' });
    if (password.length < 6) return res.status(400).json({ error: 'La contraseña necesita al menos 6 caracteres' });
    const hash = await bcrypt.hash(password, 10);
    try {
      const { rows } = await q(
        'INSERT INTO users (username, display_name, password_hash) VALUES ($1,$2,$3) RETURNING *',
        [username, displayName.slice(0, 60), hash]
      );
      res.json({ token: signToken(rows[0]), user: publicUser(rows[0]) });
    } catch (e) {
      if (e.code === '23505') return res.status(409).json({ error: 'Ese usuario ya existe' });
      throw e;
    }
  });

  r.post('/login', async (req, res) => {
    const username = String(req.body.username || '').trim().toLowerCase();
    const { rows } = await q('SELECT * FROM users WHERE username=$1', [username]);
    const u = rows[0];
    if (!u || !(await bcrypt.compare(String(req.body.password || ''), u.password_hash)))
      return res.status(401).json({ error: 'Usuario o contraseña incorrectos' });
    res.json({ token: signToken(u), user: publicUser(u) });
  });

  r.use(requireAuth);

  r.get('/me', async (req, res) => {
    const { rows } = await q('SELECT * FROM users WHERE id=$1', [req.user.id]);
    if (!rows[0]) return res.status(401).json({ error: 'Usuario no existe' });
    res.json(publicUser(rows[0]));
  });

  // ---------- Perfil ----------
  // Avisa a mis contactos (y a mis otros dispositivos) que cambió mi perfil
  async function broadcastProfile(userId) {
    const { rows } = await q('SELECT * FROM users WHERE id=$1', [userId]);
    const u = publicUser(rows[0]);
    for (const uid of [userId, ...(await contactIds(userId))]) io.to(`user:${uid}`).emit('user:updated', u);
    return u;
  }

  r.patch('/me', async (req, res) => {
    const sets = [], vals = [];
    if (req.body.displayName !== undefined) {
      const name = String(req.body.displayName).trim().slice(0, 60);
      if (!name) return res.status(400).json({ error: 'El nombre no puede ir vacío' });
      vals.push(name); sets.push(`display_name=$${vals.length}`);
    }
    if (req.body.about !== undefined) {
      vals.push(String(req.body.about).trim().slice(0, 140)); sets.push(`about=$${vals.length}`);
    }
    if (!sets.length) return res.status(400).json({ error: 'Nada que cambiar' });
    vals.push(req.user.id);
    await q(`UPDATE users SET ${sets.join(', ')} WHERE id=$${vals.length}`, vals);
    res.json(await broadcastProfile(req.user.id));
  });

  function removeOldAvatar(url) {
    if (url && /^\/uploads\/avatar-[\w-]+\.jpg$/.test(url)) fs.unlink(path.join(UPLOAD_DIR, path.basename(url)), () => {});
  }

  r.post('/me/avatar', avatarUpload.single('file'), async (req, res) => {
    if (!req.file) return res.status(400).json({ error: 'Sube una imagen JPG, PNG o WebP' });
    const { rows } = await q('SELECT avatar_url FROM users WHERE id=$1', [req.user.id]);
    await q('UPDATE users SET avatar_url=$1 WHERE id=$2', [`/uploads/${req.file.filename}`, req.user.id]);
    removeOldAvatar(rows[0]?.avatar_url);
    res.json(await broadcastProfile(req.user.id));
  });

  r.delete('/me/avatar', async (req, res) => {
    const { rows } = await q('SELECT avatar_url FROM users WHERE id=$1', [req.user.id]);
    await q('UPDATE users SET avatar_url=NULL WHERE id=$1', [req.user.id]);
    removeOldAvatar(rows[0]?.avatar_url);
    res.json(await broadcastProfile(req.user.id));
  });

  r.post('/me/password', async (req, res) => {
    const { rows } = await q('SELECT password_hash FROM users WHERE id=$1', [req.user.id]);
    if (!(await bcrypt.compare(String(req.body.current || ''), rows[0].password_hash)))
      return res.status(400).json({ error: 'La contraseña actual no es correcta' });
    const next = String(req.body.next || '');
    if (next.length < 6) return res.status(400).json({ error: 'La nueva contraseña necesita al menos 6 caracteres' });
    await q('UPDATE users SET password_hash=$1 WHERE id=$2', [await bcrypt.hash(next, 10), req.user.id]);
    res.json({ ok: true });
  });

  // ---------- Notificaciones push ----------
  r.post('/push/token', async (req, res) => {
    const token = String(req.body.token || '').trim();
    if (!token || token.length > 4096) return res.status(400).json({ error: 'Token inválido' });
    await q(
      `INSERT INTO push_tokens (token, user_id, platform) VALUES ($1,$2,$3)
       ON CONFLICT (token) DO UPDATE SET user_id=$2, platform=$3, updated_at=now()`,
      [token, req.user.id, String(req.body.platform || 'android').slice(0, 20)]
    );
    res.json({ ok: true });
  });

  r.delete('/push/token', async (req, res) => {
    await q('DELETE FROM push_tokens WHERE token=$1 AND user_id=$2', [String(req.body.token || ''), req.user.id]);
    res.json({ ok: true });
  });

  // Rechazar desde la notificación (con la app cerrada)
  r.post('/calls/reject', async (req, res) => {
    const call = getPendingCall(String(req.body.callId || ''));
    if (call && call.toUserId === req.user.id) {
      endPendingCall(call.callId);
      io.to(`user:${call.fromUserId}`).emit('call:reject', { callId: call.callId, fromUserId: req.user.id });
      io.to(`user:${req.user.id}`).emit('call:taken', { callId: call.callId });
    }
    res.json({ ok: true });
  });

  r.get('/users/search', async (req, res) => {
    const term = `%${String(req.query.q || '').trim().toLowerCase()}%`;
    const { rows } = await q(
      `SELECT * FROM users WHERE id <> $1 AND (username LIKE $2 OR lower(display_name) LIKE $2)
       ORDER BY display_name LIMIT 20`,
      [req.user.id, term]
    );
    res.json(rows.map(publicUser));
  });

  // ---------- Chats ----------
  r.get('/chats', async (req, res) => res.json(await getChatsForUser(req.user.id)));

  // { userId } -> chat 1 a 1 ; { name, memberIds } -> grupo
  r.post('/chats', async (req, res) => {
    const me = req.user.id;
    let chatId;
    if (req.body.userId) {
      const other = Number(req.body.userId);
      if (other === me) return res.status(400).json({ error: 'No puedes chatear contigo' });
      const { rowCount } = await q('SELECT 1 FROM users WHERE id=$1', [other]);
      if (!rowCount) return res.status(404).json({ error: 'Usuario no encontrado' });
      const key = [me, other].sort((a, b) => a - b).join(':');
      const existing = await q('SELECT id FROM chats WHERE direct_key=$1', [key]);
      if (existing.rows[0]) return res.json((await getChatsForUser(me, existing.rows[0].id))[0]);
      const { rows } = await q('INSERT INTO chats (is_group, direct_key, created_by) VALUES (false,$1,$2) RETURNING id', [key, me]);
      chatId = rows[0].id;
      await q('INSERT INTO chat_members (chat_id, user_id) VALUES ($1,$2),($1,$3)', [chatId, me, other]);
    } else {
      const name = String(req.body.name || '').trim().slice(0, 60);
      const ids = [...new Set((req.body.memberIds || []).map(Number).filter((n) => n && n !== me))];
      if (!name) return res.status(400).json({ error: 'El grupo necesita nombre' });
      if (!ids.length) return res.status(400).json({ error: 'Agrega al menos un miembro' });
      const { rows } = await q('INSERT INTO chats (is_group, name, created_by) VALUES (true,$1,$2) RETURNING id', [name, me]);
      chatId = rows[0].id;
      await q(
        `INSERT INTO chat_members (chat_id, user_id)
         SELECT $1, id FROM users WHERE id = ANY($2::int[])`,
        [chatId, [me, ...ids]]
      );
    }
    // Avisar en tiempo real a todos los miembros
    const { rows: mem } = await q('SELECT user_id FROM chat_members WHERE chat_id=$1', [chatId]);
    for (const m of mem) {
      const [chat] = await getChatsForUser(m.user_id, chatId);
      io.to(`user:${m.user_id}`).emit('chat:new', chat);
    }
    res.json((await getChatsForUser(me, chatId))[0]);
  });

  r.get('/chats/:id/messages', async (req, res) => {
    const chatId = Number(req.params.id);
    if (!(await isMember(chatId, req.user.id))) return res.status(403).json({ error: 'No eres miembro' });
    const before = req.query.before ? Number(req.query.before) : null;
    const limit = Math.min(Number(req.query.limit) || 50, 100);
    const { rows } = await q(
      `SELECT m.*, u.display_name AS sender_name,
         (SELECT json_agg(p.user_id) FROM message_plays p WHERE p.message_id = m.id) AS played_by
       FROM messages m LEFT JOIN users u ON u.id = m.sender_id
       WHERE m.chat_id=$1 AND ($2::bigint IS NULL OR m.id < $2) ORDER BY m.id DESC LIMIT $3`,
      [chatId, before, limit]
    );
    res.json(rows.reverse().map(mapMessage));
  });

  // Lo compartido en un chat, separado para la pantalla de información
  const SHARED = {
    media: "m.type IN ('image','video')",
    links: "m.type = 'text' AND m.body ~* 'https?://[^[:space:]<]'",
    docs: "m.type = 'file'",
  };
  r.get('/chats/:id/shared', async (req, res) => {
    const chatId = Number(req.params.id);
    if (!(await isMember(chatId, req.user.id))) return res.status(403).json({ error: 'No eres miembro' });
    const kind = Object.hasOwn(SHARED, req.query.kind) ? req.query.kind : 'media';
    const before = Number(req.query.before) || null;
    const limit = Math.min(Math.max(Number(req.query.limit) || 60, 1), 100);
    const [list, counts] = await Promise.all([
      q(
        `SELECT m.*, u.display_name AS sender_name FROM messages m LEFT JOIN users u ON u.id = m.sender_id
         WHERE m.chat_id=$1 AND ${SHARED[kind]} AND ($2::bigint IS NULL OR m.id < $2) ORDER BY m.id DESC LIMIT $3`,
        [chatId, before, limit]
      ),
      q(
        `SELECT ${Object.entries(SHARED).map(([k, cond]) => `(count(*) FILTER (WHERE ${cond}))::int AS ${k}`).join(', ')}
         FROM messages m WHERE m.chat_id=$1`,
        [chatId]
      ),
    ]);
    res.json({ items: list.rows.map(mapMessage), counts: counts.rows[0] });
  });

  // ---------- Editar grupo: nombre y foto (cualquier miembro, como en WhatsApp) ----------
  async function groupOf(req, res) {
    const chatId = Number(req.params.id);
    const { rows } = await q('SELECT * FROM chats WHERE id=$1', [chatId]);
    if (!rows[0] || !(await isMember(chatId, req.user.id))) { res.status(403).json({ error: 'No eres miembro' }); return null; }
    if (!rows[0].is_group) { res.status(400).json({ error: 'Solo los grupos se pueden editar' }); return null; }
    return rows[0];
  }
  // Aviso dentro del chat ("Ana cambió el nombre del grupo") y datos nuevos del grupo a todos sus miembros
  async function groupChanged(chatId, userId, text) {
    const { rows } = await q(
      `INSERT INTO messages (chat_id, sender_id, type, body) VALUES ($1,$2,'system',$3)
       RETURNING *, (SELECT display_name FROM users WHERE id=$2) AS sender_name`,
      [chatId, userId, text]
    );
    const msg = mapMessage(rows[0]);
    await q('UPDATE chat_members SET last_delivered=$3, last_read=$3 WHERE chat_id=$1 AND user_id=$2', [chatId, userId, msg.id]);
    for (const uid of await memberIds(chatId)) {
      const [chat] = await getChatsForUser(uid, chatId);
      io.to(`user:${uid}`).emit('chat:updated', chat);
      io.to(`user:${uid}`).emit('message:new', msg);
    }
    return (await getChatsForUser(userId, chatId))[0];
  }

  r.patch('/chats/:id', async (req, res) => {
    const chat = await groupOf(req, res);
    if (!chat) return;
    const name = String(req.body.name ?? '').trim().slice(0, 60);
    if (!name) return res.status(400).json({ error: 'El grupo necesita nombre' });
    if (name === chat.name) return res.json((await getChatsForUser(req.user.id, chat.id))[0]);
    await q('UPDATE chats SET name=$1 WHERE id=$2', [name, chat.id]);
    res.json(await groupChanged(chat.id, req.user.id, `cambió el nombre del grupo a «${name}»`));
  });

  r.post('/chats/:id/avatar', avatarUpload.single('file'), async (req, res) => {
    const chat = await groupOf(req, res);
    if (!chat) { if (req.file) fs.unlink(req.file.path, () => {}); return; }
    if (!req.file) return res.status(400).json({ error: 'Sube una imagen JPG, PNG o WebP' });
    await q('UPDATE chats SET avatar_url=$1 WHERE id=$2', [`/uploads/${req.file.filename}`, chat.id]);
    removeOldAvatar(chat.avatar_url);
    res.json(await groupChanged(chat.id, req.user.id, 'cambió la foto del grupo'));
  });

  r.delete('/chats/:id/avatar', async (req, res) => {
    const chat = await groupOf(req, res);
    if (!chat) return;
    if (!chat.avatar_url) return res.json((await getChatsForUser(req.user.id, chat.id))[0]);
    await q('UPDATE chats SET avatar_url=NULL WHERE id=$1', [chat.id]);
    removeOldAvatar(chat.avatar_url);
    res.json(await groupChanged(chat.id, req.user.id, 'quitó la foto del grupo'));
  });

  // ---------- Miembros del grupo: cualquiera agrega; solo el admin quita; cualquiera puede salir ----------
  const names = (list) => (list.length > 1 ? list.slice(0, -1).join(', ') + ' y ' + list[list.length - 1] : list[0]);

  r.post('/chats/:id/members', async (req, res) => {
    const chat = await groupOf(req, res);
    if (!chat) return;
    const ids = [...new Set((req.body.userIds || []).map(Number).filter((n) => Number.isInteger(n) && n > 0))].slice(0, 50);
    if (!ids.length) return res.status(400).json({ error: 'Elige a quién agregar' });
    // Entran sin mensajes pendientes por leer: lo anterior lo ven, pero no les llega como nuevo
    const { rows: added } = await q(
      `INSERT INTO chat_members (chat_id, user_id, last_delivered, last_read)
       SELECT $1, u.id, COALESCE((SELECT max(id) FROM messages WHERE chat_id=$1), 0), COALESCE((SELECT max(id) FROM messages WHERE chat_id=$1), 0)
       FROM users u WHERE u.id = ANY($2::int[])
       ON CONFLICT DO NOTHING
       RETURNING user_id, (SELECT display_name FROM users WHERE id = user_id) AS name`,
      [chat.id, ids]
    );
    if (!added.length) return res.status(400).json({ error: 'Esas personas ya están en el grupo' });
    const result = await groupChanged(chat.id, req.user.id, `agregó a ${names(added.map((a) => a.name))}`);
    for (const a of added) {
      const [c] = await getChatsForUser(a.user_id, chat.id);
      io.to(`user:${a.user_id}`).emit('chat:new', c);
    }
    res.json(result);
  });

  r.delete('/chats/:id/members/:userId', async (req, res) => {
    const chat = await groupOf(req, res);
    if (!chat) return;
    const me = req.user.id, who = Number(req.params.userId);
    if (!(await isMember(chat.id, who))) return res.status(404).json({ error: 'Esa persona ya no está en el grupo' });
    if (who !== me && (await adminOf(chat.id)) !== me) return res.status(403).json({ error: 'Solo el administrador del grupo puede quitar miembros' });
    const { rows } = await q('SELECT display_name FROM users WHERE id=$1', [who]);
    const text = who === me ? 'salió del grupo' : `quitó a ${rows[0]?.display_name || 'un miembro'}`;
    // El aviso se escribe antes de sacarlo, así le llega también a quien se va
    await groupChanged(chat.id, me, text);
    await q('DELETE FROM chat_members WHERE chat_id=$1 AND user_id=$2', [chat.id, who]);
    await io.kickFromChat?.(chat.id, who);
    io.to(`user:${who}`).emit('chat:removed', { chatId: chat.id, name: chat.name, self: who === me });
    const rest = await memberIds(chat.id);
    if (!rest.length) { await q('DELETE FROM chats WHERE id=$1', [chat.id]); removeOldAvatar(chat.avatar_url); } // nadie queda: se borra el grupo
    for (const uid of rest) {
      const [c] = await getChatsForUser(uid, chat.id);
      io.to(`user:${uid}`).emit('chat:updated', c);
    }
    res.json({ ok: true });
  });

  // ---------- Archivos (fotos, audios, documentos) ----------
  r.post('/upload', upload.single('file'), (req, res) => {
    if (!req.file) return res.status(400).json({ error: 'Falta el archivo' });
    res.json({
      url: `/uploads/${req.file.filename}`,
      name: req.file.originalname.slice(0, 200),
      size: req.file.size,
      mime: req.file.mimetype,
    });
  });

  // ---------- Servidores ICE para llamadas (credenciales TURN temporales) ----------
  r.get('/ice', (req, res) => {
    const host = process.env.TURN_HOST;
    const secret = process.env.TURN_SECRET;
    if (!host || !secret) return res.json({ iceServers: [{ urls: 'stun:stun.l.google.com:19302' }] });
    const port = process.env.TURN_PORT || 3478;
    const username = `${Math.floor(Date.now() / 1000) + 12 * 3600}:${req.user.id}`;
    const credential = crypto.createHmac('sha1', secret).update(username).digest('base64');
    res.json({
      iceServers: [
        { urls: `stun:${host}:${port}` },
        { urls: [`turn:${host}:${port}?transport=udp`, `turn:${host}:${port}?transport=tcp`], username, credential },
      ],
    });
  });

  // Errores (incluye archivo demasiado grande)
  r.use((err, _req, res, _next) => {
    if (err.code === 'LIMIT_FILE_SIZE') return res.status(413).json({ error: `Máximo ${MAX_MB} MB por archivo` });
    console.error(err);
    res.status(500).json({ error: 'Error del servidor' });
  });

  return r;
}
