import { verifyToken } from './auth.js';
import { q, mapMessage, isMember, memberIds } from './db.js';
import { setupWalkie } from './walkie.js';

const online = new Map(); // userId -> número de conexiones abiertas
const MAX_TEXT = 4000;

export function setupSocket(io) {
  const walkie = setupWalkie(io);

  io.use((socket, next) => {
    try {
      socket.user = verifyToken(socket.handshake.auth?.token);
      next();
    } catch {
      next(new Error('No autorizado'));
    }
  });

  // Envía un evento a todos los miembros de un chat
  async function toChat(chatId, event, payload, exceptUserId = null) {
    for (const uid of await memberIds(chatId)) {
      if (uid !== exceptUserId) io.to(`user:${uid}`).emit(event, payload);
    }
  }

  // Contactos con los que comparto algún chat (para avisar presencia)
  async function contactsOf(userId) {
    const { rows } = await q(
      `SELECT DISTINCT b.user_id FROM chat_members a JOIN chat_members b ON a.chat_id = b.chat_id
       WHERE a.user_id=$1 AND b.user_id <> $1`,
      [userId]
    );
    return rows.map((r) => r.user_id);
  }

  async function broadcastPresence(userId, isOnline, lastSeen = null) {
    for (const uid of await contactsOf(userId)) {
      io.to(`user:${uid}`).emit('presence', { userId, online: isOnline, lastSeen });
    }
  }

  async function updateReceipt(chatId, userId, messageId, read) {
    const { rows } = await q(
      `UPDATE chat_members SET
         last_delivered = GREATEST(last_delivered, $3),
         last_read = CASE WHEN $4 THEN GREATEST(last_read, $3) ELSE last_read END
       WHERE chat_id=$1 AND user_id=$2 RETURNING last_delivered, last_read`,
      [chatId, userId, messageId, read]
    );
    if (rows[0]) {
      await toChat(chatId, 'receipt', {
        chatId, userId,
        lastDelivered: Number(rows[0].last_delivered),
        lastRead: Number(rows[0].last_read),
      });
    }
  }

  io.on('connection', (socket) => {
    const me = socket.user.id;
    socket.join(`user:${me}`);
    walkie(socket);

    const count = (online.get(me) || 0) + 1;
    online.set(me, count);
    if (count === 1) broadcastPresence(me, true).catch(console.error);

    // Al conectarse, todo lo pendiente cuenta como "entregado" (sin bloquear el registro de eventos)
    (async () => {
      const { rows } = await q(
        `SELECT cm.chat_id, (SELECT max(id) FROM messages WHERE chat_id = cm.chat_id) AS max_id
         FROM chat_members cm WHERE cm.user_id=$1 AND cm.last_delivered <
           COALESCE((SELECT max(id) FROM messages WHERE chat_id = cm.chat_id), 0)`,
        [me]
      );
      for (const r of rows) await updateReceipt(r.chat_id, me, Number(r.max_id), false);
    })().catch(console.error);

    socket.on('presence:list', async (_data, ack) => {
      if (typeof ack !== 'function') return;
      const ids = await contactsOf(me);
      ack(ids.filter((id) => online.has(id)));
    });

    // ---------- Mensajes ----------
    socket.on('message:send', async (data, ack) => {
      const reply = typeof ack === 'function' ? ack : () => {};
      try {
        const chatId = Number(data?.chatId);
        const type = data?.type;
        if (!['text', 'image', 'audio', 'file'].includes(type)) return reply({ error: 'Tipo inválido' });
        if (!(await isMember(chatId, me))) return reply({ error: 'No eres miembro' });
        const body = data.body ? String(data.body).slice(0, MAX_TEXT) : null;
        if (type === 'text' && !body?.trim()) return reply({ error: 'Mensaje vacío' });
        const fileUrl = data.fileUrl ? String(data.fileUrl) : null;
        if (type !== 'text' && !/^\/uploads\/[\w-]+(\.[a-z0-9]+)?$/.test(fileUrl || '')) return reply({ error: 'Archivo inválido' });

        const { rows } = await q(
          `INSERT INTO messages (chat_id, sender_id, type, body, file_url, file_name, file_size, mime, duration_ms)
           VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9) RETURNING *`,
          [chatId, me, type, body, fileUrl,
           data.fileName ? String(data.fileName).slice(0, 200) : null,
           Number(data.fileSize) || null,
           data.mime ? String(data.mime).slice(0, 100) : null,
           Number(data.durationMs) || null]
        );
        const msg = mapMessage({ ...rows[0], sender_name: socket.user.name });
        await q('UPDATE chat_members SET last_delivered=$3, last_read=$3 WHERE chat_id=$1 AND user_id=$2', [chatId, me, msg.id]);
        reply({ message: msg });
        await toChat(chatId, 'message:new', msg);
      } catch (e) {
        console.error(e);
        reply({ error: 'No se pudo enviar' });
      }
    });

    socket.on('message:delivered', async ({ chatId, messageId } = {}) => {
      if (await isMember(Number(chatId), me)) await updateReceipt(Number(chatId), me, Number(messageId), false);
    });

    socket.on('message:read', async ({ chatId, messageId } = {}) => {
      if (await isMember(Number(chatId), me)) await updateReceipt(Number(chatId), me, Number(messageId), true);
    });

    socket.on('typing', async ({ chatId, isTyping } = {}) => {
      if (await isMember(Number(chatId), me))
        await toChat(Number(chatId), 'typing', { chatId: Number(chatId), userId: me, name: socket.user.name, isTyping: !!isTyping }, me);
    });

    // ---------- Señalización de llamadas (WebRTC) ----------
    // El servidor solo reenvía la oferta/respuesta/candidatos; el audio y video viajan directo entre usuarios.
    socket.on('call:offer', async (d = {}) => {
      const to = Number(d.toUserId), chatId = Number(d.chatId);
      if (!(await isMember(chatId, me)) || !(await isMember(chatId, to))) return;
      io.to(`user:${to}`).emit('call:offer', {
        callId: d.callId, chatId, fromUserId: me, fromName: socket.user.name, video: !!d.video, sdp: d.sdp,
      });
    });
    socket.on('call:answer', (d = {}) => {
      io.to(`user:${Number(d.toUserId)}`).emit('call:answer', { callId: d.callId, fromUserId: me, sdp: d.sdp });
      // Deja de sonar en mis otros dispositivos
      socket.to(`user:${me}`).emit('call:taken', { callId: d.callId });
    });
    socket.on('call:ice', (d = {}) => {
      io.to(`user:${Number(d.toUserId)}`).emit('call:ice', { callId: d.callId, fromUserId: me, candidate: d.candidate });
    });
    for (const ev of ['call:end', 'call:reject']) {
      socket.on(ev, (d = {}) => {
        io.to(`user:${Number(d.toUserId)}`).emit(ev, { callId: d.callId, fromUserId: me, reason: d.reason });
        if (ev === 'call:reject') socket.to(`user:${me}`).emit('call:taken', { callId: d.callId });
      });
    }
    // Registro de la llamada en el chat (perdida / duración)
    socket.on('call:log', async (d = {}, ack) => {
      const chatId = Number(d.chatId);
      if (!(await isMember(chatId, me))) return;
      const { rows } = await q(
        `INSERT INTO messages (chat_id, sender_id, type, body, duration_ms) VALUES ($1,$2,'call',$3,$4) RETURNING *`,
        [chatId, me, d.video ? 'video' : 'voz', Number(d.durationMs) || 0]
      );
      const msg = mapMessage({ ...rows[0], sender_name: socket.user.name });
      await toChat(chatId, 'message:new', msg);
      if (typeof ack === 'function') ack({ message: msg });
    });

    socket.on('disconnect', async () => {
      const left = (online.get(me) || 1) - 1;
      if (left > 0) return online.set(me, left);
      online.delete(me);
      const { rows } = await q('UPDATE users SET last_seen=now() WHERE id=$1 RETURNING last_seen', [me]);
      broadcastPresence(me, false, rows[0]?.last_seen).catch(console.error);
    });
  });
}
