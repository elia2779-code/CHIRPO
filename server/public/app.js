'use strict';

// ======================= Estado =======================
const S = {
  token: localStorage.getItem('token'),
  me: null,
  chats: new Map(),        // id -> chat
  messages: new Map(),     // chatId -> [mensajes]
  hasMore: new Map(),      // chatId -> bool
  current: null,           // chatId abierto
  online: new Set(),
  typing: new Map(),       // chatId -> Map(userId -> {name, timer})
  socket: null,
  users: new Map(),        // userId -> { displayName, avatarUrl, about, username }
  nativeVisible: true,     // en la APK: si la app está en pantalla
  pushToken: null,
};
const $ = (id) => document.getElementById(id);

// ======================= Utilidades =======================
const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const linkify = (s) => esc(s).replace(/(https?:\/\/[^\s<]+)/g, '<a href="$1" target="_blank" rel="noopener">$1</a>');
const initials = (n) => (n || '?').trim().split(/\s+/).slice(0, 2).map((w) => w[0]).join('');
const COLORS = ['#f97316', '#53bdeb', '#ff7a59', '#a17fd8', '#e5a00d', '#fc6c85', '#35cd96', '#6bcbef', '#e542a3', '#7f66ff'];
const colorFor = (id) => COLORS[Math.abs(Number(id) || 0) % COLORS.length];
const fmtTime = (d) => new Date(d).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' });
const fmtDur = (ms) => { const s = Math.round((ms || 0) / 1000); return `${Math.floor(s / 60)}:${String(s % 60).padStart(2, '0')}`; };
const fmtSize = (b) => (b > 1048576 ? (b / 1048576).toFixed(1) + ' MB' : Math.max(1, Math.round(b / 1024)) + ' KB');
const sameDay = (a, b) => new Date(a).toDateString() === new Date(b).toDateString();
function fmtDay(d) {
  const t = new Date(); const y = new Date(); y.setDate(t.getDate() - 1);
  if (sameDay(d, t)) return 'Hoy';
  if (sameDay(d, y)) return 'Ayer';
  return new Date(d).toLocaleDateString([], { day: 'numeric', month: 'long', year: 'numeric' });
}
function fmtListTime(d) {
  if (!d) return '';
  if (sameDay(d, new Date())) return fmtTime(d);
  const y = new Date(); y.setDate(y.getDate() - 1);
  if (sameDay(d, y)) return 'Ayer';
  return new Date(d).toLocaleDateString([], { day: '2-digit', month: '2-digit', year: '2-digit' });
}
function setAvatar(el, name, id, isOnline = false) {
  const url = id > 0 ? S.users.get(id)?.avatarUrl : null;
  el.textContent = url ? '' : initials(name);
  el.style.background = url ? `#ddd url("${url}") center/cover no-repeat` : colorFor(id);
  el.classList.toggle('has-photo', !!url);
  el.classList.toggle('online', isOnline);
}
function rememberUsers(list) {
  for (const u of list || []) if (u?.id) S.users.set(u.id, { ...(S.users.get(u.id) || {}), ...u });
}
const isVisible = () => !document.hidden && S.nativeVisible;
const parseJson = (t) => { try { return JSON.parse(t); } catch { return null; } };

// Mapita con teselas de OpenStreetMap centrado en el punto (sin claves ni servicios de pago)
function mapBox(lat, lng, zoom = 16) {
  if (!Number.isFinite(lat) || !Number.isFinite(lng)) return '';
  const n = 2 ** zoom;
  const px = ((lng + 180) / 360) * n * 256;
  const rad = (lat * Math.PI) / 180;
  const py = ((1 - Math.log(Math.tan(rad) + 1 / Math.cos(rad)) / Math.PI) / 2) * n * 256;
  const W = 260, H = 160, left = px - W / 2, top = py - H / 2;
  let tiles = '';
  for (let tx = Math.floor(left / 256); tx <= Math.floor((left + W) / 256); tx++) {
    for (let ty = Math.floor(top / 256); ty <= Math.floor((top + H) / 256); ty++) {
      const x = ((tx % n) + n) % n;
      tiles += `<img class="tile" alt="" loading="lazy" src="https://tile.openstreetmap.org/${zoom}/${x}/${ty}.png" style="left:${Math.round(tx * 256 - left)}px;top:${Math.round(ty * 256 - top)}px">`;
    }
  }
  return `<span class="map-box">${tiles}<span class="pin"><svg viewBox="0 0 24 24"><path fill="currentColor" d="M12 2a7 7 0 0 0-7 7c0 5.3 7 13 7 13s7-7.7 7-13a7 7 0 0 0-7-7zm0 9.5a2.5 2.5 0 1 1 0-5 2.5 2.5 0 0 1 0 5z"/></svg></span><span class="attr">© OpenStreetMap</span></span>`;
}

async function api(path, opts = {}) {
  const headers = { ...(opts.headers || {}) };
  if (S.token) headers.Authorization = `Bearer ${S.token}`;
  if (opts.json) { headers['Content-Type'] = 'application/json'; opts.body = JSON.stringify(opts.json); }
  const res = await fetch(`/api${path}`, { ...opts, headers });
  const data = await res.json().catch(() => ({}));
  if (res.status === 401 && S.me) logout();
  if (!res.ok) throw new Error(data.error || 'Error de red');
  return data;
}

// Datos de un chat vistos por mí
const otherMember = (chat) => chat.members.find((m) => m.id !== S.me.id);
const chatTitle = (chat) => (chat.isGroup ? chat.name : otherMember(chat)?.displayName || 'Chat');
const chatAvatarId = (chat) => (chat.isGroup ? -chat.id : otherMember(chat)?.id);

// ======================= Acceso =======================
let registering = false;
$('auth-toggle').onclick = (e) => {
  e.preventDefault();
  registering = !registering;
  $('auth-title').textContent = registering ? 'Crear cuenta' : 'Iniciar sesión';
  $('auth-submit').textContent = registering ? 'Registrarme' : 'Entrar';
  $('auth-toggle').textContent = registering ? '¿Ya tienes cuenta? Inicia sesión' : '¿No tienes cuenta? Regístrate';
  $('auth-display').classList.toggle('hidden', !registering);
  $('auth-error').textContent = '';
};
$('auth-form').onsubmit = async (e) => {
  e.preventDefault();
  $('auth-error').textContent = '';
  try {
    const data = await api(registering ? '/register' : '/login', {
      method: 'POST',
      json: { username: $('auth-user').value, password: $('auth-pass').value, displayName: $('auth-display').value },
    });
    S.token = data.token;
    localStorage.setItem('token', data.token);
    await start();
  } catch (err) { $('auth-error').textContent = err.message; }
};
$('btn-logout').onclick = () => { if (confirm('¿Cerrar sesión?')) logout(); };
async function logout() {
  try {
    if (S.pushToken) await api('/push/token', { method: 'DELETE', json: { token: S.pushToken } });
  } catch {}
  if (Native) await Native.call('clearSession').catch(() => {});
  localStorage.removeItem('token');
  location.reload();
}

// ======================= Arranque =======================
async function start() {
  try { S.me = await api('/me'); } catch { S.token = null; localStorage.removeItem('token'); return showAuth(); }
  $('auth').classList.add('hidden');
  $('app').classList.remove('hidden');
  rememberUsers([S.me]);
  setAvatar($('me-avatar'), S.me.displayName, S.me.id);

  const chats = await api('/chats');
  chats.forEach((c) => { S.chats.set(c.id, c); rememberUsers(c.members); });
  renderChatList();
  connectSocket();
  if (Native) startNative();
  else {
    try { if ('Notification' in window && Notification.permission === 'default') Notification.requestPermission()?.catch?.(() => {}); } catch {}
    if ('serviceWorker' in navigator) navigator.serviceWorker.register('/sw.js').catch(() => {});
  }
}
function showAuth() { $('auth').classList.remove('hidden'); $('app').classList.add('hidden'); }

function connectSocket() {
  const sk = (S.socket = io({ auth: { token: S.token } }));
  W.bind(sk);
  sk.on('connect', () => sk.emit('presence:list', null, (ids) => { S.online = new Set(ids); renderChatList(); renderHeader(); }));
  sk.on('connect', () => sync());
  sk.on('connect_error', (e) => { if (e.message === 'No autorizado') logout(); });
  sk.on('message:new', onMessage);
  sk.on('chat:new', (chat) => { S.chats.set(chat.id, chat); rememberUsers(chat.members); renderChatList(); });
  sk.on('user:updated', onUserUpdated);
  sk.on('receipt', onReceipt);
  sk.on('message:played', onPlayed);
  sk.on('typing', onTyping);
  sk.on('presence', ({ userId, online, lastSeen }) => {
    online ? S.online.add(userId) : S.online.delete(userId);
    for (const c of S.chats.values()) { const m = c.members.find((x) => x.id === userId); if (m && lastSeen) m.lastSeen = lastSeen; }
    renderChatList(); renderHeader();
  });
  Call.bind(sk);
}

// ======================= Lista de chats =======================
function previewText(m) {
  if (!m) return '';
  const who = m.senderId === S.me.id ? 'Tú: ' : '';
  switch (m.type) {
    case 'image': return who + 'Foto';
    case 'audio': return who + `Nota de voz (${fmtDur(m.durationMs)})`;
    case 'file': return who + (m.fileName || 'Archivo');
    case 'video': return who + 'Video';
    case 'contact': return who + 'Contacto: ' + (parseJson(m.body)?.name || '');
    case 'location': return who + 'Ubicación';
    case 'call': return `Llamada de ${m.body}${m.durationMs ? ' · ' + fmtDur(m.durationMs) : ' perdida'}`;
    default: return who + m.body;
  }
}
function renderChatList() {
  const list = $('chat-list');
  const chats = [...S.chats.values()].sort((a, b) =>
    new Date(b.lastMessage?.createdAt || b.createdAt) - new Date(a.lastMessage?.createdAt || a.createdAt));
  if (!chats.length) { list.innerHTML = '<li class="hint">Busca a alguien por su usuario para empezar</li>'; return; }
  list.innerHTML = '';
  for (const c of chats) {
    const li = document.createElement('li');
    li.className = (c.id === S.current ? 'active ' : '') + (c.unread ? 'unread' : '');
    const typing = W.speakingText(c.id) || typingText(c.id);
    li.innerHTML = `<span class="avatar"></span>
      <div class="info">
        <div class="top"><span class="name">${esc(chatTitle(c))}${W.othersOn(c.id).length ? `<span class="wk" title="Walkie encendido">${RADIO_SVG}</span>` : ''}</span><span class="time">${fmtListTime(c.lastMessage?.createdAt)}</span></div>
        <div class="bottom"><span class="preview">${typing ? `<i style="color:var(--accent)">${esc(typing)}</i>` : esc(previewText(c.lastMessage))}</span>
        ${c.unread ? `<span class="badge">${c.unread}</span>` : ''}</div>
      </div>`;
    setAvatar(li.querySelector('.avatar'), chatTitle(c), chatAvatarId(c), !c.isGroup && S.online.has(otherMember(c)?.id));
    li.onclick = () => openChat(c.id);
    list.appendChild(li);
  }
}

// Búsqueda de usuarios para iniciar chat
let searchTimer;
$('search').oninput = () => {
  clearTimeout(searchTimer);
  const term = $('search').value.trim();
  if (!term) { $('search-results').classList.add('hidden'); $('chat-list').classList.remove('hidden'); return; }
  searchTimer = setTimeout(async () => {
    const users = await api(`/users/search?q=${encodeURIComponent(term)}`);
    rememberUsers(users);
    const ul = $('search-results');
    ul.innerHTML = users.length ? '' : '<li class="hint">Nadie con ese nombre</li>';
    for (const u of users) {
      const li = document.createElement('li');
      li.innerHTML = `<span class="avatar"></span><div class="info"><div class="name">${esc(u.displayName)}</div><div class="preview">@${esc(u.username)}</div></div>`;
      setAvatar(li.querySelector('.avatar'), u.displayName, u.id);
      li.onclick = async () => {
        const chat = await api('/chats', { method: 'POST', json: { userId: u.id } });
        S.chats.set(chat.id, chat);
        $('search').value = '';
        $('search').oninput();
        renderChatList();
        openChat(chat.id);
      };
      ul.appendChild(li);
    }
    ul.classList.remove('hidden');
    $('chat-list').classList.add('hidden');
  }, 250);
};

