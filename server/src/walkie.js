// Walkie-talkie: cada chat es un "canal".
// - Cada usuario enciende o apaga el walkie dentro de un chat (un canal a la vez).
// - Todos los miembros ven quién lo tiene encendido.
// - Solo habla una persona a la vez (como un radio real): el servidor da el turno.
// - El audio viaja en pedacitos por Socket.IO y solo llega a quien lo tiene encendido.
import fs from 'node:fs';
import path from 'node:path';
import { q, isMember, memberIds } from './db.js';
import { pushToUsers } from './push.js';

const channels = new Map();   // chatId -> Map(userId -> socketId)
const floor = new Map();      // chatId -> { userId, socketId, timer }
const MAX_TALK_MS = 60_000;   // máximo por turno
const MAX_CHUNK = 16 * 1024;
const lastAlert = new Map(); // "chatId:userId" -> hora del último aviso (para no avisar de más)
// Lo que se dice por el walkie se guarda 24 horas para volver a escucharlo.
// Va al disco (carpeta oculta dentro de los archivos subidos, que no se sirve por la web),
// así sigue ahí aunque el servidor se reinicie.
export const KEEP_MS = 24 * 60 * 60_000;
const RATE = 16000;                     // 1 byte por muestra (µ-law, 16 kHz)
const MAX_CLIPS = 500, MAX_TOTAL = 1024 * 1024 * 1024; // por chat / en total (1 GB)
const CLIP_DIR = path.join(process.env.UPLOAD_DIR || path.resolve('uploads'), '.walkie');
const clips = new Map();                // chatId -> [{ id, chatId, userId, at, ms, size }]
let clipSeq = Date.now();
const fileOf = (c) => path.join(CLIP_DIR, `${c.id}-${c.chatId}-${c.userId}-${c.at}-${c.ms}.ulaw`);

// Al arrancar: recupera los que ya estaban guardados
function loadClips() {
  fs.mkdirSync(CLIP_DIR, { recursive: true });
  for (const name of fs.readdirSync(CLIP_DIR)) {
    const m = /^(\d+)-(\d+)-(\d+)-(\d+)-(\d+)\.ulaw$/.exec(name);
    const file = path.join(CLIP_DIR, name);
    if (!m) { if (name.endsWith('.tmp')) fs.rm(file, { force: true }, () => {}); continue; }
    const [id, chatId, userId, at, ms] = m.slice(1).map(Number);
    let size = 0;
    try { size = fs.statSync(file).size; } catch { continue; }
    const list = clips.get(chatId) || [];
    list.push({ id, chatId, userId, at, ms, size });
    clips.set(chatId, list);
    if (id >= clipSeq) clipSeq = id;
  }
  for (const list of clips.values()) list.sort((a, b) => a.id - b.id);
}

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

  try { loadClips(); } catch (e) { console.error('walkie: no pude leer los guardados', e.message); }
  const drop = (c) => fs.rm(fileOf(c), { force: true }, () => {});

  const metaOf = (c) => ({ id: c.id, chatId: c.chatId, userId: c.userId, at: c.at, ms: c.ms, expiresIn: Math.max(0, c.at + KEEP_MS - Date.now()) });
  function prune() {
    const now = Date.now();
    let total = 0;
    for (const [chatId, list] of clips) {
      const keep = list.filter((c) => now - c.at < KEEP_MS);
      for (const c of list) if (!keep.includes(c)) drop(c);
      if (keep.length) clips.set(chatId, keep); else clips.delete(chatId);
      for (const c of keep) total += c.size;
    }
    // Límite de memoria: se quitan los más viejos de todos los chats
    while (total > MAX_TOTAL) {
      let oldest = null;
      for (const list of clips.values()) if (list[0] && (!oldest || list[0].at < oldest.at)) oldest = list[0];
      if (!oldest) break;
      const list = clips.get(oldest.chatId); list.shift(); total -= oldest.size; drop(oldest);
      if (!list.length) clips.delete(oldest.chatId);
    }
  }
  setInterval(prune, 60_000).unref();

  // Termina un turno: si se dijo algo (más de un cuarto de segundo), se guarda para volver a escucharlo
  async function saveClip(chatId, f) {
    const bytes = f.chunks.reduce((n, b) => n + b.length, 0);
    if (bytes < RATE / 4) return;
    const c = { id: ++clipSeq, chatId, userId: f.userId, at: f.startedAt, ms: Math.round((bytes / RATE) * 1000), size: bytes };
    const tmp = fileOf(c) + '.tmp';
    await fs.promises.mkdir(CLIP_DIR, { recursive: true });
    await fs.promises.writeFile(tmp, Buffer.concat(f.chunks));
    await fs.promises.rename(tmp, fileOf(c));
    const list = clips.get(chatId) || [];
    list.push(c);
    while (list.length > MAX_CLIPS) drop(list.shift());
    clips.set(chatId, list);
    prune();
    for (const uid of await memberIds(chatId)) io.to(`user:${uid}`).emit('walkie:clip', metaOf(c));
  }

  // cancel: quien hablaba lo canceló, no se guarda para volver a escucharlo
  function releaseFloor(chatId, cancel = false) {
    const f = floor.get(chatId);
    if (!f) return false;
    clearTimeout(f.timer);
    floor.delete(chatId);
    if (!cancel) saveClip(chatId, f).catch(console.error);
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

  // Cuando sacan a alguien de un grupo: se le apaga el walkie de ese chat
  onConnection.kick = (chatId, userId) => turnOff(chatId, userId);
  return onConnection;
  function onConnection(socket) {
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

    // Lo dicho en las últimas 24 horas (aunque el walkie esté apagado)
    socket.on('walkie:clips', async ({ chatId } = {}, ack) => {
      if (typeof ack !== 'function') return;
      chatId = Number(chatId);
      if (!(await isMember(chatId, me))) return ack([]);
      prune();
      ack((clips.get(chatId) || []).map(metaOf));
    });
    socket.on('walkie:clip:get', async ({ id } = {}, ack) => {
      if (typeof ack !== 'function') return;
      for (const [chatId, list] of clips) {
        const c = list.find((x) => x.id === Number(id));
        if (!c) continue;
        if (!(await isMember(chatId, me)) || Date.now() - c.at >= KEEP_MS) break;
        try { return ack({ data: await fs.promises.readFile(fileOf(c)) }); } catch { break; }
      }
      ack({ error: 'Ya no está disponible' });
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
        chunks: current ? current.chunks : [],
        bytes: current ? current.bytes : 0,
        startedAt: current ? current.startedAt : Date.now(),
        timer: setTimeout(async () => { releaseFloor(chatId); await broadcast(chatId); }, MAX_TALK_MS),
      });
      reply({ ok: true, maxMs: MAX_TALK_MS });
      await broadcast(chatId);
    });

    socket.on('walkie:talk:end', async ({ chatId, cancel } = {}) => {
      chatId = Number(chatId);
      if (floor.get(chatId)?.socketId === socket.id) {
        releaseFloor(chatId, cancel === true);
        await broadcast(chatId);
      }
    });

    // Pedacito de audio en vivo: solo lo acepta de quien tiene el turno
    socket.on('walkie:audio', (meta, chunk) => {
      const chatId = Number(meta?.chatId);
      const f = floor.get(chatId);
      if (!f || f.socketId !== socket.id) return;
      if (!(chunk instanceof Buffer) || chunk.length > MAX_CHUNK) return;
      if (f.bytes + chunk.length <= (MAX_TALK_MS / 1000 + 2) * RATE) { f.chunks.push(Buffer.from(chunk)); f.bytes += chunk.length; }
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
