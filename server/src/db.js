import pg from 'pg';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));

export const pool = new pg.Pool({ connectionString: process.env.DATABASE_URL });

export const q = (text, params) => pool.query(text, params);

// Espera a que Postgres esté listo y crea las tablas
export async function initDb() {
  const schema = fs.readFileSync(path.join(__dirname, '..', 'sql', 'schema.sql'), 'utf8');
  for (let i = 1; i <= 30; i++) {
    try {
      await pool.query(schema);
      console.log('Base de datos lista');
      return;
    } catch (err) {
      console.log(`Esperando a Postgres (${i}/30): ${err.message}`);
      await new Promise((r) => setTimeout(r, 2000));
    }
  }
  throw new Error('No se pudo conectar a Postgres');
}

export function mapMessage(r) {
  return {
    id: Number(r.id),
    chatId: r.chat_id,
    senderId: r.sender_id,
    senderName: r.sender_name ?? null,
    type: r.type,
    body: r.body,
    fileUrl: r.file_url,
    fileName: r.file_name,
    fileSize: r.file_size,
    mime: r.mime,
    durationMs: r.duration_ms,
    createdAt: r.created_at,
    playedBy: r.played_by ?? [],
    forwarded: !!r.forwarded,
  };
}

export async function isMember(chatId, userId) {
  const { rowCount } = await q('SELECT 1 FROM chat_members WHERE chat_id=$1 AND user_id=$2', [chatId, userId]);
  return rowCount > 0;
}

export async function memberIds(chatId) {
  const { rows } = await q('SELECT user_id FROM chat_members WHERE chat_id=$1', [chatId]);
  return rows.map((r) => r.user_id);
}

// Quién administra un grupo: quien lo creó; si ya no está, el miembro más antiguo
export async function adminOf(chatId) {
  const { rows } = await q(
    `SELECT m.user_id FROM chat_members m JOIN chats c ON c.id = m.chat_id WHERE m.chat_id=$1
     ORDER BY (m.user_id = c.created_by) DESC, m.joined_at, m.user_id LIMIT 1`,
    [chatId]
  );
  return rows[0]?.user_id ?? null;
}

// Devuelve un chat con sus miembros y último mensaje, visto por userId
export async function getChatsForUser(userId, chatId = null) {
  const { rows } = await q(
    `SELECT c.id, c.is_group, c.name, c.created_at, c.avatar_url, c.created_by,
       (SELECT display_name FROM users WHERE id = c.created_by) AS created_by_name,
       (SELECT user_id FROM chat_members WHERE chat_id = c.id
          ORDER BY (user_id = c.created_by) DESC, joined_at, user_id LIMIT 1) AS admin_id,
       (SELECT json_agg(json_build_object(
           'id', u.id, 'username', u.username, 'displayName', u.display_name,
           'lastSeen', u.last_seen, 'avatarUrl', u.avatar_url, 'about', u.about,
           'lastDelivered', m2.last_delivered, 'lastRead', m2.last_read, 'joinedAt', m2.joined_at) ORDER BY m2.joined_at, u.id)
        FROM chat_members m2 JOIN users u ON u.id = m2.user_id WHERE m2.chat_id = c.id) AS members,
       (SELECT row_to_json(x) FROM (
           SELECT msg.*, su.display_name AS sender_name FROM messages msg
           LEFT JOIN users su ON su.id = msg.sender_id
           WHERE msg.chat_id = c.id ORDER BY msg.id DESC LIMIT 1) x) AS last_message,
       (SELECT count(*) FROM messages msg
          WHERE msg.chat_id = c.id AND msg.id > cm.last_read AND msg.sender_id IS DISTINCT FROM $1)::int AS unread
     FROM chats c JOIN chat_members cm ON cm.chat_id = c.id AND cm.user_id = $1
     WHERE ($2::int IS NULL OR c.id = $2)`,
    [userId, chatId]
  );
  return rows
    .map((r) => ({
      id: r.id,
      isGroup: r.is_group,
      name: r.name,
      createdAt: r.created_at,
      avatarUrl: r.avatar_url || null,
      createdBy: r.created_by,
      createdByName: r.created_by_name || null,
      adminId: r.is_group ? r.admin_id : null,
      members: (r.members || []).map((m) => ({ ...m, lastDelivered: Number(m.lastDelivered), lastRead: Number(m.lastRead) })),
      lastMessage: r.last_message ? mapMessage(r.last_message) : null,
      unread: r.unread,
    }))
    .sort((a, b) => new Date(b.lastMessage?.createdAt || b.createdAt) - new Date(a.lastMessage?.createdAt || a.createdAt));
}

// Usuarios con los que comparto algún chat
export async function contactIds(userId) {
  const { rows } = await q(
    `SELECT DISTINCT b.user_id FROM chat_members a JOIN chat_members b ON a.chat_id = b.chat_id
     WHERE a.user_id=$1 AND b.user_id <> $1`,
    [userId]
  );
  return rows.map((r) => r.user_id);
}
