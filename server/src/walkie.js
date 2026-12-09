// Walkie-talkie: cada chat es un "canal".
// - Cada usuario enciende o apaga el walkie dentro de un chat (un canal a la vez).
// - Todos los miembros ven quién lo tiene encendido.
// - Solo habla una persona a la vez (como un radio real): el servidor da el turno.
// - El audio viaja en pedacitos por Socket.IO y solo llega a quien lo tiene encendido.
import { q, isMember, memberIds } from './db.js';
import { pushToUsers } from './push.js';

const channels = new Map();   // chatId -> Map(userId -> socketId)
const floor = new Map();      // chatId -> { userId, socketId, timer }
const MAX_TALK_MS = 60_000;   // máximo por turno
const MAX_CHUNK = 16 * 1024;
const lastAlert = new Map(); // "chatId:userId" -> hora del último aviso (para no avisar de más)

export function setupWalkie(io) {
  const stateOf = (chatId) => ({
    chatId,
    on: [...(channels.get(chatId)?.keys() || [])],
    speakerId: floor.get(chatId)?.userId ?? null,
  });

  async function broadcast(chatId) {
    const state = stateOf(chatId);
    for (const uid of await memberIds(chatId)) io.to(`user:${uid}`).emit('walkie:state', state);
  }

  function releaseFloor(chatId) {
    const f = floor.get(chatId);
    if (!f) return false;
    clearTimeout(f.timer);
    floor.delete(chatId);
    return true;
  }

  // Apaga el walkie de un usuario en un chat (y le quita el turno si lo tenía)
  async function turnOff(chatId, userId) {
    const ch = channels.get(chatId);
    if (!ch?.has(userId)) return;
    const socketId = ch.get(userId);
    ch.delete(userId);
    if (!ch.size) channels.delete(chatId);
    if (floor.get(chatId)?.userId === userId) releaseFloor(chatId);
    io.to(socketId).emit('walkie:off', { chatId });
    await broadcast(chatId);
  }

  // Avisa a los demás del chat que alguien encendió el walkie (dentro de la app y con notificación)
  async function alertStarted(chatId, userId) {
    const key = `${chatId}:${userId}`;
    const now = Date.now();
    if (now - (lastAlert.get(key) || 0) < 60_000) return; // máximo un aviso por minuto
    lastAlert.set(key, now);
    const { rows } = await q(
      `SELECT c.is_group, c.name, u.display_name FROM chats c, users u WHERE c.id=$1 AND u.id=$2`,
      [chatId, userId]
    );
    if (!rows[0]) return;
    const name = rows[0].display_name;
    const listening = channels.get(chatId) || new Map();
    const others = (await memberIds(chatId)).filter((id) => id !== userId);
    for (const uid of others) io.to(`user:${uid}`).emit('walkie:started', { chatId, userId, name });
    // Notificación solo a quien todavía no lo tiene encendido en ese chat
    const toNotify = others.filter((id) => !listening.has(id));
    await pushToUsers(toNotify, {
      type: 'walkie',
      chatId,
      title: rows[0].is_group ? rows[0].name : name,
      body: rows[0].is_group ? `${name} encendió el walkie del grupo` : `${name} encendió el walkie contigo`,
    }, 600);
  }

  return function onConnection(socket) {
    const me = socket.user.id;

    // Estado de todos mis chats (para pintar quién tiene el walkie encendido)
    socket.on('walkie:list', async (_d, ack) => {
      if (typeof ack !== 'function') return;
      const res = [];
      for (const chatId of channels.keys()) if (await isMember(chatId, me)) res.push(stateOf(chatId));
      ack(res);
    });

    socket.on('walkie:on', async ({ chatId } = {}, ack) => {
      const reply = typeof ack === 'function' ? ack : () => {};
      chatId = Number(chatId);
      if (!(await isMember(chatId, me))) return reply({ error: 'No eres miembro' });
      // Un canal a la vez: apaga cualquier otro que tenga encendido
      for (const [cid, ch] of channels) if (cid !== chatId && ch.has(me)) await turnOff(cid, me);
      const ch = channels.get(chatId) || new Map();
      const prevSocket = ch.get(me);
      if (prevSocket && prevSocket !== socket.id) io.to(prevSocket).emit('walkie:off', { chatId, reason: 'other-device' });
      const wasOn = ch.has(me);
      ch.set(me, socket.id);
      channels.set(chatId, ch);
      reply(stateOf(chatId));
      await broadcast(chatId);
      if (!wasOn) alertStarted(chatId, me).catch(console.error);
    });

    socket.on('walkie:off', async ({ chatId } = {}) => {
      if (channels.get(Number(chatId))?.get(me) === socket.id) await turnOff(Number(chatId), me);
    });

    // Pedir el turno para hablar
    socket.on('walkie:talk:start', async ({ chatId } = {}, ack) => {
      const reply = typeof ack === 'function' ? ack : () => {};
      chatId = Number(chatId);
      if (channels.get(chatId)?.get(me) !== socket.id) return reply({ ok: false, error: 'Enciende el walkie primero' });
      const current = floor.get(chatId);
      if (current && current.userId !== me) return reply({ ok: false, speakerId: current.userId });
      if (current) clearTimeout(current.timer);
      floor.set(chatId, {
        userId: me,
        socketId: socket.id,
        timer: setTimeout(async () => { releaseFloor(chatId); await broadcast(chatId); }, MAX_TALK_MS),
      });
      reply({ ok: true, maxMs: MAX_TALK_MS });
      await broadcast(chatId);
    });

    socket.on('walkie:talk:end', async ({ chatId } = {}) => {
      chatId = Number(chatId);
      if (floor.get(chatId)?.socketId === socket.id) {
        releaseFloor(chatId);
        await broadcast(chatId);
      }
    });

    // Pedacito de audio en vivo: solo lo acepta de quien tiene el turno
    socket.on('walkie:audio', (meta, chunk) => {
      const chatId = Number(meta?.chatId);
      const f = floor.get(chatId);
      if (!f || f.socketId !== socket.id) return;
      if (!(chunk instanceof Buffer) || chunk.length > MAX_CHUNK) return;
      for (const [uid, sid] of channels.get(chatId) || []) {
        if (uid !== me) io.to(sid).emit('walkie:audio', { chatId, userId: me, seq: meta.seq }, chunk);
      }
    });

    socket.on('disconnect', async () => {
      for (const [chatId, ch] of [...channels]) {
        if (ch.get(me) === socket.id) await turnOff(chatId, me).catch(console.error);
      }
    });
  };
}
