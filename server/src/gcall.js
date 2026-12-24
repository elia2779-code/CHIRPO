// Llamadas y videollamadas de grupo.
// Cada persona se conecta directamente con cada una de las demás (WebRTC "en malla"):
// el servidor solo dice quién está en la llamada y reenvía la señalización. El audio y el video
// no pasan por aquí. Por eso hay un máximo de personas: cada teléfono envía su cámara a todos.
import { q, isMember, memberIds, mapMessage } from './db.js';
import { pushToUsers } from './push.js';

export const MAX_PEOPLE = 8;
const RING_MS = 45_000;

export function setupGroupCalls(io) {
  const rooms = new Map(); // chatId -> { callId, video, startedBy, startedAt, talkingSince, peers: Map(userId -> socketId) }

  const stateOf = (chatId) => {
    const r = rooms.get(chatId);
    return r
      ? { chatId, active: true, callId: r.callId, video: r.video, startedBy: r.startedBy, startedAt: r.startedAt, peers: [...r.peers.keys()] }
      : { chatId, active: false, peers: [] };
  };
  async function broadcast(chatId) {
    const st = stateOf(chatId);
    for (const uid of await memberIds(chatId)) io.to(`user:${uid}`).emit('gcall:state', st);
  }
  const nameOf = async (id) => (await q('SELECT display_name FROM users WHERE id=$1', [id])).rows[0]?.display_name || 'Alguien';

  // La llamada se queda sin nadie: queda en el chat como "Llamada de grupo" con su duración (o perdida)
  async function finish(chatId) {
    const r = rooms.get(chatId);
    if (!r) return;
    rooms.delete(chatId);
    const ms = r.talkingSince ? Date.now() - r.talkingSince : 0;
    try {
      const { rows } = await q(
        `INSERT INTO messages (chat_id, sender_id, type, body, duration_ms) VALUES ($1,$2,'call',$3,$4)
         RETURNING *, (SELECT display_name FROM users WHERE id=$2) AS sender_name`,
        [chatId, r.startedBy, r.video ? 'video' : 'voz', ms]
      );
      const msg = mapMessage(rows[0]);
      for (const uid of await memberIds(chatId)) io.to(`user:${uid}`).emit('message:new', msg);
    } catch (e) { console.error('registro de llamada de grupo:', e.message); }
  }

  async function leave(chatId, userId, socketId) {
    const r = rooms.get(chatId);
    if (!r || r.peers.get(userId) !== socketId) return;
    r.peers.delete(userId);
    for (const sid of r.peers.values()) io.to(sid).emit('gcall:left', { chatId, userId });
    if (!r.peers.size) await finish(chatId);
    await broadcast(chatId);
  }

  // Cuando sacan a alguien de un grupo: sale de la llamada de ese grupo
  onConnection.kick = async (chatId, userId) => {
    const sid = rooms.get(chatId)?.peers.get(userId);
    if (sid) await leave(chatId, userId, sid);
  };
  return onConnection;
  function onConnection(socket) {
    const me = socket.user.id;

    // Llamadas de grupo en curso en mis chats (al abrir la app)
    socket.on('gcall:list', async (_d, ack) => {
      if (typeof ack !== 'function') return;
      const res = [];
      for (const chatId of rooms.keys()) if (await isMember(chatId, me)) res.push(stateOf(chatId));
      ack(res);
    });

    // Empezar o unirse. Responde con quién ya está dentro: el que entra llama a cada uno.
    socket.on('gcall:join', async ({ chatId, video } = {}, ack) => {
      const reply = typeof ack === 'function' ? ack : () => {};
      chatId = Number(chatId);
      try {
        const { rows } = await q('SELECT is_group, name FROM chats WHERE id=$1', [chatId]);
        if (!rows[0]?.is_group || !(await isMember(chatId, me))) return reply({ error: 'No eres miembro de este grupo' });
        let r = rooms.get(chatId);
        const isNew = !r;
        if (isNew) {
          r = { callId: `g${chatId}-${Date.now().toString(36)}`, video: !!video, startedBy: me, startedAt: Date.now(), talkingSince: 0, peers: new Map() };
          rooms.set(chatId, r);
        }
        const old = r.peers.get(me);
        if (!old && r.peers.size >= MAX_PEOPLE) {
          if (isNew) rooms.delete(chatId);
          return reply({ error: `La llamada está llena (máximo ${MAX_PEOPLE} personas)` });
        }
        if (old && old !== socket.id) io.to(old).emit('gcall:kicked', { chatId }); // entró desde otro dispositivo
        const others = [...r.peers.keys()].filter((id) => id !== me);
        r.peers.set(me, socket.id);
        if (r.peers.size >= 2 && !r.talkingSince) r.talkingSince = Date.now();
        reply({ callId: r.callId, video: r.video, startedBy: r.startedBy, peers: others });
        for (const id of others) io.to(r.peers.get(id)).emit('gcall:joined', { chatId, userId: me });
        await broadcast(chatId);
        if (isNew) {
          const name = await nameOf(me);
          const ring = { chatId, callId: r.callId, fromUserId: me, fromName: name, groupName: rows[0].name, video: r.video };
          const rest = (await memberIds(chatId)).filter((id) => id !== me);
          for (const id of rest) io.to(`user:${id}`).emit('gcall:ring', ring);
          // Con la app cerrada llega como aviso; al abrirla se ve la llamada en curso para unirse
          pushToUsers(rest, {
            type: 'message', chatId, title: rows[0].name,
            body: `${name} inició una ${r.video ? 'videollamada' : 'llamada'} de grupo. Abre el chat para unirte.`,
          }, Math.round(RING_MS / 1000)).catch(console.error);
        }
      } catch (e) {
        console.error(e);
        reply({ error: 'No se pudo entrar en la llamada' });
      }
    });

    // Oferta, respuesta, candidatos o estado de cámara/micrófono: solo entre dos personas de la misma llamada
    socket.on('gcall:signal', ({ chatId, to, data } = {}) => {
      const r = rooms.get(Number(chatId));
      if (!r || r.peers.get(me) !== socket.id) return;
      const sid = r.peers.get(Number(to));
      if (!sid || !data || typeof data !== 'object' || JSON.stringify(data).length > 20_000) return;
      io.to(sid).emit('gcall:signal', { chatId: Number(chatId), from: me, data });
    });

    socket.on('gcall:leave', ({ chatId } = {}) => leave(Number(chatId), me, socket.id).catch(console.error));

    socket.on('disconnect', async () => {
      for (const [chatId, r] of [...rooms]) if (r.peers.get(me) === socket.id) await leave(chatId, me, socket.id).catch(console.error);
    });
  };
}
