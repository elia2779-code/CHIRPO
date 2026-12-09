// Llamadas que están sonando y todavía nadie contestó.
// Sirve para que un teléfono que estaba con la app cerrada (y la abre desde la notificación)
// pueda recibir la oferta de la llamada, y para cancelar el timbre en todos sus dispositivos.
import { pushToUsers } from './push.js';

const RING_MS = 45_000;
const pending = new Map(); // callId -> { callId, chatId, fromUserId, fromName, toUserId, video, sdp, ice, timer }
const earlyIce = new Map(); // candidatos que llegan antes de terminar de registrar la llamada

export function addIce(callId, fromUserId, candidate) {
  const call = pending.get(callId);
  if (call) {
    if (call.fromUserId === fromUserId && call.ice.length < 50) call.ice.push(candidate);
    return;
  }
  const early = earlyIce.get(callId) || { fromUserId, list: [] };
  if (early.fromUserId !== fromUserId || early.list.length >= 50) return;
  early.list.push(candidate);
  if (!earlyIce.has(callId)) setTimeout(() => earlyIce.delete(callId), 15_000);
  earlyIce.set(callId, early);
}

export function addPendingCall(call) {
  if (!call.callId || pending.has(call.callId)) return;
  const timer = setTimeout(() => endPendingCall(call.callId), RING_MS);
  const early = earlyIce.get(call.callId);
  const ice = early && early.fromUserId === call.fromUserId ? early.list : [];
  earlyIce.delete(call.callId);
  pending.set(call.callId, { ...call, ice, startedAt: Date.now(), timer });
  pushToUsers([call.toUserId], {
    type: 'call', callId: call.callId, chatId: call.chatId, fromUserId: call.fromUserId, fromName: call.fromName, video: call.video ? '1' : '0',
  }, 45);
}

export function getPendingCall(callId) {
  return pending.get(callId) || null;
}

// La llamada dejó de sonar (contestó, rechazó, colgó o se acabó el tiempo): apaga el timbre en los teléfonos del que recibe
export function endPendingCall(callId) {
  const call = pending.get(callId);
  if (!call) return null;
  clearTimeout(call.timer);
  pending.delete(callId);
  pushToUsers([call.toUserId], { type: 'call_end', callId }, 60);
  return call;
}

export function pendingCallsFor(userId) {
  return [...pending.values()]
    .filter((c) => c.toUserId === userId)
    .map(({ timer, ...c }) => c);
}