// ======================= Grupos =======================
const groupSel = new Map();
$('btn-new-group').onclick = () => {
  groupSel.clear(); renderChips();
  $('group-name').value = ''; $('group-search').value = ''; $('group-results').innerHTML = ''; $('group-error').textContent = '';
  showModal('group-modal');
  $('group-name').focus();
};
$('group-cancel').onclick = () => hideModal('group-modal');
function renderChips() {
  $('group-chips').innerHTML = '';
  for (const [id, name] of groupSel) {
    const s = document.createElement('span');
    s.className = 'chip'; s.textContent = name + ' ×';
    s.onclick = () => { groupSel.delete(id); renderChips(); };
    $('group-chips').appendChild(s);
  }
}
let gTimer;
$('group-search').oninput = () => {
  clearTimeout(gTimer);
  gTimer = setTimeout(async () => {
    const term = $('group-search').value.trim();
    if (!term) return ($('group-results').innerHTML = '');
    const users = await api(`/users/search?q=${encodeURIComponent(term)}`);
    rememberUsers(users);
    $('group-results').innerHTML = '';
    for (const u of users) {
      const li = document.createElement('li');
      li.innerHTML = `<span class="avatar"></span><div class="info"><div class="name">${esc(u.displayName)}</div><div class="preview">@${esc(u.username)}</div></div>`;
      setAvatar(li.querySelector('.avatar'), u.displayName, u.id);
      li.onclick = () => { groupSel.set(u.id, u.displayName); renderChips(); };
      $('group-results').appendChild(li);
    }
  }, 250);
};
$('group-form').onsubmit = async (e) => {
  e.preventDefault();
  try {
    const chat = await api('/chats', { method: 'POST', json: { name: $('group-name').value, memberIds: [...groupSel.keys()] } });
    S.chats.set(chat.id, chat);
    hideModal('group-modal');
    renderChatList();
    openChat(chat.id);
  } catch (err) { $('group-error').textContent = err.message; }
};

// ======================= Conversación =======================
async function openChat(id) {
  if (S.current !== id) { Voice.pause(); Info.close(); }
  S.current = id;
  Back.push('chat', closeChat);
  const chat = S.chats.get(id);
  $('chat').classList.remove('empty');
  $('app').classList.add('in-chat');
  $('btn-voice').classList.toggle('hidden', chat.isGroup);
  $('btn-video').classList.toggle('hidden', chat.isGroup);
  renderHeader();
  if (!S.messages.has(id)) {
    $('messages').innerHTML = '';
    const msgs = await api(`/chats/${id}/messages?limit=50`);
    S.messages.set(id, msgs);
    S.hasMore.set(id, msgs.length === 50);
  }
  renderMessages(true);
  markRead();
  renderChatList();
  if (matchMedia('(min-width: 761px)').matches) $('text').focus();
}
function closeChat() {
  Voice.pause();
  S.current = null; $('app').classList.remove('in-chat'); $('chat').classList.add('empty'); renderChatList(); W.render();
  Back.drop('chat');
}
$('btn-back').onclick = closeChat;

function renderHeader() {
  const chat = S.chats.get(S.current);
  if (!chat) return;
  $('chat-name').textContent = chatTitle(chat);
  const other = otherMember(chat);
  setAvatar($('chat-avatar'), chatTitle(chat), chatAvatarId(chat), !chat.isGroup && S.online.has(other?.id));
  let status;
  const typing = typingText(chat.id);
  if (typing) status = typing;
  else if (chat.isGroup) status = chat.members.map((m) => (m.id === S.me.id ? 'Tú' : m.displayName)).join(', ');
  else if (S.online.has(other?.id)) status = 'en línea';
  else if (other?.lastSeen) status = `últ. vez ${fmtDay(other.lastSeen).toLowerCase()} a las ${fmtTime(other.lastSeen)}`;
  else status = '';
  const wk = W.othersOn(chat.id);
  if (!typing && wk.length) status += (status ? ' · ' : '') + (chat.isGroup ? `walkie: ${wk.length} encendido${wk.length > 1 ? 's' : ''}` : 'walkie encendido');
  $('chat-status').textContent = status;
  W.render();
  Info.head();
}

// Palomitas: ✓ enviado, ✓✓ entregado, ✓✓ naranja leído
function ticksFor(chat, m) {
  if (m.pending) return '<span class="ticks">&#128339;</span>';
  const others = chat.members.filter((x) => x.id !== S.me.id);
  if (others.length && others.every((x) => x.lastRead >= m.id)) return '<span class="ticks read">✓✓</span>';
  if (others.length && others.every((x) => x.lastDelivered >= m.id)) return '<span class="ticks">✓✓</span>';
  return '<span class="ticks">✓</span>';
}

// Nota de voz en naranja: en las mías, cuando todos la escucharon; en las demás, cuando la escuché yo
function isPlayed(chat, m) {
  if (m.type !== 'audio') return false;
  const by = m.playedBy || [];
  if (m.senderId !== S.me.id) return by.includes(S.me.id);
  const others = chat.members.filter((x) => x.id !== S.me.id);
  return others.length > 0 && others.every((x) => by.includes(x.id));
}

function messageHtml(chat, m, prev) {
  const mine = m.senderId === S.me.id;
  const first = !prev || prev.senderId !== m.senderId || !sameDay(prev.createdAt, m.createdAt) || prev.type === 'call';
  const sender = chat.isGroup && !mine && first && m.type !== 'call'
    ? `<div class="sender" style="color:${colorFor(m.senderId)}">${esc(m.senderName)}</div>` : '';
  const meta = `<span class="meta">${fmtTime(m.createdAt)}${mine && m.type !== 'call' ? ticksFor(chat, m) : ''}</span>`;
  let content;
  switch (m.type) {
    case 'image':
      content = `<img class="photo" src="${esc(m.fileUrl)}" alt="Foto" loading="lazy">${m.body ? `<div class="text">${linkify(m.body)}</div>` : ''}`; break;
    case 'audio':
      content = Voice.html(m); break;
    case 'file':
      content = `<a class="file" href="${esc(m.fileUrl)}" download="${esc(m.fileName)}" target="_blank">
        <svg viewBox="0 0 24 24"><path d="M14 2H6a2 2 0 0 0-2 2v16a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2V8zm-1 7V3.5L18.5 9z"/></svg>
        <span>${esc(m.fileName)}<small>${fmtSize(m.fileSize || 0)}</small></span></a>`; break;
    case 'video':
      content = `<video controls playsinline preload="metadata" src="${esc(m.fileUrl)}"></video>${m.body ? `<div class="text">${linkify(m.body)}</div>` : ''}`; break;
    case 'contact': {
      const c = parseJson(m.body) || {};
      const phone = (c.phones || [])[0] || '';
      content = `<div class="contact-card">
        <div class="top"><span class="avatar" style="background:${colorFor((c.name || '').length + 3)}">${esc(initials(c.name))}</span>
          <span><b>${esc(c.name || 'Contacto')}</b>${(c.phones || []).map((p) => `<small>${esc(p)}</small>`).join('')}</span></div>
        ${phone ? `<div class="acts"><a href="tel:${esc(phone.replace(/[^\d+]/g, ''))}">Llamar</a><button type="button" data-copy="${esc(phone)}">Copiar número</button></div>` : ''}
      </div>`; break;
    }
    case 'location': {
      const l = parseJson(m.body) || {};
      content = `<a class="loc-link" href="https://www.google.com/maps/search/?api=1&query=${l.lat},${l.lng}" target="_blank" rel="noopener">
        ${mapBox(l.lat, l.lng)}<small>Ver en el mapa${l.accuracy ? ` · ±${l.accuracy} m` : ''}</small></a>`; break;
    }
    case 'call': {
      const missed = !m.durationMs;
      content = `<div class="text">${m.body === 'video' ? 'Videollamada' : 'Llamada de voz'}${missed ? ' perdida' : ' · ' + fmtDur(m.durationMs)}</div>`; break;
    }
    default:
      content = `<div class="text">${linkify(m.body)}</div>`;
  }
  return `<div class="msg ${mine ? 'mine' : ''} ${first ? 'first' : ''} type-${m.type} ${m.pending ? 'pending' : ''} ${isPlayed(chat, m) ? 'played' : ''}" data-id="${m.id}">${sender}${content}${meta}</div>`;
}

function renderMessages(scrollToEnd = false) {
  const chat = S.chats.get(S.current);
  const list = S.messages.get(S.current) || [];
  const box = $('messages');
  const nearBottom = box.scrollHeight - box.scrollTop - box.clientHeight < 120;
  const prevHeight = box.scrollHeight, prevTop = box.scrollTop;
  let html = S.hasMore.get(S.current) ? '<button class="load-more" id="load-more">Cargar mensajes anteriores</button>' : '';
  list.forEach((m, i) => {
    const prev = list[i - 1];
    if (!prev || !sameDay(prev.createdAt, m.createdAt)) html += `<div class="day">${fmtDay(m.createdAt)}</div>`;
    html += messageHtml(chat, m, prev);
  });
  box.innerHTML = html;
  box.querySelectorAll('img.photo').forEach((img) => {
    img.onclick = () => {
      const m = (S.messages.get(S.current) || []).find((x) => x.id === Number(img.closest('.msg')?.dataset.id));
      Viewer.open(img.src, m ? `${m.senderId === S.me.id ? 'Tú' : m.senderName} · ${fmtDay(m.createdAt)} ${fmtTime(m.createdAt)}` : '');
    };
    img.onload = () => { if (scrollToEnd || nearBottom) box.scrollTop = box.scrollHeight; };
  });
  box.querySelectorAll('[data-copy]').forEach((b) => {
    b.onclick = async (e) => {
      e.preventDefault();
      try { await navigator.clipboard.writeText(b.dataset.copy); toastInfo('Número copiado'); } catch { prompt('Copia el número:', b.dataset.copy); }
    };
  });
  Voice.mount(box);
  const more = $('load-more');
  if (more) more.onclick = loadOlder;
  if (scrollToEnd || nearBottom) box.scrollTop = box.scrollHeight;
  else if (scrollToEnd === 'keep') box.scrollTop = box.scrollHeight - prevHeight + prevTop;
}


async function loadOlder() {
  const id = S.current;
  const list = S.messages.get(id);
  const older = await api(`/chats/${id}/messages?before=${list[0].id}&limit=50`);
  S.hasMore.set(id, older.length === 50);
  S.messages.set(id, [...older, ...list]);
  const box = $('messages');
  const fromBottom = box.scrollHeight - box.scrollTop;
  renderMessages(false);
  box.scrollTop = box.scrollHeight - fromBottom;
}

function markRead() {
  const chat = S.chats.get(S.current);
  const list = S.messages.get(S.current);
  if (!chat || !list?.length || !isVisible()) return;
  const last = list[list.length - 1];
  if (chat.unread || last.senderId !== S.me.id) S.socket?.emit('message:read', { chatId: chat.id, messageId: last.id });
  chat.unread = 0;
}
document.addEventListener('visibilitychange', () => { if (!document.hidden) { markRead(); renderChatList(); wakeUp(); } });

