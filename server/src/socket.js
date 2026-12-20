import { verifyToken } from './auth.js';
import { q, mapMessage, isMember, memberIds } from './db.js';
import { setupWalkie } from './walkie.js';
import { pushToUsers } from './push.js';
import { addPendingCall, addIce, endPendingCall, pendingCallsFor } from './calls.js';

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

  // Nombre actual (el del token puede ser viejo si la persona se cambió el nombre)
  async function nameOf(userId) {
    const { rows } = await q('SELECT display_name FROM users WHERE id=$1', [userId]);
    return rows[0]?.display_name || 'Alguien';
  }

  function preview(m) {
    switch (m.type) {
      case 'image': return 'Foto' + (m.body ? ': ' + m.body : '');
      case 'video': return 'Video' + (m.body ? ': ' + m.body : '');
      case 'contact': try { return 'Contacto: ' + JSON.parse(m.body).name; } catch { return 'Contacto'; }
      case 'location': return 'Ubicación';
      case 'audio': return 'Nota de voz';
      case 'file': return 'Archivo: ' + (m.fileName || '');
      default: return m.body || '';
    }
  }

  // Aviso push a los demás miembros (sus teléfonos lo muestran solo si la app no está abierta)
  async function pushMessage(chatId, msg) {
    const { rows } = await q('SELECT is_group, name FROM chats WHERE id=$1', [chatId]);
    const chat = rows[0];
    const others = (await memberIds(chatId)).filter((id) => id !== msg.senderId);
    await pushToUsers(others, {
      type: 'message',
      chatId,
      messageId: msg.id,
      title: chat?.is_group ? chat.name : msg.senderName,
      body: (chat?.is_group ? `${msg.senderName}: ` : '') + preview(msg).slice(0, 300),
      sender: msg.senderName,
    }, 24 * 3600);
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
        if (!['text', 'image', 'video', 'audio', 'file', 'contact', 'location'].includes(type)) return reply({ error: 'Tipo inválido' });
        if (!(await isMember(chatId, me))) return reply({ error: 'No eres miembro' });
        let body = data.body ? String(data.body).slice(0, MAX_TEXT) : null;
        if (type === 'text' && !body?.trim()) return reply({ error: 'Mensaje vacío' });
        // Contacto y ubicación viajan como JSON validado en el texto del mensaje
        if (type === 'contact') {
          const c = data.contact || {};
          const name = String(c.name || '').trim().slice(0, 100);
          const phones = (Array.isArray(c.phones) ? c.phones : [c.phone]).map((p) => String(p || '').replace(/[^\d+#*() -]/g, '').trim().slice(0, 30)).filter(Boolean).slice(0, 5);
          if (!name && !phones.length) return reply({ error: 'Contacto vacío' });
          body = JSON.stringify({ name: name || phones[0], phones });
        }
        if (type === 'location') {
          const lat = Number(data.location?.lat), lng = Number(data.location?.lng);
          if (!(Math.abs(lat) <= 90 && Math.abs(lng) <= 180)) return reply({ error: 'Ubicación inválida' });
          const acc = Math.min(Math.round(Number(data.location?.accuracy) || 0), 100000);
          body = JSON.stringify({ lat: +lat.toFixed(6), lng: +lng.toFixed(6), accuracy: acc });
        }
        const fileUrl = data.fileUrl ? String(data.fileUrl) : null;
        const needsFile = ['image', 'video', 'audio', 'file'].includes(type);
        if (needsFile && !/^\/uploads\/[\w-]+(\.[a-z0-9]+)?$/.test(fileUrl || '')) return reply({ error: 'Archivo inválido' });

        const { rows } = await q(
          `INSERT INTO messages (chat_id, sender_id, type, body, file_url, file_name, file_size, mime, duration_ms)
           VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9) RETURNING *`,
          [chatId, me, type, body, needsFile ? fileUrl : null,
           data.fileName ? String(data.fileName).slice(0, 200) : null,
           Number(data.fileSize) || null,
           data.mime ? String(data.mime).slice(0, 100) : null,
           Number(data.durationMs) || null]
        );
        const msg = mapMessage({ ...rows[0], sender_name: await nameOf(me) });
        await q('UPDATE chat_members SET last_delivered=$3, last_read=$3 WHERE chat_id=$1 AND user_id=$2', [chatId, me, msg.id]);
        reply({ message: msg });
        await toChat(chatId, 'message:new', msg);
        pushMessage(chatId, msg).catch(console.error);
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

    // Nota de voz reproducida por alguien que no la envió
    socket.on('message:played', async ({ messageId } = {}) => {
      const id = Number(messageId);
      if (!Number.isSafeInteger(id)) return;
      const { rows } = await q(
        `SELECT m.chat_id FROM messages m JOIN chat_members cm ON cm.chat_id = m.chat_id AND cm.user_id = $2
         WHERE m.id = $1 AND m.type = 'audio' AND m.sender_id IS DISTINCT FROM $2`,
        [id, me]
      );
      if (!rows[0]) return;
      const { rowCount } = await q('INSERT INTO message_plays (message_id, user_id) VALUES ($1, $2) ON CONFLICT DO NOTHING', [id, me]);
      if (rowCount) await toChat(rows[0].chat_id, 'message:played', { chatId: rows[0].chat_id, messageId: id, userId: me });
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
      const call = { callId: String(d.callId), chatId, fromUserId: me, fromName: await nameOf(me), toUserId: to, video: !!d.video, sdp: d.sdp };
      io.to(`user:${to}`).emit('call:offer', call);
      // Queda "sonando" para que el otro la reciba aunque tenga la app cerrada (aviso push)
      addPendingCall(call);
    });
    // Llamadas que me están sonando (por si abrí la app desde la notificación)
    socket.on('call:pending', (_d, ack) => {
      if (typeof ack === 'function') ack(pendingCallsFor(me));
    });
    socket.on('call:answer', (d = {}) => {
      endPendingCall(String(d.callId));
      io.to(`user:${Number(d.toUserId)}`).emit('call:answer', { callId: d.callId, fromUserId: me, sdp: d.sdp });
      // Deja de sonar en mis otros dispositivos
      socket.to(`user:${me}`).emit('call:taken', { callId: d.callId });
    });
    socket.on('call:ice', (d = {}) => {
      // Guarda los candidatos del que llama mientras el otro todavía no contesta
      addIce(String(d.callId), me, d.candidate);
      io.to(`user:${Number(d.toUserId)}`).emit('call:ice', { callId: d.callId, fromUserId: me, candidate: d.candidate });
    });
    for (const ev of ['call:end', 'call:reject']) {
      socket.on(ev, (d = {}) => {
        endPendingCall(String(d.callId));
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
      const msg = mapMessage({ ...rows[0], sender_name: await nameOf(me) });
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