// ======================= Notas de voz =======================
// Un solo reproductor para todas, fuera de la lista: así redibujar el chat no corta el audio
const Voice = {
  audio: new Audio(),
  m: null,            // mensaje cargado en el reproductor
  pos: new Map(),     // id -> segundo donde se quedó
  waves: new Map(),   // archivo -> { path, seconds }
  queue: Promise.resolve(),
  drag: null,
  BARS: 40,

  html(m) {
    const path = this.waves.get(m.fileUrl)?.path || this.path([]);
    const svg = (cls) => `<svg class="v-bars ${cls}" viewBox="0 0 160 28" preserveAspectRatio="none" aria-hidden="true"><path d="${path}"/></svg>`;
    return `<div class="voice" data-voice="${m.id}">
      <span class="v-who"><span class="avatar"></span><svg class="v-mic" viewBox="0 0 24 24"><path d="M12 14a3 3 0 0 0 3-3V5a3 3 0 0 0-6 0v6a3 3 0 0 0 3 3zm5-3a5 5 0 0 1-10 0H5a7 7 0 0 0 6 6.9V21h2v-3.1A7 7 0 0 0 19 11z"/></svg></span>
      <button type="button" class="v-play" aria-label="Reproducir"><svg viewBox="0 0 24 24"><path class="i-play" d="M7 4v16l13-8z"/><path class="i-pause" d="M6 4h4.5v16H6zm7.5 0H18v16h-4.5z"/></svg></button>
      <div class="v-wave" role="slider" tabindex="0" aria-label="Posición" aria-valuemin="0" aria-valuemax="100">${svg('')}${svg('v-fill')}<span class="v-knob"></span></div>
      <span class="v-time"></span>
    </div>`;
  },
  // Una rayita por tramo; en silencio queda un punto
  path(levels) {
    const step = 160 / this.BARS;
    return Array.from({ length: this.BARS }, (_, i) => {
      const h = Math.max(0.01, (levels[i] || 0) * 24);
      return `M${(i * step + step / 2).toFixed(1)} ${(14 - h / 2).toFixed(2)}v${h.toFixed(2)}`;
    }).join('');
  },
  el(id) { return $('messages').querySelector(`.voice[data-voice="${id}"]`); },
  find(id) { return (S.messages.get(S.current) || []).find((x) => String(x.id) === String(id)); },
  // Las grabaciones del teléfono no traen la duración en el archivo: se usa la real (medida) o la que mandó quien grabó
  total(m) {
    const known = this.waves.get(m.fileUrl)?.seconds;
    if (known) return known;
    if (this.m?.id === m.id && Number.isFinite(this.audio.duration) && this.audio.duration > 0) return this.audio.duration;
    return (m.durationMs || 0) / 1000;
  },
  time(m) { return this.m?.id === m.id ? this.audio.currentTime : this.pos.get(m.id) || 0; },

  mount(box) {
    this.seen?.disconnect();
    this.seen = new IntersectionObserver((list) => {
      for (const e of list) if (e.isIntersecting) { this.seen.unobserve(e.target); this.loadWave(e.target.dataset.voice); }
    }, { root: box, rootMargin: '200px' });
    box.querySelectorAll('.voice').forEach((el) => {
      const m = this.find(el.dataset.voice);
      if (!m) return;
      setAvatar(el.querySelector('.avatar'), m.senderName || S.users.get(m.senderId)?.displayName, m.senderId);
      this.paint(m);
      if (!this.waves.has(m.fileUrl)) this.seen.observe(el);
    });
  },
  // Dibuja las ondas reales del audio, de una en una para no cargar el teléfono
  loadWave(id) {
    const m = this.find(id);
    if (!m || (m.fileSize || 0) > 4e6) return;
    this.queue = this.queue.then(async () => {
      if (!this.waves.has(m.fileUrl)) {
        const res = await fetch(m.fileUrl);
        if (!res.ok) return;
        const buf = await new OfflineAudioContext(1, 1, 8000).decodeAudioData(await res.arrayBuffer());
        const data = buf.getChannelData(0), size = data.length / this.BARS, levels = [];
        for (let i = 0; i < this.BARS; i++) {
          let sum = 0; const from = Math.floor(i * size), to = Math.max(from + 1, Math.floor((i + 1) * size));
          for (let k = from; k < to; k++) sum += (data[k] || 0) ** 2;
          levels.push(Math.sqrt(sum / (to - from)));
        }
        const max = Math.max(...levels, 0.01);
        this.waves.set(m.fileUrl, { path: this.path(levels.map((v) => (v / max < 0.06 ? 0 : (v / max) ** 0.7))), seconds: buf.duration });
      }
      this.el(m.id)?.querySelectorAll('.v-bars path').forEach((p) => p.setAttribute('d', this.waves.get(m.fileUrl).path));
      this.paint(m);
    }).catch(() => {}); // sin ondas se puede reproducir igual
  },

  paint(m, at = null) {
    const el = this.el(m.id);
    if (!el) return;
    const total = this.total(m), t = at ?? this.time(m), p = total ? Math.min(1, Math.max(0, t / total)) : 0;
    const playing = this.m?.id === m.id && !this.audio.paused;
    el.style.setProperty('--p', p.toFixed(4));
    el.classList.toggle('playing', playing);
    const label = fmtDur(playing || t > 0 ? Math.floor(Math.min(t, total || t)) * 1000 : Math.max(1, total) * 1000);
    const time = el.querySelector('.v-time');
    if (time.textContent !== label) {
      time.textContent = label;
      el.querySelector('.v-wave').setAttribute('aria-valuenow', Math.round(p * 100));
      el.querySelector('.v-play').setAttribute('aria-label', playing ? 'Pausar' : 'Reproducir');
    }
  },
  // Avanza en cada cuadro de pantalla con el tiempo real del audio
  loop() {
    cancelAnimationFrame(this.raf);
    const tick = () => {
      if (!this.m || this.audio.paused) return;
      if (this.drag?.id !== this.m.id) this.paint(this.m);
      this.raf = requestAnimationFrame(tick);
    };
    tick();
  },

  async toggle(id) {
    const m = this.find(id);
    if (!m || m.pending) return;
    if (this.m?.id === m.id) return this.audio.paused ? this.play(m) : this.audio.pause();
    this.load(m);
    const at = this.pos.get(m.id);
    if (at) await this.goTo(m, at);
    if (this.m?.id === m.id) this.play(m);
  },
  load(m) {
    const old = this.m;
    if (old) { this.pos.set(old.id, this.audio.currentTime); this.audio.pause(); }
    this.m = m;
    this.audio.src = m.fileUrl;
    if (old) this.paint(old);
  },
  play(m) {
    this.audio.play().catch((e) => {
      if (e.name === 'AbortError' || this.m?.id !== m.id) return;
      this.paint(m); toastInfo('No se pudo reproducir la nota de voz');
    });
  },
  pause() { this.audio.pause(); },
  wait(events, ready) {
    return new Promise((resolve) => {
      const done = () => { clearTimeout(timer); events.forEach((ev) => this.audio.removeEventListener(ev, check)); resolve(); };
      const check = () => { if (ready()) done(); };
      const timer = setTimeout(done, 4000);
      events.forEach((ev) => this.audio.addEventListener(ev, check));
      check();
    });
  },
  async goTo(m, seconds) {
    const a = this.audio, same = () => this.m?.id === m.id;
    this.seeking = true;
    try {
      await this.wait(['loadedmetadata', 'error', 'emptied'], () => a.readyState > 0 || a.error || !same());
      if (!same() || !a.readyState) return;
      // Sin duración en el archivo hay que llegar al final una vez para poder moverse dentro
      if (!Number.isFinite(a.duration)) {
        a.currentTime = 1e7;
        await this.wait(['durationchange', 'seeked', 'emptied'], () => Number.isFinite(a.duration) || !same());
        if (!same()) return;
      }
      a.currentTime = Math.min(seconds, Math.max(0, this.total(m) - 0.05));
      await this.wait(['seeked', 'emptied'], () => !a.seeking || !same());
    } finally { this.seeking = false; }
  },
  async seek(m, seconds) {
    if (this.m?.id !== m.id) { this.pos.set(m.id, seconds); this.paint(m); return; }
    const was = !this.audio.paused;
    this.audio.pause();
    await this.goTo(m, seconds);
    if (this.m?.id !== m.id) return;
    if (was) this.play(m); else this.paint(m);
  },
  markPlayed() {
    const m = this.m;
    if (m && m.senderId !== S.me.id && !(m.playedBy || []).includes(S.me.id)) S.socket?.emit('message:played', { messageId: m.id });
  },
  init() {
    const a = this.audio, box = $('messages');
    a.preload = 'auto';
    a.addEventListener('playing', () => { this.markPlayed(); this.loop(); });
    a.addEventListener('pause', () => { if (this.m && !this.seeking && !this.drag && !a.ended) this.paint(this.m); });
    a.addEventListener('ended', () => {
      if (this.seeking || !this.m) return;
      const m = this.m;
      this.m = null; this.pos.delete(m.id); a.removeAttribute('src'); a.load();
      this.paint(m);
    });
    box.addEventListener('click', (e) => {
      const b = e.target.closest('.v-play');
      if (b) this.toggle(b.closest('.voice').dataset.voice);
    });
    const at = (e, w) => { const r = w.getBoundingClientRect(); return Math.min(1, Math.max(0, (e.clientX - r.left) / r.width)); };
    box.addEventListener('pointerdown', (e) => {
      const w = e.target.closest('.v-wave'), m = w && this.find(w.closest('.voice').dataset.voice);
      if (!m || m.pending) return;
      w.setPointerCapture?.(e.pointerId);
      this.drag = { id: m.id, m, w, p: at(e, w) };
      this.paint(m, this.drag.p * this.total(m));
    });
    box.addEventListener('pointermove', (e) => {
      const d = this.drag;
      if (d) { d.p = at(e, d.w); this.paint(d.m, d.p * this.total(d.m)); }
    });
    for (const ev of ['pointerup', 'pointercancel']) box.addEventListener(ev, () => {
      const d = this.drag;
      if (!d) return;
      this.drag = null;
      if (ev === 'pointerup') this.seek(d.m, d.p * this.total(d.m)); else this.paint(d.m);
    });
    box.addEventListener('keydown', (e) => {
      const w = e.target.closest?.('.v-wave'), dir = { ArrowLeft: -1, ArrowRight: 1 }[e.key];
      const m = w && dir && this.find(w.closest('.voice').dataset.voice);
      if (!m) return;
      e.preventDefault();
      this.seek(m, Math.min(this.total(m), Math.max(0, this.time(m) + dir * 2)));
    });
  },
};
Voice.init();

// ======================= Ponerse al día =======================
// Lo que pasó mientras el teléfono estaba sin conexión no llega por el socket: hay que pedirlo
const Sync = { running: false, again: false, dirty: false };
async function sync() {
  if (Sync.running) { Sync.again = true; return; }
  Sync.running = true;
  try {
    let tries = 0;
    do { Sync.again = Sync.dirty = false; await syncNow(); } while ((Sync.again || Sync.dirty) && ++tries < 5);
  } catch (e) { console.warn('No se pudo actualizar:', e.message); }
  finally { Sync.running = false; }
}
async function syncNow() {
  const chats = await api('/chats');
  for (const c of chats) {
    const old = S.chats.get(c.id);
    rememberUsers(c.members);
    if (!old) { S.chats.set(c.id, c); continue; }
    // Un aviso en tiempo real pudo llegar antes que esta respuesta: gana lo más nuevo
    for (const m of c.members) {
      const o = old.members.find((x) => x.id === m.id);
      if (o) { m.lastDelivered = Math.max(m.lastDelivered, o.lastDelivered); m.lastRead = Math.max(m.lastRead, o.lastRead); }
    }
    if (old.lastMessage && (!c.lastMessage || old.lastMessage.id > c.lastMessage.id)) c.lastMessage = old.lastMessage;
    Object.assign(old, c);
  }
  for (const [id, list] of [...S.messages]) {
    // Los chats que no están abiertos se vuelven a cargar al entrar
    if (id !== S.current && !list.some((m) => m.pending)) { S.messages.delete(id); continue; }
    const fresh = await api(`/chats/${id}/messages?limit=50`);
    const key = () => list.map((m) => `${m.id}:${(m.playedBy || []).length}`).join();
    const before = key();
    const sent = list.filter((m) => !m.pending), pending = list.filter((m) => m.pending);
    const ids = new Set(fresh.map((m) => m.id));
    // Si faltan más de 50, los anteriores se piden con "Cargar mensajes anteriores"
    const gap = fresh.length === 50 && sent.length > 0 && sent[sent.length - 1].id < fresh[0].id;
    const merged = [...(gap ? [] : sent.filter((m) => !ids.has(m.id))), ...fresh].sort((a, b) => a.id - b.id);
    if (gap || !sent.length) S.hasMore.set(id, fresh.length === 50);
    list.splice(0, list.length, ...merged, ...pending); // la misma lista: los envíos en curso la siguen usando
    if (S.current !== id) continue;
    if (key() !== before) renderMessages(); else refreshTicks(S.chats.get(id));
  }
  // Ahora sí están en este teléfono: confirmar la entrega
  for (const c of S.chats.values()) {
    const mine = c.members.find((x) => x.id === S.me.id), last = c.lastMessage;
    if (mine && last && last.id > mine.lastDelivered) S.socket?.emit('message:delivered', { chatId: c.id, messageId: last.id });
  }
  markRead(); renderChatList();
  if (S.current) renderHeader();
}
// Al volver a la app la conexión puede parecer viva y estar muerta: se comprueba y, si no responde, se rehace
function wakeUp() {
  const sk = S.socket;
  if (!sk) return;
  sync();
  if (!sk.connected) { sk.connect(); return; }
  sk.timeout(4000).emit('presence:list', null, (err, ids) => {
    if (S.socket !== sk) return;
    if (err) { if (sk.connected) sk.disconnect().connect(); return; }
    S.online = new Set(ids); renderChatList(); renderHeader();
  });
}

// ======================= Eventos en tiempo real =======================
function onMessage(m) {
  Sync.dirty = true;
  let chat = S.chats.get(m.chatId);
  if (!chat) { api('/chats').then((cs) => { cs.forEach((c) => S.chats.set(c.id, c)); renderChatList(); }); return; }
  const list = S.messages.get(m.chatId);
  if (list && !list.some((x) => x.id === m.id)) list.push(m);
  chat.lastMessage = m;
  clearTyping(m.chatId, m.senderId);
  if (m.senderId !== S.me.id) {
    S.socket.emit('message:delivered', { chatId: m.chatId, messageId: m.id });
    if (S.current === m.chatId && isVisible()) markRead();
    else {
      chat.unread = (chat.unread || 0) + 1;
      notify(chat, m);
    }
  }
  if (S.current === m.chatId) renderMessages();
  renderChatList();
  Info.onMessage(m);
}

function onReceipt({ chatId, userId, lastDelivered, lastRead }) {
  const chat = S.chats.get(chatId);
  const mem = chat?.members.find((x) => x.id === userId);
  if (!mem) return;
  mem.lastDelivered = lastDelivered; mem.lastRead = lastRead;
  if (userId === S.me.id) return;
  if (S.current === chatId) refreshTicks(chat);
}
// Actualiza solo las palomitas sin redibujar todo
function refreshTicks(chat) {
  for (const el of $('messages').querySelectorAll('.msg.mine')) {
    const m = (S.messages.get(chat.id) || []).find((x) => x.id === Number(el.dataset.id));
    const t = el.querySelector('.ticks');
    if (m && t) t.outerHTML = ticksFor(chat, m);
  }
}

function onPlayed({ chatId, messageId, userId }) {
  const chat = S.chats.get(chatId);
  const m = (S.messages.get(chatId) || []).find((x) => x.id === messageId);
  if (!chat || !m) return;
  m.playedBy = [...new Set([...(m.playedBy || []), userId])];
  // Cambia solo el color: redibujar cortaría el audio que esté sonando
  if (S.current === chatId) $('messages').querySelector(`.msg[data-id="${messageId}"]`)?.classList.toggle('played', isPlayed(chat, m));
}
// Teclado del teléfono: la app ocupa solo la parte visible, para que siempre se vea lo que se escribe
(() => {
  const box = $('messages'), vv = window.visualViewport;
  let atEnd = true;
  const measure = () => { atEnd = box.scrollHeight - box.scrollTop - box.clientHeight < 120; };
  box.addEventListener('scroll', measure, { passive: true });
  // Si estaba al final del chat, sigue al final cuando el teclado aparece o se va
  new ResizeObserver(() => { if (atEnd) box.scrollTop = box.scrollHeight; }).observe(box);
  if (!vv) return;
  const fit = () => {
    if (vv.scale > 1.01) return; // con zoom no se toca
    const covered = window.innerHeight - vv.height > 80;
    document.documentElement.style.setProperty('--app-h', covered ? `${vv.height}px` : '100%');
    if (covered) window.scrollTo(0, 0);
  };
  vv.addEventListener('resize', fit);
  vv.addEventListener('scroll', fit);
})();

function typingText(chatId) {
  const map = S.typing.get(chatId);
  if (!map?.size) return '';
  const chat = S.chats.get(chatId);
  if (!chat?.isGroup) return 'escribiendo…';
  return [...map.values()].map((x) => x.name.split(' ')[0]).join(', ') + (map.size > 1 ? ' están' : ' está') + ' escribiendo…';
}
function onTyping({ chatId, userId, name, isTyping }) {
  if (!S.typing.has(chatId)) S.typing.set(chatId, new Map());
  const map = S.typing.get(chatId);
  clearTimeout(map.get(userId)?.timer);
  if (isTyping) map.set(userId, { name, timer: setTimeout(() => clearTyping(chatId, userId), 6000) });
  else map.delete(userId);
  renderChatList();
  if (S.current === chatId) renderHeader();
}
function clearTyping(chatId, userId) {
  const map = S.typing.get(chatId);
  if (map?.has(userId)) { clearTimeout(map.get(userId).timer); map.delete(userId); renderChatList(); if (S.current === chatId) renderHeader(); }
}

function notify(chat, m) {
  if (Native) {
    // Con Firebase el aviso lo manda el servidor; sin Firebase lo muestra la app si sigue viva en segundo plano
    if (!S.pushToken && !isVisible()) {
      Native.call('showMessageNotification', { chatId: chat.id, title: chatTitle(chat), body: (chat.isGroup ? m.senderName + ': ' : '') + previewText(m) }).catch(() => {});
    }
    return;
  }
  if (!('Notification' in window) || Notification.permission !== 'granted' || !document.hidden) return;
  const n = new Notification(chatTitle(chat), { body: (chat.isGroup ? m.senderName + ': ' : '') + previewText(m), tag: 'chat-' + chat.id, icon: '/icon-192.png' });
  n.onclick = () => { window.focus(); openChat(chat.id); n.close(); };
}

// ======================= Enviar =======================
let tempId = 0;
function sendMessage(payload) {
  const chatId = S.current;
  const local = { ...payload, id: `tmp${++tempId}`, chatId, senderId: S.me.id, senderName: S.me.displayName, createdAt: new Date().toISOString(), pending: true };
  if (payload.contact) local.body = JSON.stringify({ name: payload.contact.name || (payload.contact.phones || [])[0], phones: payload.contact.phones || [] });
  if (payload.location) local.body = JSON.stringify(payload.location);
  const list = S.messages.get(chatId);
  list.push(local);
  renderMessages(true);
  S.socket.timeout(15000).emit('message:send', { ...payload, chatId }, (err, res) => {
    const i = list.indexOf(local);
    if (err || res?.error) {
      if (i >= 0) list.splice(i, 1);
      alert(res?.error || 'No se pudo enviar el mensaje. Revisa tu conexión.');
    } else if (i >= 0) {
      if (list.some((x) => x.id === res.message.id)) list.splice(i, 1);
      else list[i] = res.message;
      S.chats.get(chatId).lastMessage = res.message;
    }
    if (S.current === chatId) renderMessages();
    renderChatList();
  });
}

const text = $('text');
let typingSent = false, typingTimer;
text.addEventListener('input', () => {
  text.style.height = 'auto';
  text.style.height = Math.min(text.scrollHeight, 120) + 'px';
  const has = text.value.trim().length > 0;
  $('btn-send').classList.toggle('hidden', !has);
  $('btn-mic').classList.toggle('hidden', has);
  if (!typingSent && has) { typingSent = true; S.socket.emit('typing', { chatId: S.current, isTyping: true }); }
  clearTimeout(typingTimer);
  typingTimer = setTimeout(stopTyping, 3000);
});
function stopTyping() {
  if (typingSent) { typingSent = false; S.socket.emit('typing', { chatId: S.current, isTyping: false }); }
}
text.addEventListener('keydown', (e) => {
  if (e.key === 'Enter' && !e.shiftKey && matchMedia('(min-width: 761px)').matches) { e.preventDefault(); sendText(); }
});
$('btn-send').onclick = sendText;
function sendText() {
  const body = text.value.trim();
  if (!body) return;
  text.value = '';
  text.dispatchEvent(new Event('input'));
  stopTyping();
  sendMessage({ type: 'text', body });
}

async function uploadFile(blob, name) {
  const fd = new FormData();
  fd.append('file', blob, name);
  const res = await fetch('/api/upload', { method: 'POST', headers: { Authorization: `Bearer ${S.token}` }, body: fd });
  const data = await res.json().catch(() => ({}));
  if (!res.ok) throw new Error(data.error || 'No se pudo subir el archivo');
  return data;
}

// ======================= Adjuntar (menú del clip) =======================
const attachMenu = $('attach-menu');
function closeAttach() { if (!attachMenu.classList.contains('hidden')) { attachMenu.classList.add('hidden'); Back.drop('attach'); } }
$('btn-attach').onclick = (e) => {
  e.stopPropagation();
  if (attachMenu.classList.contains('hidden')) { attachMenu.classList.remove('hidden'); Back.push('attach', closeAttach); } else closeAttach();
};
document.addEventListener('click', (e) => { if (!attachMenu.contains(e.target)) closeAttach(); });
attachMenu.querySelectorAll('[data-attach]').forEach((b) => {
  b.onclick = () => {
    closeAttach();
    ({ document: () => $('file-input').click(), gallery: () => $('gallery-input').click(), contact: pickContact, location: shareLocation })[b.dataset.attach]();
  };
});

async function sendFile(file, type) {
  try {
    toastInfo(`Enviando ${file.name || 'archivo'}…`);
    const up = await uploadFile(file, file.name);
    sendMessage({ type, fileUrl: up.url, fileName: up.name, fileSize: up.size, mime: up.mime });
  } catch (err) { alert(err.message); }
}

// Documento: se envía como archivo (aunque sea una foto, como en WhatsApp)
$('file-input').onchange = () => {
  const file = $('file-input').files[0];
  $('file-input').value = '';
  if (file) sendFile(file, 'file');
};

// Galería: fotos y videos (puedes elegir varios)
$('gallery-input').onchange = async () => {
  const files = [...$('gallery-input').files];
  $('gallery-input').value = '';
  for (const f of files) await sendFile(f, f.type.startsWith('video/') ? 'video' : f.type.startsWith('image/') ? 'image' : 'file');
};

// Contacto: en la APK abre los contactos del teléfono; en el navegador, el selector si existe o un formulario
async function pickContact() {
  if (Native) {
    try {
      const c = await Native.call('pickContact');
      if (c?.name || c?.phones?.length) return sendMessage({ type: 'contact', contact: c, body: '' });
    } catch (e) { if (!/cancel/i.test(e?.message || '')) toastInfo('No se pudo abrir los contactos'); return; }
  }
  if (navigator.contacts?.select) {
    try {
      const [c] = await navigator.contacts.select(['name', 'tel'], { multiple: false });
      if (c) return sendMessage({ type: 'contact', contact: { name: c.name?.[0] || '', phones: c.tel || [] } });
      return;
    } catch {}
  }
  $('contact-form').reset();
  showModal('contact-modal');
  $('contact-name').focus();
}
$('contact-cancel').onclick = () => hideModal('contact-modal');
$('contact-form').onsubmit = (e) => {
  e.preventDefault();
  hideModal('contact-modal');
  sendMessage({ type: 'contact', contact: { name: $('contact-name').value, phones: [$('contact-phone').value] } });
};

// Ubicación actual
let pendingLocation = null;
function shareLocation() {
  if (!navigator.geolocation) return alert('Este dispositivo no permite compartir la ubicación.');
  toastInfo('Buscando tu ubicación…');
  navigator.geolocation.getCurrentPosition((pos) => {
    pendingLocation = { lat: pos.coords.latitude, lng: pos.coords.longitude, accuracy: Math.round(pos.coords.accuracy) };
    $('location-preview').innerHTML = mapBox(pendingLocation.lat, pendingLocation.lng).replace(/^<span class="map-box">|<\/span>$/g, '');
    $('location-acc').textContent = `Precisión aproximada: ${pendingLocation.accuracy} m`;
    $('toast').classList.add('hidden');
    showModal('location-modal');
  }, (err) => {
    $('toast').classList.add('hidden');
    alert(err.code === 1 ? 'Permite el acceso a la ubicación para poder compartirla.' : 'No se pudo obtener tu ubicación. Intenta de nuevo.');
  }, { enableHighAccuracy: true, timeout: 20000, maximumAge: 30000 });
}
$('location-cancel').onclick = () => hideModal('location-modal');
$('location-send').onclick = () => {
  hideModal('location-modal');
  if (pendingLocation) sendMessage({ type: 'location', location: pendingLocation });
};

// ======================= Notas de voz (mantener presionado) =======================
// Mantén presionado el micrófono para grabar; suelta para enviar; desliza a la izquierda para cancelar.
const Rec = { recorder: null, chunks: [], start: 0, timer: null, stream: null, pressing: false, recording: false, startX: 0, cancelled: false };
const micBtn = $('btn-mic');
const vibrate = (ms) => { try { navigator.vibrate?.(ms); } catch {} };

micBtn.addEventListener('contextmenu', (e) => e.preventDefault());
micBtn.addEventListener('pointerdown', async (e) => {
  e.preventDefault();
  if (Rec.pressing) return;
  if (!navigator.mediaDevices?.getUserMedia || !window.MediaRecorder) return alert('Tu navegador no permite grabar audio (se necesita HTTPS).');
  micBtn.setPointerCapture?.(e.pointerId);
  Voice.pause();
  Rec.pressing = true; Rec.cancelled = false; Rec.startX = e.clientX;
  micBtn.classList.add('recording');
  let stream;
  try {
    stream = await navigator.mediaDevices.getUserMedia({ audio: { echoCancellation: true, noiseSuppression: true } });
  } catch {
    Rec.pressing = false; micBtn.classList.remove('recording');
    return alert('No se pudo usar el micrófono. Revisa los permisos.');
  }
  // Si soltó mientras el teléfono pedía permiso, no grabar nada
  if (!Rec.pressing) {
    stream.getTracks().forEach((t) => t.stop());
    return toastInfo('Listo. Ahora mantén presionado el micrófono para grabar.');
  }
  Rec.stream = stream;
  const type = ['audio/webm;codecs=opus', 'audio/mp4', 'audio/ogg;codecs=opus'].find((t) => MediaRecorder.isTypeSupported(t)) || '';
  Rec.recorder = new MediaRecorder(stream, type ? { mimeType: type } : undefined);
  Rec.chunks = [];
  Rec.recorder.ondataavailable = (ev) => ev.data.size && Rec.chunks.push(ev.data);
  Rec.recorder.start(250);
  Rec.recording = true;
  Rec.start = Date.now();
  vibrate(35);
  $('rec-time').textContent = '0:00';
  $('rec-hint').style.transform = '';
  $('rec-info').classList.remove('hidden', 'cancel-near');
  $('compose-row').classList.add('recording');
  Rec.timer = setInterval(() => ($('rec-time').textContent = fmtDur(Date.now() - Rec.start)), 250);
});
micBtn.addEventListener('pointermove', (e) => {
  if (!Rec.recording) return;
  const dx = Math.max(0, Rec.startX - e.clientX);
  $('rec-hint').style.transform = `translateX(${-Math.min(dx, 140)}px)`;
  $('rec-hint').style.opacity = String(Math.max(0.3, 1 - dx / 160));
  $('rec-info').classList.toggle('cancel-near', dx > 80);
  if (dx > 120) finishRecording(false); // deslizó: cancelar
});
for (const ev of ['pointerup', 'pointercancel', 'lostpointercapture']) micBtn.addEventListener(ev, () => finishRecording(true));

async function finishRecording(send) {
  if (!Rec.pressing) return;
  Rec.pressing = false;
  micBtn.classList.remove('recording');
  if (!Rec.recording) return; // todavía no empezaba (pidiendo permiso)
  Rec.recording = false;
  clearInterval(Rec.timer);
  $('rec-info').classList.add('hidden');
  $('compose-row').classList.remove('recording');
  const durationMs = Date.now() - Rec.start;
  const blob = await new Promise((resolve) => {
    Rec.recorder.onstop = () => resolve(new Blob(Rec.chunks, { type: Rec.recorder.mimeType || 'audio/webm' }));
    Rec.recorder.stop();
  });
  Rec.stream?.getTracks().forEach((t) => t.stop());
  Rec.recorder = null; Rec.stream = null;
  if (!send) { vibrate([20, 60, 20]); return toastInfo('Nota de voz cancelada'); }
  if (durationMs < 800) return toastInfo('Mantén presionado el micrófono para grabar');
  vibrate(20);
  const ext = blob.type.includes('mp4') ? 'm4a' : blob.type.includes('ogg') ? 'ogg' : 'webm';
  try {
    const up = await uploadFile(blob, `nota-de-voz.${ext}`);
    sendMessage({ type: 'audio', fileUrl: up.url, fileName: up.name, fileSize: up.size, mime: up.mime, durationMs });
  } catch (err) { alert(err.message); }
}

// ======================= Llamadas (WebRTC 1 a 1) =======================
const Call = {
  sk: null, pc: null, local: null, info: null, pendingIce: [], ringTimer: null, startedAt: 0, clock: null, ring: null,

  bind(sk) {
    this.sk = sk;
    sk.on('call:offer', (d) => this.onOffer(d));
    sk.on('call:answer', (d) => this.onAnswer(d));
    sk.on('call:ice', (d) => this.onIce(d));
    sk.on('call:end', (d) => d.callId === this.info?.callId && this.cleanup(this.info.outgoing ? 'Llamada terminada' : null));
    sk.on('call:reject', (d) => d.callId === this.info?.callId && this.cleanup(d.reason === 'busy' ? 'Ocupado' : 'Llamada rechazada'));
    sk.on('call:taken', (d) => d.callId === this.info?.callId && !this.pc && this.cleanup());
    // Al conectar: ¿hay alguna llamada sonándome? (por ejemplo, si abrí la app desde la notificación)
    sk.on('connect', () => sk.emit('call:pending', null, (list) => (list || []).forEach((d) => this.onOffer(d))));
    $('call-hangup').onclick = () => this.hangup();
    $('incoming-accept').onclick = () => this.accept();
    $('incoming-reject').onclick = () => this.reject();
    $('call-mute').onclick = () => {
      const t = this.local?.getAudioTracks()[0]; if (!t) return;
      t.enabled = !t.enabled; $('call-mute').classList.toggle('off', !t.enabled);
    };
    $('call-cam').onclick = () => {
      const t = this.local?.getVideoTracks()[0]; if (!t) return;
      t.enabled = !t.enabled; $('call-cam').classList.toggle('off', !t.enabled);
    };
    $('btn-voice').onclick = () => this.start(false);
    $('btn-video').onclick = () => this.start(true);
  },

  async getMedia(video) {
    if (!navigator.mediaDevices?.getUserMedia) throw new Error('Tu navegador no permite llamadas (se necesita HTTPS).');
    try { return await navigator.mediaDevices.getUserMedia({ audio: true, video: video ? { facingMode: 'user', width: { ideal: 1280 } } : false }); }
    catch { throw new Error('No se pudo usar el micrófono o la cámara. Revisa los permisos.'); }
  },

  async createPc() {
    const { iceServers } = await api('/ice');
    const pc = new RTCPeerConnection({ iceServers });
    pc.onicecandidate = (e) => e.candidate && this.sk.emit('call:ice', { callId: this.info.callId, toUserId: this.info.peerId, candidate: e.candidate });
    pc.ontrack = (e) => { $('remote-video').srcObject = e.streams[0]; };
    pc.onconnectionstatechange = () => {
      if (pc.connectionState === 'connected') this.onConnected();
      if (pc.connectionState === 'failed') this.hangup('No se pudo conectar la llamada');
    };
    this.local.getTracks().forEach((t) => pc.addTrack(t, this.local));
    return pc;
  },

  showScreen(status) {
    const { peerName, peerId, video } = this.info;
    $('call').classList.remove('hidden', 'connected');
    $('call').classList.toggle('audio-only', !video);
    $('call').classList.toggle('has-video', video);
    $('call-cam').classList.toggle('hidden', !video);
    $('call-mute').classList.remove('off'); $('call-cam').classList.remove('off');
    $('call-name').textContent = peerName;
    setAvatar($('call-avatar'), peerName, peerId);
    $('call-status').textContent = status;
    $('local-video').srcObject = this.local;
  },

  async start(video) {
    if (this.info) return;
    if (W.chatId) W.off();
    const chat = S.chats.get(S.current);
    const peer = otherMember(chat);
    if (!peer) return;
    this.info = { callId: crypto.randomUUID(), chatId: chat.id, peerId: peer.id, peerName: peer.displayName, video, outgoing: true };
    try {
      this.local = await this.getMedia(video);
      this.showScreen('Llamando…');
      this.pc = await this.createPc();
      const offer = await this.pc.createOffer();
      await this.pc.setLocalDescription(offer);
      this.sk.emit('call:offer', { callId: this.info.callId, chatId: chat.id, toUserId: peer.id, video, sdp: offer });
      this.ringTimer = setTimeout(() => this.hangup('No contestó'), 45000);
    } catch (err) { alert(err.message); this.cleanup(); }
  },

  onOffer(d) {
    if (this.info?.callId === d.callId) return; // ya la estoy mostrando (llegó de nuevo al reconectar)
    if (this.info) return this.sk.emit('call:reject', { callId: d.callId, toUserId: d.fromUserId, reason: 'busy' });
    this.info = { callId: d.callId, chatId: d.chatId, peerId: d.fromUserId, peerName: d.fromName, video: d.video, outgoing: false, offer: d.sdp };
    this.pendingIce = [...(d.ice || [])];
    // Contestó desde la notificación del teléfono: entra directo
    if (this.autoAnswer === d.callId) { this.autoAnswer = null; return this.accept(); }
    $('incoming-name').textContent = d.fromName;
    $('incoming-kind').textContent = d.video ? 'Videollamada entrante' : 'Llamada de voz entrante';
    setAvatar($('incoming-avatar'), d.fromName, d.fromUserId);
    $('incoming').classList.remove('hidden');
    this.ringTimer = setTimeout(() => this.cleanup(), 45000);
    if (Native) {
      if (isVisible()) Native.call('cancelCallNotification', { callId: d.callId }).catch(() => {});
      // App viva en segundo plano y sin Firebase: la app misma muestra la llamada
      else if (!S.pushToken) Native.call('showIncomingCall', { callId: d.callId, chatId: d.chatId, fromName: d.fromName, video: !!d.video }).catch(() => {});
      if (isVisible()) this.playRing();
      return;
    }
    this.playRing();
    if (document.hidden && 'Notification' in window && Notification.permission === 'granted')
      new Notification(d.fromName, { body: $('incoming-kind').textContent, tag: 'call', icon: '/icon-192.png' });
  },

  async accept() {
    $('incoming').classList.add('hidden');
    if (Native) Native.call('cancelCallNotification', { callId: this.info.callId, keepOnTop: true }).catch(() => {});
    if (W.chatId) W.off();
    this.stopRing();
    clearTimeout(this.ringTimer);
    try {
      this.local = await this.getMedia(this.info.video);
      this.showScreen('Conectando…');
      this.pc = await this.createPc();
      await this.pc.setRemoteDescription(this.info.offer);
      await this.flushIce();
      const answer = await this.pc.createAnswer();
      await this.pc.setLocalDescription(answer);
      this.sk.emit('call:answer', { callId: this.info.callId, toUserId: this.info.peerId, sdp: answer });
    } catch (err) { alert(err.message); this.reject(); }
  },

  reject() {
    if (!this.info) return;
    this.sk.emit('call:reject', { callId: this.info.callId, toUserId: this.info.peerId });
    this.cleanup();
  },

  async onAnswer(d) {
    if (d.callId !== this.info?.callId || !this.pc) return;
    clearTimeout(this.ringTimer);
    $('call-status').textContent = 'Conectando…';
    await this.pc.setRemoteDescription(d.sdp);
    await this.flushIce();
  },

  async onIce(d) {
    if (d.callId !== this.info?.callId) return;
    if (this.pc?.remoteDescription) await this.pc.addIceCandidate(d.candidate).catch(() => {});
    else this.pendingIce.push(d.candidate);
  },
  async flushIce() {
    for (const c of this.pendingIce.splice(0)) await this.pc.addIceCandidate(c).catch(() => {});
  },

  onConnected() {
    if (this.startedAt) return;
    this.startedAt = Date.now();
    $('call').classList.add('connected');
    this.clock = setInterval(() => ($('call-status').textContent = fmtDur(Date.now() - this.startedAt)), 1000);
  },

  hangup(reason) {
    if (!this.info) return;
    this.sk.emit('call:end', { callId: this.info.callId, toUserId: this.info.peerId });
    this.cleanup(reason);
  },

  cleanup(reason) {
    const info = this.info;
    if (!info) return;
    // Quien llamó deja registro en el chat (perdida o con duración)
    if (info.outgoing) {
      this.sk.emit('call:log', { chatId: info.chatId, video: info.video, durationMs: this.startedAt ? Date.now() - this.startedAt : 0 });
    }
    clearTimeout(this.ringTimer); clearInterval(this.clock);
    this.stopRing();
    if (Native && !info.outgoing) Native.call('cancelCallNotification', { callId: info.callId }).catch(() => {});
    this.pc?.close();
    this.local?.getTracks().forEach((t) => t.stop());
    $('remote-video').srcObject = null; $('local-video').srcObject = null;
    Object.assign(this, { pc: null, local: null, info: null, pendingIce: [], startedAt: 0 });
    $('incoming').classList.add('hidden');
    if (reason) {
      $('call-status').textContent = reason;
      $('call').classList.remove('connected');
      setTimeout(() => !this.info && $('call').classList.add('hidden'), 1500);
    } else $('call').classList.add('hidden');
  },

  // Timbre simple generado con WebAudio
  playRing() {
    try {
      const ctx = new (window.AudioContext || window.webkitAudioContext)();
      const beep = () => {
        [0, 0.4].forEach((t) => {
          const o = ctx.createOscillator(), g = ctx.createGain();
          o.frequency.value = 440; g.gain.value = 0.15;
          o.connect(g).connect(ctx.destination);
          o.start(ctx.currentTime + t); o.stop(ctx.currentTime + t + 0.3);
        });
      };
      beep();
      this.ring = { ctx, timer: setInterval(beep, 2500) };
    } catch {}
  },
  stopRing() {
    if (!this.ring) return;
    clearInterval(this.ring.timer); this.ring.ctx.close().catch(() => {}); this.ring = null;
  },
};


// ======================= Walkie-talkie =======================
// Cómo funciona:
//  - Encender: se pide el micrófono y se avisa al servidor que escuchas ese chat (un canal a la vez).
//  - Mantener presionado: el servidor te da el turno; tu voz se manda en pedacitos de 80 ms
//    (16 kHz, comprimida a 8 bits µ-law ≈ 16 KB/s) y se reproduce al instante en los demás.
//  - Soltar: se libera el turno para que otro hable.
const RADIO_SVG = '<svg viewBox="0 0 24 24"><path fill-rule="evenodd" d="M8 1h2v5h6a2 2 0 0 1 2 2v13a2 2 0 0 1-2 2H8a2 2 0 0 1-2-2V8a2 2 0 0 1 2-2V1zm1 8v4h6V9zm3 7a2 2 0 1 0 0 4 2 2 0 0 0 0-4z"/></svg>';
const RATE = 16000, FRAME = 1280;

// Códec µ-law (el mismo de la telefonía): 16 bits -> 8 bits
function ulawEncode(f) {
  let x = Math.max(-1, Math.min(1, f)) * 32767;
  const sign = x < 0 ? 0x80 : 0;
  if (x < 0) x = -x;
  x = Math.min(x + 132, 32635);
  let exp = 7;
  for (let m = 0x4000; (x & m) === 0 && exp > 0; m >>= 1) exp--;
  return ~(sign | (exp << 4) | ((x >> (exp + 3)) & 0x0f)) & 0xff;
}
const ULAW_DEC = new Float32Array(256).map((_, u) => {
  u = ~u & 0xff;
  const x = ((((u & 0x0f) << 3) + 132) << ((u >> 4) & 7)) - 132;
  return (u & 0x80 ? -x : x) / 32768;
});

const W = {
  sk: null, chatId: null, states: new Map(), ctx: null, stream: null, src: null, node: null, sink: null,
  talking: false, pressing: false, inBuf: [], seq: 0, playTime: 0, wakeLock: null, talkTimer: null,

  bind(sk) {
    this.sk = sk;
    sk.on('connect', () => {
      sk.emit('walkie:list', null, (list) => {
        this.states = new Map(list.map((st) => [st.chatId, st]));
        // Si se cayó la conexión con el walkie encendido, lo vuelve a encender
        if (this.chatId) sk.emit('walkie:on', { chatId: this.chatId }, (st) => st?.error && this.stopLocal());
        this.refresh();
      });
    });
    sk.on('walkie:state', (st) => {
      const prev = this.states.get(st.chatId);
      this.states.set(st.chatId, st);
      if (st.chatId === this.chatId && prev?.speakerId !== st.speakerId) {
        if (st.speakerId && st.speakerId !== S.me.id) this.beep(1250, 0.07);           // alguien empezó a hablar
        else if (!st.speakerId && prev?.speakerId && prev.speakerId !== S.me.id) this.beep(880, 0.1); // terminó
        if (!st.speakerId) this.playTime = 0;
      }
      this.refresh();
    });
    sk.on('walkie:started', ({ chatId, userId, name }) => {
      if (userId === S.me.id || chatId === this.chatId) return;
      const chat = S.chats.get(chatId);
      const who = (name || 'Alguien').split(' ')[0];
      this.beep(1250, 0.06);
      toast(chat?.isGroup ? `${who} encendió el walkie en ${chatTitle(chat)}` : `${who} encendió el walkie contigo`, 'Abrir', () => openChat(chatId));
    });
    sk.on('walkie:off', ({ chatId }) => { if (chatId === this.chatId) { this.stopLocal(); this.refresh(); } });
    sk.on('walkie:audio', (meta, chunk) => { if (meta.chatId === this.chatId) this.play(chunk); });

    $('btn-walkie').onclick = () => (this.chatId === S.current ? this.off() : this.on(S.current));
    $('walkie-off').onclick = () => this.off();
    $('wi-on').onclick = () => S.current && this.on(S.current);
    $('wb-off').onclick = () => this.off();
    $('wb-open').onclick = () => this.chatId && openChat(this.chatId);
    const ptt = $('ptt');
    ptt.addEventListener('pointerdown', (e) => { e.preventDefault(); ptt.setPointerCapture?.(e.pointerId); this.talkStart(); });
    for (const ev of ['pointerup', 'pointercancel', 'lostpointercapture']) ptt.addEventListener(ev, () => this.talkEnd());
    ptt.addEventListener('contextmenu', (e) => e.preventDefault());
    // En computadora también se puede usar la barra espaciadora (si no estás escribiendo)
    document.addEventListener('keydown', (e) => {
      if (e.code === 'Space' && !e.repeat && this.chatId === S.current && document.activeElement !== $('text') && !e.target.closest('input,textarea')) { e.preventDefault(); this.talkStart(); }
    });
    document.addEventListener('keyup', (e) => { if (e.code === 'Space' && this.pressing) this.talkEnd(); });
    document.addEventListener('visibilitychange', () => { if (!document.hidden && this.chatId) this.keepAwake(); });
  },

  othersOn(chatId) { return (this.states.get(chatId)?.on || []).filter((id) => id !== S.me.id); },
  speakingText(chatId) {
    const sp = this.states.get(chatId)?.speakerId;
    if (!sp || sp === S.me.id) return '';
    const m = S.chats.get(chatId)?.members.find((x) => x.id === sp);
    return `${m?.displayName?.split(' ')[0] || 'Alguien'} habla por walkie…`;
  },

  async on(chatId) {
    if (Call.info) return alert('Termina la llamada para usar el walkie.');
    if (!navigator.mediaDevices?.getUserMedia) return alert('Tu navegador no permite usar el micrófono (se necesita HTTPS).');
    try {
      // El AudioContext se crea con el toque del usuario para que el navegador permita sonido
      this.ctx = this.ctx || new (window.AudioContext || window.webkitAudioContext)();
      await this.ctx.resume();
      if (this.chatId) this.stopLocal();
      this.stream = await navigator.mediaDevices.getUserMedia({ audio: { echoCancellation: true, noiseSuppression: true, autoGainControl: true } });
      const code = `class Cap extends AudioWorkletProcessor { process(i) { const c = i[0] && i[0][0]; if (c) this.port.postMessage(c.slice(0)); return true; } } registerProcessor('cap', Cap);`;
      if (!this.workletReady) {
        await this.ctx.audioWorklet.addModule(URL.createObjectURL(new Blob([code], { type: 'application/javascript' })));
        this.workletReady = true;
      }
      this.src = this.ctx.createMediaStreamSource(this.stream);
      this.node = new AudioWorkletNode(this.ctx, 'cap');
      this.sink = this.ctx.createGain(); this.sink.gain.value = 0;
      this.src.connect(this.node).connect(this.sink).connect(this.ctx.destination);
      this.node.port.onmessage = (e) => this.capture(e.data);
    } catch (err) {
      console.error(err);
      this.stopLocal();
      return alert('No se pudo usar el micrófono. Revisa los permisos.');
    }
    this.sk.emit('walkie:on', { chatId }, (st) => {
      if (st?.error) { this.stopLocal(); return alert(st.error); }
      this.chatId = chatId;
      this.states.set(chatId, st);
      this.keepAwake();
      // En la APK: servicio de Android para seguir escuchando con la app minimizada o el celular bloqueado
      if (Native) Native.call('walkieStart', { title: 'Walkie: ' + chatTitle(S.chats.get(chatId)), status: 'Escuchando…' }).catch(() => {});
      this.beep(660, 0.08); setTimeout(() => this.beep(990, 0.08), 100);
      this.refresh();
    });
  },

  off() {
    if (!this.chatId) return;
    this.sk.emit('walkie:off', { chatId: this.chatId });
    this.beep(660, 0.12);
    this.stopLocal();
    this.refresh();
  },

  stopLocal() {
    this.talking = false; this.pressing = false;
    clearTimeout(this.talkTimer);
    this.stream?.getTracks().forEach((t) => t.stop());
    try { this.src?.disconnect(); this.node?.disconnect(); this.sink?.disconnect(); } catch {}
    Object.assign(this, { stream: null, src: null, node: null, sink: null, chatId: null, inBuf: [], playTime: 0 });
    this.wakeLock?.release().catch(() => {}); this.wakeLock = null;
    if (Native) { Native.call('walkieStop').catch(() => {}); this.nativeKey = null; }
  },

  // Mantiene la pantalla encendida mientras el walkie está prendido
  async keepAwake() {
    try { if ('wakeLock' in navigator && !this.wakeLock) { this.wakeLock = await navigator.wakeLock.request('screen'); this.wakeLock.onrelease = () => (this.wakeLock = null); } } catch {}
  },

  talkStart() {
    if (!this.chatId || this.pressing) return;
    const st = this.states.get(this.chatId);
    if (st?.speakerId && st.speakerId !== S.me.id) return;
    if (!this.othersOn(this.chatId).length) return;
    this.pressing = true;
    $('ptt').classList.add('talking');
    this.sk.emit('walkie:talk:start', { chatId: this.chatId }, (res) => {
      if (!res?.ok) { this.pressing = false; this.refresh(); return; }
      if (!this.pressing) { this.sk.emit('walkie:talk:end', { chatId: this.chatId }); return; } // ya soltó
      this.talking = true; this.inBuf = [];
      this.beep(1000, 0.05);
      this.talkTimer = setTimeout(() => this.talkEnd(), res.maxMs || 60000);
      this.refresh();
    });
  },

  talkEnd() {
    if (!this.pressing) return;
    this.pressing = false;
    clearTimeout(this.talkTimer);
    if (this.talking) {
      this.talking = false;
      this.flush(true);
      this.sk.emit('walkie:talk:end', { chatId: this.chatId });
      this.beep(700, 0.08);
    }
    this.refresh();
  },

  // Recibe audio del micrófono (48 kHz normalmente), lo baja a 16 kHz y lo manda en bloques de 80 ms
  capture(samples) {
    if (!this.talking) return;
    for (let i = 0; i < samples.length; i++) this.inBuf.push(samples[i]);
    this.flush(false);
  },
  flush(final) {
    const ratio = this.ctx.sampleRate / RATE;
    while (this.inBuf.length >= FRAME * ratio || (final && this.inBuf.length >= ratio)) {
      const n = Math.min(FRAME, Math.floor(this.inBuf.length / ratio));
      const out = new Uint8Array(n);
      for (let i = 0; i < n; i++) {
        const a = Math.floor(i * ratio), b = Math.max(a + 1, Math.floor((i + 1) * ratio));
        let sum = 0;
        for (let j = a; j < b; j++) sum += this.inBuf[j];
        out[i] = ulawEncode(sum / (b - a));
      }
      this.inBuf.splice(0, Math.floor(n * ratio));
      this.sk.emit('walkie:audio', { chatId: this.chatId, seq: ++this.seq }, out.buffer);
    }
  },

  // Reproduce un pedacito con un pequeño colchón (150 ms) para que no se corte
  play(chunk) {
    if (!this.ctx) return;
    const bytes = new Uint8Array(chunk);
    if (!bytes.length) return;
    const buf = this.ctx.createBuffer(1, bytes.length, RATE);
    const data = buf.getChannelData(0);
    for (let i = 0; i < bytes.length; i++) data[i] = ULAW_DEC[bytes[i]];
    const src = this.ctx.createBufferSource();
    src.buffer = buf;
    src.connect(this.ctx.destination);
    const now = this.ctx.currentTime;
    if (this.playTime < now + 0.03) this.playTime = now + 0.15;
    src.start(this.playTime);
    this.playTime += buf.duration;
    this.received = (this.received || 0) + 1;
  },

  beep(freq, dur) {
    if (!this.ctx || localStorage.getItem('beeps') === '0') return;
    const o = this.ctx.createOscillator(), g = this.ctx.createGain();
    o.type = 'square'; o.frequency.value = freq; g.gain.value = 0.05;
    o.connect(g).connect(this.ctx.destination);
    o.start(); o.stop(this.ctx.currentTime + dur);
  },

  refresh() { renderChatList(); if (S.current) renderHeader(); else this.render(); },

  render() {
    const myChat = this.chatId ? S.chats.get(this.chatId) : null;
    const st = this.chatId ? this.states.get(this.chatId) : null;
    // Barra en la lista de chats
    $('walkie-bar').classList.toggle('hidden', !myChat);
    if (myChat) {
      $('wb-title').textContent = 'Walkie: ' + chatTitle(myChat);
      const sp = this.speakingText(this.chatId);
      $('wb-status').textContent = this.talking ? 'Estás hablando…' : sp || `${this.othersOn(this.chatId).length} más escuchando`;
      $('walkie-bar').classList.toggle('speaking', !!sp || this.talking);
      // Actualiza la notificación del walkie en el teléfono
      if (Native) {
        const n = { title: $('wb-title').textContent, status: $('wb-status').textContent, talking: this.talking, canTalk: this.othersOn(this.chatId).length > 0 };
        const key = JSON.stringify(n);
        if (key !== this.nativeKey) { this.nativeKey = key; Native.call('walkieUpdate', n).catch(() => {}); }
      }
    }
    const chat = S.chats.get(S.current);
    const here = !!chat && this.chatId === chat.id;
    $('btn-walkie').classList.toggle('on', here);
    $('walkie-panel').classList.toggle('hidden', !here);
    // En otro chat: avisar si alguien de aquí tiene el walkie encendido
    const othersHere = chat ? this.othersOn(chat.id) : [];
    $('walkie-invite').classList.toggle('hidden', here || !othersHere.length);
    if (!here && othersHere.length) {
      const names = othersHere.map((id) => (chat.members.find((m) => m.id === id)?.displayName || '').split(' ')[0]).filter(Boolean);
      $('wi-text').textContent = names.length === 1
        ? `${names[0]} tiene el walkie encendido`
        : `${names.slice(0, 2).join(' y ')}${names.length > 2 ? ` y ${names.length - 2} más` : ''} tienen el walkie encendido`;
      $('wi-on').textContent = this.chatId ? 'Cambiar aquí' : 'Encender';
    }
    if (!here) return;
    // Quién lo tiene encendido
    const on = new Set(st?.on || []);
    $('walkie-members').innerHTML = chat.members.map((m) => {
      const cls = m.id === st?.speakerId ? 'speaking on' : on.has(m.id) ? 'on' : 'off';
      return `<span class="wm ${cls}" data-uid="${m.id}"><span class="avatar"></span>${esc(m.id === S.me.id ? 'Tú' : m.displayName.split(' ')[0])}<span class="dot"></span></span>`;
    }).join('');
    $('walkie-members').querySelectorAll('.wm').forEach((el) => {
      const m = chat.members.find((x) => x.id === Number(el.dataset.uid));
      setAvatar(el.querySelector('.avatar'), m.displayName, m.id);
    });
    const ptt = $('ptt'), others = this.othersOn(chat.id).length;
    const otherSpeaking = st?.speakerId && st.speakerId !== S.me.id;
    ptt.disabled = !others || !!otherSpeaking;
    ptt.classList.toggle('talking', this.pressing);
    ptt.classList.toggle('listening', !!otherSpeaking);
    $('walkie-status').textContent =
      this.talking ? 'Hablando… suelta para terminar'
      : this.pressing ? 'Conectando…'
      : otherSpeaking ? this.speakingText(chat.id)
      : !others ? (chat.isGroup ? 'Nadie más del grupo tiene el walkie encendido' : `${chatTitle(chat).split(' ')[0]} no tiene el walkie encendido`)
      : 'Mantén presionado para hablar';
  },
};


// ======================= App de Android (APK) =======================
// Cuando la página corre dentro de la APK, Capacitor deja un puente hacia el código nativo
// (plugin "Chirpo"): servicio del walkie en segundo plano, notificaciones push y llamadas.
const Native = (() => {
  const cap = window.Capacitor;
  try {
    if (!cap?.isNativePlatform?.() || !cap.nativePromise) return null;
    if (!(cap.PluginHeaders || []).some((p) => p.name === 'Chirpo')) return null;
  } catch { return null; }
  return {
    call: (method, options = {}) => cap.nativePromise('Chirpo', method, options),
    on: (event, cb) => cap.addListener('Chirpo', event, cb),
  };
})();
if (Native) document.documentElement.classList.add('native');

async function startNative() {
  Native.on('appState', ({ visible }) => {
    S.nativeVisible = !!visible;
    if (visible) {
      markRead(); renderChatList(); wakeUp(); if (W.chatId) W.keepAwake();
      if (!$('settings').classList.contains('hidden')) renderPermissions();
    }
  });
  Native.on('walkieAction', ({ action }) => {
    if (action === 'off') return W.off();
    if (action === 'talk') return W.pressing ? W.talkEnd() : W.talkStart();
  });
  Native.on('launchAction', handleLaunch);
  await Native.call('setSession', { token: S.token, server: location.origin }).catch(() => {});
  try {
    const st = await Native.call('getState');
    S.nativeVisible = st.visible !== false;
  } catch {}
  registerPush();
  handleLaunch(await Native.call('consumeLaunchAction').catch(() => null));
  // Si las notificaciones están apagadas, ofrecer activarlas
  try {
    const p = await Native.call('getPermissions');
    if (!p.notifications) setTimeout(() => toast('Activa las notificaciones para recibir mensajes, llamadas y avisos del walkie', 'Activar', () => Native.call('requestNotifications')), 1500);
  } catch {}
}

async function registerPush() {
  try {
    const { token } = await Native.call('getPushToken');
    if (!token) return;
    await api('/push/token', { method: 'POST', json: { token, platform: 'android' } });
    S.pushToken = token;
  } catch (e) {
    S.pushToken = null;
    console.log('Push no disponible:', e?.message || e);
  }
  renderNotifStatus();
}

// Qué hacer cuando la app se abre desde una notificación
function handleLaunch(a) {
  if (!a?.action) return;
  if (a.action === 'openChat' && a.chatId) {
    const id = Number(a.chatId);
    if (S.chats.has(id)) openChat(id);
    else api('/chats').then((cs) => { cs.forEach((c) => { S.chats.set(c.id, c); rememberUsers(c.members); }); renderChatList(); if (S.chats.has(id)) openChat(id); });
  }
  if (a.action === 'answerCall' && a.callId) {
    if (Call.info?.callId === a.callId && !Call.pc) Call.accept();
    else { Call.autoAnswer = a.callId; S.socket?.connected && S.socket.emit('call:pending', null, (list) => (list || []).forEach((d) => Call.onOffer(d))); }
  }
  if (a.action === 'showCall' && a.callId) {
    S.socket?.connected && S.socket.emit('call:pending', null, (list) => (list || []).forEach((d) => Call.onOffer(d)));
  }
}

// Aviso corto arriba de la pantalla
let toastTimer;
function toast(text, btnText, onClick) {
  $('toast-text').textContent = text;
  $('toast-btn').textContent = btnText || 'OK';
  $('toast-btn').onclick = () => { $('toast').classList.add('hidden'); onClick?.(); };
  $('toast').classList.remove('hidden');
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => $('toast').classList.add('hidden'), 6000);
}

function toastInfo(text) {
  toast(text, 'OK');
}

// ======================= Perfil y ajustes =======================
function onUserUpdated(u) {
  rememberUsers([u]);
  for (const c of S.chats.values()) {
    const m = c.members.find((x) => x.id === u.id);
    if (m) Object.assign(m, { displayName: u.displayName, avatarUrl: u.avatarUrl, about: u.about });
  }
  if (u.id === S.me.id) {
    Object.assign(S.me, u);
    setAvatar($('me-avatar'), S.me.displayName, S.me.id);
    if (!$('settings').classList.contains('hidden')) renderSettings(false);
  }
  renderChatList();
  if (S.current) renderHeader();
}

function openSettings() {
  renderSettings(true);
  $('settings').classList.remove('hidden');
  Back.push('settings', closeSettings);
}
$('btn-settings').onclick = openSettings;
$('me-btn').onclick = openSettings;
function closeSettings() { $('settings').classList.add('hidden'); Back.drop('settings'); }
$('settings-back').onclick = closeSettings;

function renderSettings(fillForm) {
  setAvatar($('settings-avatar'), S.me.displayName, S.me.id);
  $('photo-remove').classList.toggle('hidden', !S.me.avatarUrl);
  $('set-username').textContent = '@' + S.me.username;
  if (fillForm) {
    $('set-name').value = S.me.displayName;
    $('set-about').value = S.me.about || '';
    $('profile-msg').textContent = ''; $('pw-msg').textContent = '';
    $('password-form').reset();
  }
  $('set-beeps').checked = localStorage.getItem('beeps') !== '0';
  renderNotifStatus();
}

// En la APK: estado de cada permiso con su botón para activarlo
async function renderPermissions() {
  if (!Native) return;
  let p;
  try { p = await Native.call('getPermissions'); } catch { return; }
  S.perms = p;
  $('perm-list').classList.remove('hidden');
  const set = (id, ok, label) => { const b = $(id); b.textContent = ok ? 'Activado' : label; b.classList.toggle('ok', ok); b.disabled = ok; };
  set('perm-notif', p.notifications, 'Activar');
  set('perm-full', p.fullScreen, 'Permitir');
  set('perm-battery', p.battery, 'Permitir');
  $('update-card').classList.remove('hidden');
  $('app-version').textContent = `Versión ${p.version || '?'}` + (p.updates ? ' · se actualiza sola' : ' · actualizaciones automáticas no configuradas');
  $('btn-update').classList.toggle('hidden', !p.updates);
}
if (Native) {
  $('perm-notif').onclick = () => Native.call('requestNotifications');
  $('perm-full').onclick = () => Native.call('openFullScreenSettings');
  $('perm-battery').onclick = () => Native.call('requestBatteryExemption');
  $('btn-update').onclick = () => Native.call('checkUpdate');
}

function renderNotifStatus() {
  const el = $('notif-status');
  if (!el) return;
  renderPermissions();
  if (Native) el.textContent = S.pushToken ? 'Activadas: te llegan mensajes y llamadas aunque la app esté cerrada.' : 'Solo mientras la app está abierta o con el walkie encendido. (El servidor todavía no tiene Firebase configurado.)';
  else el.textContent = 'En el navegador te avisamos mientras la página esté abierta. Para avisos con la app cerrada instala la APK.';
}

$('set-beeps').onchange = () => localStorage.setItem('beeps', $('set-beeps').checked ? '1' : '0');

function formMsg(el, text, ok) { el.textContent = text; el.className = 'form-msg ' + (ok ? 'ok' : 'err'); }

$('profile-form').onsubmit = async (e) => {
  e.preventDefault();
  try {
    const u = await api('/me', { method: 'PATCH', json: { displayName: $('set-name').value, about: $('set-about').value } });
    onUserUpdated(u);
    formMsg($('profile-msg'), 'Guardado', true);
  } catch (err) { formMsg($('profile-msg'), err.message, false); }
};

$('password-form').onsubmit = async (e) => {
  e.preventDefault();
  if ($('pw-next').value !== $('pw-confirm').value) return formMsg($('pw-msg'), 'Las contraseñas nuevas no coinciden', false);
  try {
    await api('/me/password', { method: 'POST', json: { current: $('pw-current').value, next: $('pw-next').value } });
    $('password-form').reset();
    formMsg($('pw-msg'), 'Contraseña cambiada', true);
  } catch (err) { formMsg($('pw-msg'), err.message, false); }
};

// Foto de perfil: se recorta en cuadrado y se reduce a 512 px antes de subirla
$('photo-btn').onclick = () => $('photo-input').click();
$('photo-input').onchange = async () => {
  const file = $('photo-input').files[0];
  $('photo-input').value = '';
  if (!file) return;
  $('photo-status').textContent = 'Subiendo…';
  try {
    const blob = await squareImage(file, 512);
    const fd = new FormData();
    fd.append('file', blob, 'foto.jpg');
    const res = await fetch('/api/me/avatar', { method: 'POST', headers: { Authorization: `Bearer ${S.token}` }, body: fd });
    const data = await res.json().catch(() => ({}));
    if (!res.ok) throw new Error(data.error || 'No se pudo subir la foto');
    onUserUpdated(data);
    $('photo-status').textContent = '';
  } catch (err) { $('photo-status').textContent = err.message; }
};
$('photo-remove').onclick = async () => {
  if (!confirm('¿Quitar tu foto de perfil?')) return;
  try { onUserUpdated(await api('/me/avatar', { method: 'DELETE' })); } catch (err) { $('photo-status').textContent = err.message; }
};

function squareImage(file, size) {
  return new Promise((resolve, reject) => {
    const url = URL.createObjectURL(file);
    const img = new Image();
    img.onload = () => {
      const side = Math.min(img.naturalWidth, img.naturalHeight);
      const canvas = document.createElement('canvas');
      canvas.width = canvas.height = Math.min(size, side);
      canvas.getContext('2d').drawImage(img, (img.naturalWidth - side) / 2, (img.naturalHeight - side) / 2, side, side, 0, 0, canvas.width, canvas.height);
      URL.revokeObjectURL(url);
      canvas.toBlob((b) => (b ? resolve(b) : reject(new Error('No se pudo procesar la imagen'))), 'image/jpeg', 0.85);
    };
    img.onerror = () => { URL.revokeObjectURL(url); reject(new Error('Ese archivo no es una imagen válida')); };
    img.src = url;
  });
}

// ======================= Información del contacto / grupo =======================
const Info = {
  chatId: null, kind: 'media', items: [], more: false, req: 0,
  DOC: '<svg viewBox="0 0 24 24"><path d="M14 2H6a2 2 0 0 0-2 2v16a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2V8zm-1 7V3.5L18.5 9z"/></svg>',
  LINK: '<svg viewBox="0 0 24 24"><path d="M3.9 12A3.1 3.1 0 0 1 7 8.9h4V7H7a5 5 0 0 0 0 10h4v-1.9H7A3.1 3.1 0 0 1 3.9 12zM8 13h8v-2H8zm9-6h-4v1.9h4a3.1 3.1 0 0 1 0 6.2h-4V17h4a5 5 0 0 0 0-10z"/></svg>',
  PLAY: '<span class="play"><svg viewBox="0 0 24 24"><path d="M7 4v16l13-8z"/></svg></span>',

  open() {
    const chat = S.chats.get(S.current);
    if (!chat) return;
    Voice.pause();
    this.chatId = chat.id;
    $('info-title').textContent = chat.isGroup ? 'Info. del grupo' : 'Info. del contacto';
    for (const id of ['info-voice', 'info-video']) $(id).classList.toggle('hidden', chat.isGroup);
    $('info').querySelectorAll('.tabs i').forEach((i) => (i.textContent = ''));
    $('info').classList.remove('hidden');
    $('info').querySelector('.info-body').scrollTop = 0;
    this.head();
    this.load('media');
    Back.push('info', () => this.close());
  },
  close() {
    if (!this.chatId) return;
    this.chatId = null; this.items = []; this.req++;
    $('info').classList.add('hidden');
    $('info-items').innerHTML = '';
    Back.drop('info');
  },
  // Nombre, foto y estado; se repite cuando la otra persona se conecta o cambia su perfil
  head() {
    const chat = S.chats.get(this.chatId);
    if (!chat) return;
    const other = chat.isGroup ? null : otherMember(chat);
    const about = chat.isGroup ? '' : S.users.get(other?.id)?.about || other?.about || '';
    $('info-name').textContent = chatTitle(chat);
    setAvatar($('info-avatar'), chatTitle(chat), chatAvatarId(chat));
    $('info-username').textContent = chat.isGroup ? `Grupo · ${chat.members.length} miembros` : '@' + (other?.username || '');
    $('info-status').textContent = chat.isGroup ? '' : $('chat-status').textContent;
    $('info-about').textContent = about;
    $('info-about-card').classList.toggle('hidden', !about);
    const on = W.chatId === chat.id;
    $('info-walkie').classList.toggle('on', on);
    $('info-walkie').querySelector('span').textContent = on ? 'Apagar' : 'Walkie';
    $('info-members-card').classList.toggle('hidden', !chat.isGroup);
    const ul = $('info-members');
    ul.innerHTML = '';
    if (!chat.isGroup) return;
    $('info-members-title').textContent = `${chat.members.length} miembros`;
    for (const m of chat.members) {
      const li = document.createElement('li');
      li.innerHTML = `<span class="avatar"></span><div class="info"><div class="name">${esc(m.id === S.me.id ? 'Tú' : m.displayName)}</div><div class="preview">${esc(S.users.get(m.id)?.about || m.about || '@' + m.username)}</div></div>`;
      setAvatar(li.querySelector('.avatar'), m.displayName, m.id, S.online.has(m.id));
      ul.appendChild(li);
    }
  },
  async load(kind, older = false) {
    const chatId = this.chatId, req = ++this.req, box = $('info-items');
    if (!older) {
      if (kind !== this.kind || !this.items.length) box.innerHTML = '<p class="hint center">Cargando…</p>';
      this.kind = kind;
      $('info').querySelectorAll('.tabs button').forEach((b) => b.setAttribute('aria-selected', String(b.dataset.kind === kind)));
    }
    $('info-more').classList.add('hidden');
    try {
      const before = older && this.items.length ? `&before=${this.items[this.items.length - 1].id}` : '';
      const data = await api(`/chats/${chatId}/shared?kind=${kind}&limit=60${before}`);
      if (req !== this.req) return; // ya cambió de pestaña o cerró
      this.items = older ? [...this.items, ...data.items] : data.items;
      this.more = data.items.length === 60;
      $('info').querySelectorAll('.tabs button').forEach((b) => (b.querySelector('i').textContent = data.counts[b.dataset.kind] || ''));
      this.render();
    } catch (e) {
      if (req !== this.req) return;
      if (older) { $('info-more').classList.remove('hidden'); toastInfo(e.message); } else box.innerHTML = `<p class="hint center">No se pudo cargar: ${esc(e.message)}</p>`;
    }
  },
  who: (m) => `${m.senderId === S.me.id ? 'Tú' : m.senderName || ''} · ${fmtDay(m.createdAt)} ${fmtTime(m.createdAt)}`,
  links: (m) => [...new Set((m.body.match(/https?:\/\/[^\s<]+/gi) || []).map((u) => u.replace(/[.,;:!?)\]}'"]+$/, '')))],
  render() {
    const box = $('info-items'), chat = S.chats.get(this.chatId);
    const row = (href, extra, icon, title, sub, m) => `<a class="shared-row" href="${esc(href)}" target="_blank" rel="noopener" ${extra}><span class="ic">${icon}</span><span class="tx"><b>${esc(title)}</b><small>${esc(sub)}</small><small>${esc(this.who(m))}</small></span></a>`;
    if (!this.items.length) {
      const empty = { media: 'Aquí verás las fotos y videos', links: 'Aquí verás los links', docs: 'Aquí verás los documentos' }[this.kind];
      box.innerHTML = `<p class="hint center">${empty} que compartan ${chat?.isGroup ? 'en este grupo' : 'en este chat'}.</p>`;
    } else if (this.kind === 'media') {
      box.innerHTML = `<div class="media-grid">${this.items.map((m) => `<button data-id="${m.id}" aria-label="${m.type === 'video' ? 'Video' : 'Foto'}, ${esc(this.who(m))}">${m.type === 'video'
        ? `<video src="${esc(m.fileUrl)}#t=0.1" preload="metadata" muted playsinline tabindex="-1"></video>${this.PLAY}` : `<img src="${esc(m.fileUrl)}" alt="" loading="lazy">`}</button>`).join('')}</div>`;
    } else if (this.kind === 'links') {
      box.innerHTML = this.items.map((m) => this.links(m).map((u) => row(u, '', this.LINK, u.replace(/^https?:\/\/(www\.)?/i, '').split(/[/?#]/)[0], u, m)).join('')).join('');
    } else {
      box.innerHTML = this.items.map((m) => row(m.fileUrl, `download="${esc(m.fileName)}"`, this.DOC, m.fileName || 'Archivo', fmtSize(m.fileSize || 0), m)).join('');
    }
    $('info-more').classList.toggle('hidden', !this.more);
  },
  onMessage(m) {
    if (m.chatId === this.chatId && ['image', 'video', 'file', 'text'].includes(m.type) && (m.type !== 'text' || /https?:\/\//i.test(m.body || ''))) this.load(this.kind);
  },
  bind() {
    $('chat-info-btn').onclick = () => this.open();
    $('info-back').onclick = () => this.close();
    $('info-more').onclick = () => this.load(this.kind, true);
    $('info').querySelectorAll('.tabs button').forEach((b) => (b.onclick = () => { this.items = []; this.load(b.dataset.kind); }));
    $('info-photo').onclick = () => {
      const chat = S.chats.get(this.chatId), url = !chat.isGroup && S.users.get(otherMember(chat)?.id)?.avatarUrl;
      if (url) Viewer.open(url, chatTitle(chat)); else toastInfo(chat.isGroup ? 'El grupo no tiene foto' : `${chatTitle(chat)} no tiene foto de perfil`);
    };
    // Los mismos botones del chat: se vuelve a él y empieza la llamada o el walkie
    for (const k of ['voice', 'video', 'walkie']) $('info-' + k).onclick = () => { this.close(); $('btn-' + k).click(); };
    $('info-items').onclick = (e) => {
      const m = this.items.find((x) => x.id === Number(e.target.closest('[data-id]')?.dataset.id));
      if (m) Viewer.open(m.fileUrl, this.who(m), m.type === 'video');
    };
  },
};
Info.bind();

// ======================= Botón "atrás" =======================
// Cada cosa que se abre (chat, ajustes, foto, ventana) se apila. El botón atrás de Android
// (o del navegador) cierra la de arriba; en la lista de chats, Android manda la app al fondo.
const Back = {
  stack: [], ignore: 0, fromHistory: false,
  push(name, close) {
    if (this.stack.some((l) => l.name === name)) return;
    this.stack.push({ name, close });
    if (!Native) history.pushState({ chirpo: name }, '');
  },
  drop(name) {
    const i = this.stack.findIndex((l) => l.name === name);
    if (i < 0) return;
    this.stack.splice(i, 1);
    if (!Native && !this.fromHistory) { this.ignore++; history.back(); }
  },
  back() {
    const top = this.stack[this.stack.length - 1];
    if (!top) return false;
    top.close();
    return true;
  },
};
window.addEventListener('popstate', () => {
  if (Back.ignore > 0) { Back.ignore--; return; }
  Back.fromHistory = true;
  try { Back.back(); } finally { Back.fromHistory = false; }
});
// Android (MainActivity) llama a esto al presionar atrás; si devuelve false, la app se va al fondo
window.chirpoBack = () => Back.back();

function showModal(id) { $(id).classList.remove('hidden'); Back.push(id, () => hideModal(id)); }
function hideModal(id) { $(id).classList.add('hidden'); Back.drop(id); }

// ======================= Visor de fotos con zoom =======================
// Pellizcar o rueda del ratón para acercar, arrastrar para moverse, doble toque para acercar/alejar,
// deslizar hacia abajo para cerrar.
const Viewer = {
  s: 1, tx: 0, ty: 0, pts: new Map(), lastD: 0, lastM: null, moved: false, lastTap: 0, startY: 0, dragY: 0,
  el: $('viewer'), stage: $('viewer-stage'), img: $('viewer-img'),

  open(src, info, video = false) {
    this.stage.classList.toggle('hidden', video);
    this.el.querySelector('.viewer-hint').classList.toggle('hidden', video);
    const v = $('viewer-video');
    v.classList.toggle('hidden', !video);
    if (video) { v.src = src; v.play().catch(() => {}); } else this.img.src = src;
    $('viewer-info').textContent = info || '';
    $('viewer-download').href = src;
    this.el.classList.remove('hidden');
    this.reset();
    Back.push('viewer', () => this.close());
  },
  close() {
    this.el.classList.add('hidden');
    this.img.removeAttribute('src');
    const v = $('viewer-video');
    if (v.hasAttribute('src')) { v.pause(); v.removeAttribute('src'); v.load(); }
    Back.drop('viewer');
  },
  reset() { this.s = 1; this.tx = 0; this.ty = 0; this.dragY = 0; this.apply(); },
  apply() {
    this.img.style.transform = `translate(${this.tx}px, ${this.ty + this.dragY}px) scale(${this.s})`;
    this.el.style.background = this.dragY ? `rgba(0,0,0,${Math.max(0.3, 1 - Math.abs(this.dragY) / 400)})` : '';
    this.el.classList.toggle('zoomed', this.s > 1.01);
  },
  base() {
    const r = this.img.getBoundingClientRect();
    return { left: r.left - this.tx, top: r.top - this.ty - this.dragY, width: r.width / this.s, height: r.height / this.s };
  },
  clamp() {
    const b = this.base(), st = this.stage.getBoundingClientRect();
    const w = b.width * this.s, h = b.height * this.s;
    this.tx = w <= st.width ? st.left + (st.width - w) / 2 - b.left : Math.min(st.left - b.left, Math.max(st.right - b.left - w, this.tx));
    this.ty = h <= st.height ? st.top + (st.height - h) / 2 - b.top : Math.min(st.top - b.top, Math.max(st.bottom - b.top - h, this.ty));
  },
  zoomAt(x, y, ns) {
    ns = Math.min(5, Math.max(1, ns));
    const b = this.base();
    const lx = (x - b.left - this.tx) / this.s, ly = (y - b.top - this.ty) / this.s;
    this.s = ns;
    this.tx = x - b.left - lx * ns;
    this.ty = y - b.top - ly * ns;
    this.clamp();
    this.apply();
  },
  bind() {
    const st = this.stage;
    const mid = () => { const [a, b] = [...this.pts.values()]; return { x: (a.x + b.x) / 2, y: (a.y + b.y) / 2 }; };
    const dist = () => { const [a, b] = [...this.pts.values()]; return Math.hypot(a.x - b.x, a.y - b.y); };
    st.addEventListener('pointerdown', (e) => {
      st.setPointerCapture?.(e.pointerId);
      this.pts.set(e.pointerId, { x: e.clientX, y: e.clientY });
      this.moved = false;
      if (this.pts.size === 1) this.startY = e.clientY;
      if (this.pts.size === 2) { this.lastD = dist(); this.lastM = mid(); this.dragY = 0; }
    });
    st.addEventListener('pointermove', (e) => {
      const prev = this.pts.get(e.pointerId);
      if (!prev) return;
      const cur = { x: e.clientX, y: e.clientY };
      if (Math.hypot(cur.x - prev.x, cur.y - prev.y) > 2) this.moved = true;
      this.pts.set(e.pointerId, cur);
      if (this.pts.size === 2) {
        const d = dist(), m = mid();
        this.zoomAt(m.x, m.y, this.s * (d / (this.lastD || d)));
        this.tx += m.x - this.lastM.x; this.ty += m.y - this.lastM.y;
        this.clamp(); this.apply();
        this.lastD = d; this.lastM = m;
      } else if (this.pts.size === 1) {
        if (this.s > 1.01) { this.tx += cur.x - prev.x; this.ty += cur.y - prev.y; this.clamp(); this.apply(); }
        else { this.dragY = cur.y - this.startY; this.apply(); } // sin zoom: deslizar para cerrar
      }
    });
    const up = (e) => {
      if (!this.pts.has(e.pointerId)) return;
      this.pts.delete(e.pointerId);
      if (this.pts.size === 1) { this.lastD = 0; return; }
      if (this.pts.size > 0) return;
      if (Math.abs(this.dragY) > 120) return this.close();
      if (this.dragY) { this.dragY = 0; this.apply(); }
      if (!this.moved) {
        const now = Date.now();
        if (now - this.lastTap < 300) { // doble toque
          this.lastTap = 0;
          if (this.s > 1.01) { this.s = 1; this.clamp(); this.apply(); } else this.zoomAt(e.clientX, e.clientY, 2.5);
        } else this.lastTap = now;
      }
    };
    for (const ev of ['pointerup', 'pointercancel']) st.addEventListener(ev, up);
    st.addEventListener('wheel', (e) => { e.preventDefault(); this.zoomAt(e.clientX, e.clientY, this.s * Math.exp(-e.deltaY * 0.0015)); }, { passive: false });
    $('viewer-close').onclick = () => this.close();
    document.addEventListener('keydown', (e) => { if (e.key === 'Escape' && !this.el.classList.contains('hidden')) this.close(); });
    window.addEventListener('resize', () => { if (!this.el.classList.contains('hidden')) { this.clamp(); this.apply(); } });
  },
};
Viewer.bind();

// ======================= Inicio =======================
S.token ? start() : showAuth();
