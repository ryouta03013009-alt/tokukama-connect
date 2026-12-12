// Connect 2.0 / tokukama backend
// Node standard http + ws + node:sqlite. No email address is ever returned
// by the API or written to logs; users.email stays inside the database only.
import http from 'node:http';
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import net from 'node:net';
import tls from 'node:tls';
import { fileURLToPath } from 'node:url';
import { DatabaseSync } from 'node:sqlite';
import { WebSocketServer } from 'ws';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(__dirname, '..');
const PORT = Number(process.env.PORT || 3000);
// Vercel (serverless): the project filesystem is read-only and only /tmp is
// writable, so default data/uploads there. Data is ephemeral on Vercel:
// it disappears on redeploy / instance recycle (test deployment only).
const IS_VERCEL = !!process.env.VERCEL;
const DATA_DIR = path.resolve(process.env.DATA_DIR || (IS_VERCEL ? '/tmp/tokukama-connect/data' : path.join(ROOT, 'data')));
const UPLOAD_DIR = path.resolve(process.env.UPLOAD_DIR || (IS_VERCEL ? '/tmp/tokukama-connect/uploads' : path.join(ROOT, 'uploads')));
const DIST_DIR = path.resolve(process.env.DIST_DIR || path.join(ROOT, 'dist'));
// Vercel Functions cap request bodies at ~4.5MB; uploads are base64 (+33%),
// so keep the advertised limit honest there unless explicitly configured.
const MAX_UPLOAD_MB = Number(process.env.MAX_UPLOAD_MB || (IS_VERCEL ? 3 : 25));
const ADMIN_EMAIL = (process.env.ADMIN_EMAIL || '').trim().toLowerCase();
const SITE_NAME = 'Connect 2.0 / tokukama';
fs.mkdirSync(DATA_DIR, { recursive: true });
fs.mkdirSync(UPLOAD_DIR, { recursive: true });

const db = new DatabaseSync(path.join(DATA_DIR, 'connect.db'));
db.exec(`
PRAGMA journal_mode=WAL;
PRAGMA foreign_keys=ON;
CREATE TABLE IF NOT EXISTS users(
  id TEXT PRIMARY KEY, username TEXT NOT NULL UNIQUE COLLATE NOCASE,
  email TEXT NOT NULL UNIQUE COLLATE NOCASE, password_hash TEXT NOT NULL,
  display_name TEXT NOT NULL DEFAULT '', avatar_url TEXT DEFAULT '', banner_url TEXT DEFAULT '',
  bio TEXT DEFAULT '', color TEXT DEFAULT '#5865f2', link TEXT DEFAULT '',
  status TEXT DEFAULT 'online', custom_status TEXT DEFAULT '',
  is_site_admin INTEGER DEFAULT 0, is_banned INTEGER DEFAULT 0,
  theme TEXT DEFAULT 'dark', settings TEXT DEFAULT '{}', created_at TEXT NOT NULL);
CREATE TABLE IF NOT EXISTS sessions(token_hash TEXT PRIMARY KEY, user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE, created_at TEXT NOT NULL, expires_at TEXT NOT NULL);
CREATE TABLE IF NOT EXISTS login_history(id TEXT PRIMARY KEY, user_id TEXT REFERENCES users(id) ON DELETE CASCADE, ip TEXT, user_agent TEXT, success INTEGER, created_at TEXT NOT NULL);
CREATE TABLE IF NOT EXISTS servers(
  id TEXT PRIMARY KEY, name TEXT NOT NULL, description TEXT DEFAULT '', public INTEGER DEFAULT 0,
  category TEXT DEFAULT '', tags TEXT DEFAULT '[]', icon_url TEXT DEFAULT '', banner_url TEXT DEFAULT '',
  owner_id TEXT REFERENCES users(id) ON DELETE SET NULL, invite_code TEXT UNIQUE NOT NULL,
  is_official INTEGER DEFAULT 0, welcome_message TEXT DEFAULT '', bot_enabled INTEGER DEFAULT 1, created_at TEXT NOT NULL);
CREATE TABLE IF NOT EXISTS members(server_id TEXT NOT NULL REFERENCES servers(id) ON DELETE CASCADE, user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  timeout_until TEXT, joined_at TEXT NOT NULL, PRIMARY KEY(server_id,user_id));
CREATE TABLE IF NOT EXISTS server_bans(server_id TEXT NOT NULL REFERENCES servers(id) ON DELETE CASCADE, user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  reason TEXT DEFAULT '', created_at TEXT NOT NULL, PRIMARY KEY(server_id,user_id));
CREATE TABLE IF NOT EXISTS roles(id TEXT PRIMARY KEY, server_id TEXT NOT NULL REFERENCES servers(id) ON DELETE CASCADE,
  name TEXT NOT NULL, color TEXT DEFAULT '#99aab5', permissions INTEGER DEFAULT 0, position INTEGER DEFAULT 0, created_at TEXT NOT NULL);
CREATE TABLE IF NOT EXISTS member_roles(server_id TEXT NOT NULL, user_id TEXT NOT NULL, role_id TEXT NOT NULL REFERENCES roles(id) ON DELETE CASCADE,
  PRIMARY KEY(server_id,user_id,role_id));
CREATE TABLE IF NOT EXISTS channels(id TEXT PRIMARY KEY, server_id TEXT NOT NULL REFERENCES servers(id) ON DELETE CASCADE,
  name TEXT NOT NULL, type TEXT NOT NULL DEFAULT 'text', topic TEXT DEFAULT '', category TEXT DEFAULT '',
  position INTEGER DEFAULT 0, created_at TEXT NOT NULL);
CREATE TABLE IF NOT EXISTS dms(id TEXT PRIMARY KEY, name TEXT DEFAULT '', is_group INTEGER DEFAULT 0,
  created_by TEXT REFERENCES users(id) ON DELETE SET NULL, created_at TEXT NOT NULL);
CREATE TABLE IF NOT EXISTS dm_members(dm_id TEXT NOT NULL REFERENCES dms(id) ON DELETE CASCADE, user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  last_read_at TEXT, PRIMARY KEY(dm_id,user_id));
CREATE TABLE IF NOT EXISTS messages(id TEXT PRIMARY KEY,
  channel_id TEXT REFERENCES channels(id) ON DELETE CASCADE, dm_id TEXT REFERENCES dms(id) ON DELETE CASCADE,
  server_id TEXT, author_id TEXT REFERENCES users(id) ON DELETE SET NULL, author_name TEXT DEFAULT '',
  content TEXT DEFAULT '', reply_to_id TEXT, attachment TEXT, poll TEXT,
  pinned INTEGER DEFAULT 0, edited_at TEXT, created_at TEXT NOT NULL);
CREATE INDEX IF NOT EXISTS idx_msg_channel ON messages(channel_id,created_at);
CREATE INDEX IF NOT EXISTS idx_msg_dm ON messages(dm_id,created_at);
CREATE TABLE IF NOT EXISTS reactions(message_id TEXT NOT NULL REFERENCES messages(id) ON DELETE CASCADE, user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  emoji TEXT NOT NULL, PRIMARY KEY(message_id,user_id,emoji));
CREATE TABLE IF NOT EXISTS poll_votes(message_id TEXT NOT NULL REFERENCES messages(id) ON DELETE CASCADE, user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  option_index INTEGER NOT NULL, PRIMARY KEY(message_id,user_id,option_index));
CREATE TABLE IF NOT EXISTS friends(user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE, friend_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  status TEXT NOT NULL DEFAULT 'pending', requested_by TEXT NOT NULL, created_at TEXT NOT NULL, PRIMARY KEY(user_id,friend_id));
CREATE TABLE IF NOT EXISTS blocks(user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE, target_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE, PRIMARY KEY(user_id,target_id));
CREATE TABLE IF NOT EXISTS mutes(user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE, target_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE, PRIMARY KEY(user_id,target_id));
CREATE TABLE IF NOT EXISTS notifications(id TEXT PRIMARY KEY, user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  type TEXT DEFAULT 'info', title TEXT DEFAULT '', body TEXT DEFAULT '', data TEXT DEFAULT '{}', read INTEGER DEFAULT 0, created_at TEXT NOT NULL);
CREATE TABLE IF NOT EXISTS reports(id TEXT PRIMARY KEY, message_id TEXT, server_id TEXT, reporter_id TEXT REFERENCES users(id) ON DELETE SET NULL,
  reason TEXT DEFAULT '', status TEXT DEFAULT 'open', resolved_by TEXT, created_at TEXT NOT NULL);
CREATE TABLE IF NOT EXISTS audit(id TEXT PRIMARY KEY, server_id TEXT NOT NULL, actor_id TEXT, action TEXT NOT NULL, details TEXT DEFAULT '', created_at TEXT NOT NULL);
CREATE TABLE IF NOT EXISTS ngwords(id TEXT PRIMARY KEY, server_id TEXT NOT NULL REFERENCES servers(id) ON DELETE CASCADE, word TEXT NOT NULL);
CREATE TABLE IF NOT EXISTS bot_rules(id TEXT PRIMARY KEY, server_id TEXT NOT NULL REFERENCES servers(id) ON DELETE CASCADE, trigger_text TEXT NOT NULL, response TEXT NOT NULL, created_by TEXT);
CREATE TABLE IF NOT EXISTS emojis(id TEXT PRIMARY KEY, server_id TEXT NOT NULL REFERENCES servers(id) ON DELETE CASCADE, name TEXT NOT NULL, url TEXT NOT NULL);
CREATE TABLE IF NOT EXISTS announcements(id TEXT PRIMARY KEY, title TEXT NOT NULL, body TEXT DEFAULT '', kind TEXT DEFAULT 'info',
  publish_at TEXT NOT NULL, starts_at TEXT, ends_at TEXT, recurrence TEXT DEFAULT 'none', banner INTEGER DEFAULT 0,
  posted INTEGER DEFAULT 0, created_by TEXT, created_at TEXT NOT NULL, updated_at TEXT NOT NULL);
CREATE TABLE IF NOT EXISTS posts(id TEXT PRIMARY KEY, author_id TEXT REFERENCES users(id) ON DELETE SET NULL, title TEXT NOT NULL, body TEXT DEFAULT '', tag TEXT DEFAULT '', created_at TEXT NOT NULL, updated_at TEXT NOT NULL);
CREATE TABLE IF NOT EXISTS post_comments(id TEXT PRIMARY KEY, post_id TEXT NOT NULL REFERENCES posts(id) ON DELETE CASCADE, author_id TEXT REFERENCES users(id) ON DELETE SET NULL, body TEXT NOT NULL, created_at TEXT NOT NULL);
CREATE TABLE IF NOT EXISTS post_likes(post_id TEXT NOT NULL REFERENCES posts(id) ON DELETE CASCADE, user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE, PRIMARY KEY(post_id,user_id));
CREATE TABLE IF NOT EXISTS post_bookmarks(post_id TEXT NOT NULL REFERENCES posts(id) ON DELETE CASCADE, user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE, PRIMARY KEY(post_id,user_id));
CREATE TABLE IF NOT EXISTS events(id TEXT PRIMARY KEY, creator_id TEXT REFERENCES users(id) ON DELETE SET NULL, title TEXT NOT NULL, description TEXT DEFAULT '',
  starts_at TEXT, ends_at TEXT, location TEXT DEFAULT '', category TEXT DEFAULT '', created_at TEXT NOT NULL);
CREATE TABLE IF NOT EXISTS event_participants(event_id TEXT NOT NULL REFERENCES events(id) ON DELETE CASCADE, user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE, PRIMARY KEY(event_id,user_id));
CREATE TABLE IF NOT EXISTS recruits(id TEXT PRIMARY KEY, creator_id TEXT REFERENCES users(id) ON DELETE SET NULL, title TEXT NOT NULL, game TEXT DEFAULT '',
  description TEXT DEFAULT '', slots INTEGER DEFAULT 4, status TEXT DEFAULT 'open', created_at TEXT NOT NULL);
CREATE TABLE IF NOT EXISTS recruit_applications(recruit_id TEXT NOT NULL REFERENCES recruits(id) ON DELETE CASCADE, user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  status TEXT DEFAULT 'pending', created_at TEXT NOT NULL, PRIMARY KEY(recruit_id,user_id));
CREATE TABLE IF NOT EXISTS channel_reads(user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE, channel_id TEXT NOT NULL REFERENCES channels(id) ON DELETE CASCADE,
  last_read_at TEXT NOT NULL, PRIMARY KEY(user_id,channel_id));
CREATE TABLE IF NOT EXISTS password_resets(token_hash TEXT PRIMARY KEY, user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE, expires_at TEXT NOT NULL);
`);

// ---------- permission bits ----------
export const PERM = { ADMIN: 1, MANAGE_SERVER: 2, MANAGE_CHANNELS: 4, MANAGE_ROLES: 8, KICK: 16, BAN: 32, MANAGE_MESSAGES: 64, CREATE_INVITE: 128, SEND_MESSAGES: 256, MANAGE_EMOJIS: 512 };
const ALL_PERMS = Object.values(PERM).reduce((a, b) => a | b, 0);
const PERM_NAMES = Object.fromEntries(Object.entries(PERM).map(([k, v]) => [v, k]));

// ---------- helpers ----------
const id = () => crypto.randomUUID();
const now = () => new Date().toISOString();
const sha256 = (s) => crypto.createHash('sha256').update(String(s)).digest('hex');
const inviteCode = () => crypto.randomBytes(6).toString('base64url').replace(/[^A-Za-z0-9]/g, '').slice(0, 8) || crypto.randomBytes(4).toString('hex');
function hashPassword(pw) {
  const salt = crypto.randomBytes(16).toString('hex');
  const hash = crypto.scryptSync(String(pw), salt, 64).toString('hex');
  return `scrypt$${salt}$${hash}`;
}
function verifyPassword(pw, stored) {
  try {
    const [, salt, hash] = String(stored).split('$');
    const calc = crypto.scryptSync(String(pw), salt, 64);
    return crypto.timingSafeEqual(calc, Buffer.from(hash, 'hex'));
  } catch { return false; }
}
const parseJson = (s, fb) => { try { const v = JSON.parse(s); return v ?? fb; } catch { return fb; } };
const str = (v, max = 2000) => (typeof v === 'string' ? v.slice(0, max) : '');
const clampInt = (v, d, lo, hi) => { const n = parseInt(v, 10); return Number.isFinite(n) ? Math.min(hi, Math.max(lo, n)) : d; };
class HttpError extends Error { constructor(status, message) { super(message); this.status = status; } }
const err = (status, msg) => { throw new HttpError(status, msg); };

// rate limiting: key -> timestamps[]
const rateBuckets = new Map();
function rateLimit(key, limit, windowMs) {
  const t = Date.now();
  const arr = (rateBuckets.get(key) || []).filter((x) => t - x < windowMs);
  if (arr.length >= limit) err(429, 'リクエストが多すぎます。少し待ってから再試行してください');
  arr.push(t); rateBuckets.set(key, arr);
}
setInterval(() => { const t = Date.now(); for (const [k, v] of rateBuckets) { const a = v.filter((x) => t - x < 3600e3); a.length ? rateBuckets.set(k, a) : rateBuckets.delete(k); } }, 600e3).unref();

// online presence: userId -> Set<ws>
const sockets = new Map();
const isOnline = (uid) => (sockets.get(uid)?.size || 0) > 0;
function wsSend(uid, obj) { for (const ws of sockets.get(uid) || []) if (ws.readyState === 1) ws.send(JSON.stringify(obj)); }
function wsBroadcastAll(obj) { for (const uid of sockets.keys()) wsSend(uid, obj); }

// ---------- public shapes (never include email) ----------
function publicUser(u, self = false) {
  if (!u) return null;
  const out = {
    id: u.id, username: u.username, displayName: u.display_name || u.username,
    avatarUrl: u.avatar_url || '', bannerUrl: u.banner_url || '', bio: u.bio || '',
    color: u.color || '#5865f2', link: u.link || '', status: u.status || 'online',
    customStatus: u.custom_status || '', isSiteAdmin: !!u.is_site_admin,
    createdAt: u.created_at, online: isOnline(u.id),
  };
  if (self) {
    const local = String(u.email || '').split('@')[0];
    out.emailMasked = `${local.slice(0, 1) || '*'}***@***`;
    out.theme = u.theme || 'dark';
    out.settings = parseJson(u.settings, {});
  }
  return out;
}
const getUser = (uid) => db.prepare('SELECT * FROM users WHERE id=?').get(uid);
const memberCount = (sid) => db.prepare('SELECT COUNT(*) c FROM members WHERE server_id=?').get(sid).c;
function publicServer(s, uid = null) {
  if (!s) return null;
  return {
    id: s.id, name: s.name, description: s.description || '', public: !!s.public, isPublic: !!s.public,
    category: s.category || '', tags: parseJson(s.tags, []), iconUrl: s.icon_url || '', bannerUrl: s.banner_url || '',
    ownerId: s.owner_id, inviteCode: s.invite_code, isOfficial: !!s.is_official,
    memberCount: memberCount(s.id),
    joined: uid ? !!db.prepare('SELECT 1 FROM members WHERE server_id=? AND user_id=?').get(s.id, uid) : false,
    welcomeMessage: s.welcome_message || '', botEnabled: !!s.bot_enabled, createdAt: s.created_at,
  };
}
const publicChannel = (c) => ({ id: c.id, serverId: c.server_id, name: c.name, type: c.type, topic: c.topic || '', category: c.category || '', position: c.position, createdAt: c.created_at });
const publicRole = (r) => ({ id: r.id, serverId: r.server_id, name: r.name, color: r.color, permissions: r.permissions, position: r.position });
const publicNotification = (n) => ({ id: n.id, type: n.type, title: n.title, body: n.body, data: parseJson(n.data, {}), read: !!n.read, createdAt: n.created_at });

function notify(uid, type, title, body = '', data = {}) {
  const n = { id: id(), user_id: uid, type, title, body, data: JSON.stringify(data), read: 0, created_at: now() };
  db.prepare('INSERT INTO notifications(id,user_id,type,title,body,data,read,created_at) VALUES(?,?,?,?,?,?,0,?)')
    .run(n.id, uid, type, title, body, n.data, n.created_at);
  wsSend(uid, { type: 'notification', notification: publicNotification(n) });
  return n;
}
function audit(sid, actorId, action, details = '') {
  db.prepare('INSERT INTO audit(id,server_id,actor_id,action,details,created_at) VALUES(?,?,?,?,?,?)').run(id(), sid, actorId, action, str(details, 500), now());
}

// ---------- server bootstrap: official server only, no dummy accounts ----------
function createDefaultRoles(sid) {
  const ins = db.prepare('INSERT INTO roles(id,server_id,name,color,permissions,position,created_at) VALUES(?,?,?,?,?,?,?)');
  const admin = id(), mod = id(), member = id();
  ins.run(admin, sid, '管理者', '#e74c3c', ALL_PERMS, 3, now());
  ins.run(mod, sid, 'モデレーター', '#3498db', PERM.KICK | PERM.BAN | PERM.MANAGE_MESSAGES | PERM.CREATE_INVITE | PERM.SEND_MESSAGES, 2, now());
  ins.run(member, sid, 'メンバー', '#99aab5', PERM.CREATE_INVITE | PERM.SEND_MESSAGES, 1, now());
  return { admin, mod, member };
}
function ensureOfficialServer() {
  let s = db.prepare('SELECT * FROM servers WHERE is_official=1').get();
  if (s) return s;
  const sid = id();
  db.prepare(`INSERT INTO servers(id,name,description,public,category,tags,owner_id,invite_code,is_official,welcome_message,bot_enabled,created_at)
    VALUES(?,?,?,?,?,?,?,?,1,?,1,?)`).run(sid, 'tokukama公式サーバー', 'Connect 2.0 / tokukama の公式サーバーです。お知らせや雑談はこちらで。',
    1, '公式', JSON.stringify(['公式', 'お知らせ']), null, inviteCode(), 'tokukama公式サーバーへようこそ！まずは #自己紹介 で挨拶してみましょう。', now());
  createDefaultRoles(sid);
  const ins = db.prepare('INSERT INTO channels(id,server_id,name,type,topic,category,position,created_at) VALUES(?,?,?,?,?,?,?,?)');
  ins.run(id(), sid, 'お知らせ', 'announce', '公式からのお知らせ', 'テキストチャンネル', 0, now());
  ins.run(id(), sid, '雑談', 'text', '自由に雑談しましょう', 'テキストチャンネル', 1, now());
  ins.run(id(), sid, '自己紹介', 'text', '自己紹介はこちら', 'テキストチャンネル', 2, now());
  ins.run(id(), sid, 'メディア', 'media', '画像や動画の共有', 'テキストチャンネル', 3, now());
  ins.run(id(), sid, 'ボイスラウンジ', 'voice', '', 'ボイスチャンネル', 4, now());
  ins.run(id(), sid, 'ステージ', 'stage', '', 'ボイスチャンネル', 5, now());
  return db.prepare('SELECT * FROM servers WHERE id=?').get(sid);
}
const officialServer = ensureOfficialServer();

function joinServer(sid, uid) {
  db.prepare('INSERT OR IGNORE INTO members(server_id,user_id,joined_at) VALUES(?,?,?)').run(sid, uid, now());
  const memberRole = db.prepare("SELECT id FROM roles WHERE server_id=? AND name='メンバー'").get(sid);
  if (memberRole) db.prepare('INSERT OR IGNORE INTO member_roles(server_id,user_id,role_id) VALUES(?,?,?)').run(sid, uid, memberRole.id);
}

// ---------- permissions ----------
function myPermissions(server, user) {
  if (!server || !user) return 0;
  if (user.is_site_admin || server.owner_id === user.id) return ALL_PERMS;
  const rows = db.prepare(`SELECT r.permissions p FROM member_roles mr JOIN roles r ON r.id=mr.role_id
    WHERE mr.server_id=? AND mr.user_id=?`).all(server.id, user.id);
  return rows.reduce((a, r) => a | r.p, 0);
}
const hasPerm = (server, user, bit) => { const p = myPermissions(server, user); return (p & PERM.ADMIN) !== 0 || (p & bit) !== 0; };
function requireMember(sid, uid) {
  const m = db.prepare('SELECT * FROM members WHERE server_id=? AND user_id=?').get(sid, uid);
  if (!m) err(403, 'このサーバーのメンバーではありません');
  return m;
}
function getServerOr404(sid) { const s = db.prepare('SELECT * FROM servers WHERE id=?').get(sid); if (!s) err(404, 'サーバーが見つかりません'); return s; }
function requirePerm(server, user, bit, msg = 'この操作を行う権限がありません') {
  requireMember(server.id, user.id);
  if (!hasPerm(server, user, bit)) err(403, msg);
}
function memberRoleLabel(server, uid) {
  if (server.owner_id === uid) return 'owner';
  const u = getUser(uid);
  if (u?.is_site_admin) return 'admin';
  const p = myPermissions(server, u);
  if (p & PERM.ADMIN) return 'admin';
  if (p & (PERM.KICK | PERM.BAN | PERM.MANAGE_MESSAGES)) return 'moderator';
  return 'member';
}

// ---------- messages ----------
function publicMessage(m, viewerId = null) {
  if (!m) return null;
  const author = m.author_id ? getUser(m.author_id) : null;
  const reactions = db.prepare('SELECT emoji, COUNT(*) c FROM reactions WHERE message_id=? GROUP BY emoji').all(m.id)
    .map((r) => ({
      emoji: r.emoji, count: r.c,
      userIds: db.prepare('SELECT user_id FROM reactions WHERE message_id=? AND emoji=?').all(m.id, r.emoji).map((x) => x.user_id),
      me: viewerId ? !!db.prepare('SELECT 1 FROM reactions WHERE message_id=? AND user_id=? AND emoji=?').get(m.id, viewerId, r.emoji) : false,
    }));
  let poll = null;
  if (m.poll) {
    const p = parseJson(m.poll, null);
    if (p) {
      const votes = p.options.map((_, i) => db.prepare('SELECT COUNT(*) c FROM poll_votes WHERE message_id=? AND option_index=?').get(m.id, i).c);
      poll = {
        question: p.question, options: p.options, multiple: !!p.multiple, anonymous: !!p.anonymous, endsAt: p.endsAt || null,
        votes, totalVotes: votes.reduce((a, b) => a + b, 0),
        myVotes: viewerId ? db.prepare('SELECT option_index FROM poll_votes WHERE message_id=? AND user_id=?').all(m.id, viewerId).map((x) => x.option_index) : [],
        voters: p.anonymous ? undefined : p.options.map((_, i) =>
          db.prepare('SELECT user_id FROM poll_votes WHERE message_id=? AND option_index=?').all(m.id, i).map((x) => publicUser(getUser(x.user_id)))),
      };
    }
  }
  let replyTo = null;
  if (m.reply_to_id) {
    const r = db.prepare('SELECT * FROM messages WHERE id=?').get(m.reply_to_id);
    if (r) replyTo = { id: r.id, content: r.content, author: r.author_id ? publicUser(getUser(r.author_id)) : null, authorName: r.author_name || '' };
  }
  return {
    id: m.id, channelId: m.channel_id, dmId: m.dm_id, serverId: m.server_id,
    author: author ? publicUser(author) : null, authorId: m.author_id,
    authorName: m.author_name || (author ? (author.display_name || author.username) : ''),
    content: m.content || '', replyToId: m.reply_to_id, replyTo,
    attachment: m.attachment ? parseJson(m.attachment, null) : null,
    poll, reactions, pinned: !!m.pinned, editedAt: m.edited_at, createdAt: m.created_at,
  };
}
function messageRecipients(m) {
  if (m.channel_id) {
    const ch = db.prepare('SELECT server_id FROM channels WHERE id=?').get(m.channel_id);
    if (!ch) return [];
    return db.prepare('SELECT user_id FROM members WHERE server_id=?').all(ch.server_id).map((r) => r.user_id);
  }
  if (m.dm_id) return db.prepare('SELECT user_id FROM dm_members WHERE dm_id=?').all(m.dm_id).map((r) => r.user_id);
  return [];
}
function broadcastMessage(m, type = 'message') {
  for (const uid of messageRecipients(m)) wsSend(uid, { type, message: publicMessage(m, uid) });
}
function insertMessage({ channelId = null, dmId = null, serverId = null, authorId = null, authorName = '', content = '', replyToId = null, attachment = null, poll = null }) {
  const m = {
    id: id(), channel_id: channelId, dm_id: dmId, server_id: serverId, author_id: authorId,
    author_name: authorName, content, reply_to_id: replyToId,
    attachment: attachment ? JSON.stringify(attachment) : null,
    poll: poll ? JSON.stringify(poll) : null, pinned: 0, edited_at: null, created_at: now(),
  };
  db.prepare(`INSERT INTO messages(id,channel_id,dm_id,server_id,author_id,author_name,content,reply_to_id,attachment,poll,pinned,edited_at,created_at)
    VALUES(?,?,?,?,?,?,?,?,?,?,0,NULL,?)`).run(m.id, m.channel_id, m.dm_id, m.server_id, m.author_id, m.author_name, m.content, m.reply_to_id, m.attachment, m.poll, m.created_at);
  return m;
}
function validatePoll(p) {
  if (!p) return null;
  const question = str(p.question, 300).trim();
  const options = Array.isArray(p.options) ? p.options.map((o) => str(o, 200).trim()).filter(Boolean).slice(0, 10) : [];
  if (!question || options.length < 2) err(400, '投票には質問と2つ以上の選択肢が必要です');
  return { question, options, multiple: !!p.multiple, anonymous: !!p.anonymous, endsAt: p.endsAt || null };
}
function validateAttachment(a) {
  if (!a) return null;
  if (typeof a !== 'object') err(400, '添付ファイルの形式が不正です');
  const url = str(a.url, 500);
  if (!url.startsWith('/uploads/')) err(400, '添付ファイルはアップロード済みファイルのみ指定できます');
  return { url, name: str(a.name, 255), mime: str(a.mime, 100), size: clampInt(a.size, 0, 0, MAX_UPLOAD_MB * 1024 * 1024) };
}
function checkNgWords(sid, content) {
  const words = db.prepare('SELECT word FROM ngwords WHERE server_id=?').all(sid);
  const lower = content.toLowerCase();
  for (const { word } of words) if (word && lower.includes(word.toLowerCase())) err(400, 'NGワードが含まれているため投稿できません');
}
function handleMentionsAndBot(server, channel, author, content) {
  const mentioned = new Set();
  for (const match of content.matchAll(/@([A-Za-z0-9_.\-]{3,24})/g)) {
    const u = db.prepare('SELECT * FROM users WHERE username=? COLLATE NOCASE').get(match[1]);
    if (!u || u.id === author.id || mentioned.has(u.id)) continue;
    if (!db.prepare('SELECT 1 FROM members WHERE server_id=? AND user_id=?').get(server.id, u.id)) continue;
    if (db.prepare('SELECT 1 FROM mutes WHERE user_id=? AND target_id=?').get(u.id, author.id)) continue;
    if (db.prepare('SELECT 1 FROM blocks WHERE user_id=? AND target_id=?').get(u.id, author.id)) continue;
    mentioned.add(u.id);
    notify(u.id, 'mention', `${author.display_name || author.username} さんがあなたをメンションしました`,
      content.slice(0, 140), { serverId: server.id, channelId: channel.id });
  }
  if (server.bot_enabled) {
    const rules = db.prepare('SELECT * FROM bot_rules WHERE server_id=?').all(server.id);
    for (const rule of rules) {
      if (rule.trigger_text && content.toLowerCase().includes(rule.trigger_text.toLowerCase())) {
        const sys = insertMessage({ channelId: channel.id, serverId: server.id, authorId: null, authorName: '自動応答', content: rule.response });
        broadcastMessage(sys);
        break;
      }
    }
  }
}

// ---------- sessions / auth ----------
const SESSION_DAYS = clampInt(process.env.SESSION_DAYS, 30, 1, 365);
function createSession(res, userId, req) {
  const token = crypto.randomBytes(32).toString('base64url');
  const expires = new Date(Date.now() + SESSION_DAYS * 86400e3);
  db.prepare('INSERT INTO sessions(token_hash,user_id,created_at,expires_at) VALUES(?,?,?,?)').run(sha256(token), userId, now(), expires.toISOString());
  res.setHeader('Set-Cookie', `connect_session=${token}; HttpOnly; Path=/; ${cookieAttrs(req)}; Max-Age=${SESSION_DAYS * 86400}`);
  return token;
}
function parseCookies(req) {
  const out = {};
  for (const part of String(req.headers.cookie || '').split(';')) {
    const i = part.indexOf('=');
    if (i > 0) out[part.slice(0, i).trim()] = decodeURIComponent(part.slice(i + 1).trim());
  }
  return out;
}
function currentUser(req) {
  const token = parseCookies(req).connect_session;
  if (!token) return null;
  const s = db.prepare('SELECT * FROM sessions WHERE token_hash=?').get(sha256(token));
  if (!s) return null;
  if (new Date(s.expires_at) < new Date()) { db.prepare('DELETE FROM sessions WHERE token_hash=?').run(s.token_hash); return null; }
  const u = getUser(s.user_id);
  return u && !u.is_banned ? u : null;
}
function requireAuth(req) { const u = currentUser(req); if (!u) err(401, 'ログインが必要です'); return u; }
function requireSiteAdmin(req) { const u = requireAuth(req); if (!u.is_site_admin) err(403, 'サイト管理人のみ実行できます'); return u; }
function recordLogin(userId, req, success) {
  db.prepare('INSERT INTO login_history(id,user_id,ip,user_agent,success,created_at) VALUES(?,?,?,?,?,?)')
    .run(id(), userId, clientIp(req), str(req.headers['user-agent'], 300), success ? 1 : 0, now());
}
function validatePassword(pw) {
  if (typeof pw !== 'string' || pw.length < 8) err(400, 'パスワードは8文字以上にしてください');
  if (pw.length > 200) err(400, 'パスワードが長すぎます');
  if (!/[A-Za-z]/.test(pw) || !/[0-9]/.test(pw)) err(400, 'パスワードには英字と数字の両方を含めてください');
}
// periodically drop expired sessions / reset tokens
setInterval(() => {
  db.prepare('DELETE FROM sessions WHERE expires_at<?').run(now());
  db.prepare('DELETE FROM password_resets WHERE expires_at<?').run(now());
}, 3600e3).unref();

// ---------- production / proxy helpers ----------
const HOST = process.env.HOST || '0.0.0.0';
const TRUST_PROXY = /^(1|true|yes)$/i.test(process.env.TRUST_PROXY || '');
const PUBLIC_URL = (process.env.PUBLIC_URL || '').replace(/\/+$/, '');
function isHttps(req) {
  if (PUBLIC_URL.startsWith('https://')) return true;
  if (TRUST_PROXY && String(req.headers['x-forwarded-proto'] || '').split(',')[0].trim() === 'https') return true;
  return !!req.socket.encrypted;
}
function clientIp(req) {
  if (TRUST_PROXY && req.headers['x-forwarded-for']) return String(req.headers['x-forwarded-for']).split(',')[0].trim();
  return req.socket.remoteAddress || '';
}
function publicBase(req) {
  if (PUBLIC_URL) return PUBLIC_URL;
  const proto = isHttps(req) ? 'https' : 'http';
  const host = (TRUST_PROXY && req.headers['x-forwarded-host']) || req.headers.host || `localhost:${PORT}`;
  return `${proto}://${host}`;
}
const inviteUrl = (req, code) => `${publicBase(req)}/invite/${code}`;

// ---------- http helpers ----------
function sendJson(res, status, obj) {
  const body = JSON.stringify(obj);
  res.writeHead(status, { 'Content-Type': 'application/json; charset=utf-8', 'Content-Length': Buffer.byteLength(body), 'Cache-Control': 'no-store' });
  res.end(body);
}
function readBody(req) {
  return new Promise((resolve, reject) => {
    const chunks = []; let size = 0;
    const limit = Math.ceil(MAX_UPLOAD_MB * 1.4 + 2) * 1024 * 1024;
    req.on('data', (c) => { size += c.length; if (size > limit) { reject(new HttpError(413, 'リクエストが大きすぎます')); req.destroy(); } else chunks.push(c); });
    req.on('end', () => {
      if (!chunks.length) return resolve({});
      try { resolve(JSON.parse(Buffer.concat(chunks).toString('utf8'))); }
      catch { reject(new HttpError(400, 'JSONの形式が不正です')); }
    });
    req.on('error', reject);
  });
}
function securityHeaders(res) {
  res.setHeader('X-Content-Type-Options', 'nosniff');
  res.setHeader('X-Frame-Options', 'DENY');
  res.setHeader('Referrer-Policy', 'strict-origin-when-cross-origin');
  res.setHeader('Permissions-Policy', 'camera=(self), microphone=(self), display-capture=(self), geolocation=()');
  res.setHeader('Content-Security-Policy', [
    "default-src 'self'",
    "script-src 'self'",
    "style-src 'self' 'unsafe-inline'",
    "img-src 'self' data: blob: https:",
    "media-src 'self' data: blob: https:",
    "font-src 'self' data:",
    "connect-src 'self' ws: wss: https:",
    "worker-src 'self' blob:",
    "frame-ancestors 'none'",
    "base-uri 'self'",
    "form-action 'self'",
  ].join('; '));
}
function csrfCheck(req) {
  if (['GET', 'HEAD', 'OPTIONS'].includes(req.method)) return;
  if (req.headers['x-connect-client'] !== '1') err(403, '不正なリクエストです（CSRF対策ヘッダーがありません）');
  const origin = req.headers.origin;
  if (origin) {
    let oh; try { oh = new URL(origin).hostname; } catch { err(403, '不正なOriginです'); }
    const host = String((TRUST_PROXY && req.headers['x-forwarded-host']) || req.headers.host || '').split(':')[0];
    if (PUBLIC_URL) { try { if (oh === new URL(PUBLIC_URL).hostname) return; } catch { /* ignore */ } }
    if (oh !== host) err(403, '不正なOriginです');
  }
}

// ---------- friends / dms shapes ----------
function friendLists(uid) {
  const rows = db.prepare('SELECT * FROM friends WHERE user_id=?').all(uid);
  const friends = [], requests = [];
  for (const r of rows) {
    const other = getUser(r.friend_id);
    if (!other) continue;
    if (r.status === 'accepted') friends.push(publicUser(other));
    else if (r.requested_by !== uid) requests.push({ user: publicUser(other), from: publicUser(other), direction: 'incoming', createdAt: r.created_at });
    else requests.push({ user: publicUser(other), to: publicUser(other), direction: 'outgoing', createdAt: r.created_at });
  }
  return { friends, friendRequests: requests };
}
function publicDm(dm, uid) {
  const members = db.prepare('SELECT user_id,last_read_at FROM dm_members WHERE dm_id=?').all(dm.id);
  const last = db.prepare('SELECT * FROM messages WHERE dm_id=? ORDER BY created_at DESC LIMIT 1').get(dm.id);
  const me = members.find((m) => m.user_id === uid);
  const unread = db.prepare('SELECT COUNT(*) c FROM messages WHERE dm_id=? AND author_id IS NOT ? AND created_at>?')
    .get(dm.id, uid, me?.last_read_at || '1970-01-01').c;
  const others = members.filter((m) => m.user_id !== uid).map((m) => publicUser(getUser(m.user_id))).filter(Boolean);
  return {
    id: dm.id, name: dm.name || (dm.is_group ? others.map((o) => o.displayName).join(', ') : (others[0]?.displayName || 'DM')),
    isGroup: !!dm.is_group, members: members.map((m) => publicUser(getUser(m.user_id))).filter(Boolean),
    others, lastMessage: last ? publicMessage(last, uid) : null, unread, createdAt: dm.created_at,
  };
}
function unreadSummary(uid) {
  const notifications = db.prepare('SELECT COUNT(*) c FROM notifications WHERE user_id=? AND read=0').get(uid).c;
  let dms = 0;
  for (const dm of db.prepare('SELECT d.* FROM dms d JOIN dm_members m ON m.dm_id=d.id WHERE m.user_id=?').all(uid)) dms += publicDm(dm, uid).unread;
  const channels = {};
  const rows = db.prepare(`SELECT c.id, cr.last_read_at FROM channels c JOIN members mb ON mb.server_id=c.server_id AND mb.user_id=?
    LEFT JOIN channel_reads cr ON cr.channel_id=c.id AND cr.user_id=?`).all(uid, uid);
  let channelTotal = 0;
  for (const r of rows) {
    const c = db.prepare('SELECT COUNT(*) c FROM messages WHERE channel_id=? AND author_id IS NOT ? AND created_at>?')
      .get(r.id, uid, r.last_read_at || '1970-01-01').c;
    if (c) { channels[r.id] = c; channelTotal += c; }
  }
  return { total: notifications + dms + channelTotal, notifications, dms, channels };
}
function mePayload(user) {
  const servers = db.prepare('SELECT s.* FROM servers s JOIN members m ON m.server_id=s.id WHERE m.user_id=? ORDER BY s.is_official DESC, m.joined_at')
    .all(user.id).map((s) => publicServer(s, user.id));
  const { friends, friendRequests } = friendLists(user.id);
  const dms = db.prepare('SELECT d.* FROM dms d JOIN dm_members m ON m.dm_id=d.id WHERE m.user_id=? ORDER BY d.created_at DESC')
    .all(user.id).map((d) => publicDm(d, user.id));
  const notifications = db.prepare('SELECT * FROM notifications WHERE user_id=? ORDER BY created_at DESC LIMIT 50').all(user.id).map(publicNotification);
  return { user: publicUser(user, true), servers, friends, friendRequests, dms, notifications, unread: unreadSummary(user.id) };
}

// ---------- announcements ----------
function announcementVisible(a, t = new Date()) {
  if (new Date(a.publish_at) > t) return false;
  const starts = a.starts_at ? new Date(a.starts_at) : new Date(a.publish_at);
  const ends = a.ends_at ? new Date(a.ends_at) : null;
  if (!ends) return t >= starts;
  if (a.recurrence === 'none' || !a.recurrence) return t >= starts && t < ends;
  const period = a.recurrence === 'daily' ? 86400e3 : 7 * 86400e3;
  const duration = Math.max(ends - starts, 0);
  if (t < starts) return false;
  const cycleStart = starts.getTime() + Math.floor((t - starts) / period) * period;
  return t.getTime() < cycleStart + duration;
}
function publicAnnouncement(a) {
  return {
    id: a.id, title: a.title, body: a.body, kind: a.kind, publishAt: a.publish_at,
    startsAt: a.starts_at, endsAt: a.ends_at, recurrence: a.recurrence, banner: !!a.banner,
    createdAt: a.created_at, updatedAt: a.updated_at,
  };
}
function postAnnouncementToOfficial(a) {
  const ch = db.prepare("SELECT * FROM channels WHERE server_id=? AND name='お知らせ' ORDER BY position LIMIT 1").get(officialServer.id)
    || db.prepare("SELECT * FROM channels WHERE server_id=? AND type IN ('announce','text') ORDER BY position LIMIT 1").get(officialServer.id);
  if (ch) {
    const m = insertMessage({ channelId: ch.id, serverId: officialServer.id, authorId: null, authorName: 'tokukama公式', content: `📢 **${a.title}**\n${a.body}` });
    broadcastMessage(m);
  }
  db.prepare('UPDATE announcements SET posted=1 WHERE id=?').run(a.id);
  wsBroadcastAll({ type: 'announcement', announcement: publicAnnouncement(a) });
}
function processScheduledAnnouncements() {
  const due = db.prepare('SELECT * FROM announcements WHERE posted=0 AND publish_at<=?').all(now());
  for (const a of due) postAnnouncementToOfficial(a);
}
setInterval(processScheduledAnnouncements, 15000).unref();

// ---------- posts / events / recruits shapes ----------
function publicPost(p, uid) {
  const comments = db.prepare('SELECT * FROM post_comments WHERE post_id=? ORDER BY created_at').all(p.id)
    .map((c) => ({ id: c.id, author: publicUser(getUser(c.author_id)), body: c.body, createdAt: c.created_at }));
  return {
    id: p.id, author: publicUser(getUser(p.author_id)), title: p.title, body: p.body, tag: p.tag,
    comments, commentCount: comments.length,
    likeCount: db.prepare('SELECT COUNT(*) c FROM post_likes WHERE post_id=?').get(p.id).c,
    liked: uid ? !!db.prepare('SELECT 1 FROM post_likes WHERE post_id=? AND user_id=?').get(p.id, uid) : false,
    bookmarked: uid ? !!db.prepare('SELECT 1 FROM post_bookmarks WHERE post_id=? AND user_id=?').get(p.id, uid) : false,
    createdAt: p.created_at, updatedAt: p.updated_at,
  };
}
function publicEvent(e, uid) {
  const parts = db.prepare('SELECT user_id FROM event_participants WHERE event_id=?').all(e.id).map((r) => publicUser(getUser(r.user_id))).filter(Boolean);
  return {
    id: e.id, creator: publicUser(getUser(e.creator_id)), title: e.title, description: e.description,
    startsAt: e.starts_at, endsAt: e.ends_at, location: e.location, category: e.category,
    participants: parts, participantCount: parts.length,
    joined: uid ? parts.some((p) => p.id === uid) : false, createdAt: e.created_at,
  };
}
function publicRecruit(r, uid) {
  const apps = db.prepare('SELECT * FROM recruit_applications WHERE recruit_id=? ORDER BY created_at').all(r.id)
    .map((a) => ({ user: publicUser(getUser(a.user_id)), status: a.status, createdAt: a.created_at }));
  return {
    id: r.id, creator: publicUser(getUser(r.creator_id)), title: r.title, game: r.game, description: r.description,
    slots: r.slots, status: r.status, applications: apps,
    approvedCount: apps.filter((a) => a.status === 'approved').length,
    myStatus: uid ? (apps.find((a) => a.user?.id === uid)?.status || null) : null, createdAt: r.created_at,
  };
}

// ---------- AI (rule-based fallback, no AI account) ----------
async function runAi(action, text) {
  const apiKey = process.env.AI_API_KEY;
  if (apiKey) {
    const url = process.env.AI_API_URL || 'https://api.openai.com/v1/chat/completions';
    const prompts = { summary: '次の文章を日本語で簡潔に要約してください。', faq: '次の内容からFAQ（Q&A形式）を作成してください。', proofread: '次の文章を校正し、修正後の文章だけを返してください。', translate: '次の文章を自然な英語に翻訳してください（英語なら日本語に）。', draft: '次のメモを基に丁寧な文章の下書きを作成してください。' };
    const resp = await fetch(url, {
      method: 'POST', headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${apiKey}` },
      body: JSON.stringify({ model: process.env.AI_MODEL || 'gpt-4o-mini', messages: [{ role: 'system', content: prompts[action] || prompts.summary }, { role: 'user', content: text }] }),
    });
    if (!resp.ok) err(502, '外部AI APIの呼び出しに失敗しました');
    const data = await resp.json();
    return { result: data.choices?.[0]?.message?.content || '', source: 'external' };
  }
  if (action === 'translate') return { result: '翻訳は外部AI（AI_API_KEY）が未設定のため利用できません。管理者が環境変数を設定すると有効になります。', source: 'unavailable', unavailable: true };
  if (action === 'summary') {
    const sentences = text.split(/(?<=[。！？.!?])\s*/).map((s) => s.trim()).filter(Boolean);
    const picked = sentences.slice(0, 3).join('');
    return { result: (picked || text.slice(0, 200)) + (sentences.length > 3 ? '（冒頭部分の抜粋要約です）' : ''), source: 'rule-based' };
  }
  if (action === 'faq') {
    const lines = text.split(/\n+/).map((s) => s.trim()).filter(Boolean).slice(0, 5);
    return { result: lines.map((l, i) => `Q${i + 1}. ${l.replace(/[。]$/, '')}について教えてください。\nA${i + 1}. ${l}`).join('\n\n') || 'Q. 内容について教えてください。\nA. 詳細は本文をご確認ください。', source: 'rule-based' };
  }
  if (action === 'proofread') {
    const fixed = text.replace(/[ \t]+/g, ' ').replace(/([。！？])\s+/g, '$1').replace(/、、+/g, '、').replace(/。。+/g, '。').trim();
    return { result: fixed, source: 'rule-based' };
  }
  if (action === 'draft') {
    return { result: `お世話になっております。\n\n${text.trim()}\n\nご確認のほど、よろしくお願いいたします。`, source: 'rule-based' };
  }
  err(400, '不明なAIアクションです');
}

// ---------- SMTP (minimal client, only used when SMTP_URL is set) ----------
function sendSmtpMail(to, subject, bodyText) {
  return new Promise((resolve, reject) => {
    let u; try { u = new URL(process.env.SMTP_URL); } catch { return reject(new Error('SMTP_URL invalid')); }
    const secure = u.protocol === 'smtps:';
    const port = Number(u.port || (secure ? 465 : 587));
    const from = process.env.SMTP_FROM || decodeURIComponent(u.username || 'no-reply@localhost');
    let sock = secure ? tls.connect(port, u.hostname, { servername: u.hostname }) : net.connect(port, u.hostname);
    let buf = ''; const queue = [];
    const fail = (e) => { try { sock.destroy(); } catch { /* noop */ } reject(e); };
    sock.setTimeout(15000, () => fail(new Error('SMTP timeout')));
    sock.on('error', fail);
    const onData = (d) => {
      buf += d.toString();
      let idx;
      while ((idx = buf.indexOf('\r\n')) >= 0) {
        const line = buf.slice(0, idx); buf = buf.slice(idx + 2);
        if (/^\d{3} /.test(line) && queue.length) queue.shift()(line);
      }
    };
    sock.on('data', onData);
    const cmd = (line) => new Promise((res) => { queue.push(res); if (line != null) sock.write(line + '\r\n'); });
    const expect = async (line, codes) => { const r = await cmd(line); if (!codes.includes(Number(r.slice(0, 3)))) throw new Error('SMTP error'); return r; };
    (async () => {
      await expect(null, [220]);
      let ehlo = await expect('EHLO connect.local', [250]);
      if (!secure && /STARTTLS/i.test(ehlo + buf)) {
        await expect('STARTTLS', [220]);
        sock.removeAllListeners('data');
        sock = tls.connect({ socket: sock, servername: u.hostname });
        sock.on('data', onData); sock.on('error', fail);
        await new Promise((res, rej) => { sock.once('secureConnect', res); sock.once('error', rej); });
        ehlo = await expect('EHLO connect.local', [250]);
      }
      if (u.username) {
        await expect('AUTH LOGIN', [334]);
        await expect(Buffer.from(decodeURIComponent(u.username)).toString('base64'), [334]);
        await expect(Buffer.from(decodeURIComponent(u.password || '')).toString('base64'), [235]);
      }
      await expect(`MAIL FROM:<${from}>`, [250]);
      await expect(`RCPT TO:<${to}>`, [250, 251]);
      await expect('DATA', [354]);
      const msg = [`From: ${from}`, `To: ${to}`, `Subject: =?UTF-8?B?${Buffer.from(subject).toString('base64')}?=`,
        'MIME-Version: 1.0', 'Content-Type: text/plain; charset=utf-8', '', bodyText.replace(/^\./gm, '..'), '.'].join('\r\n');
      await expect(msg, [250]);
      sock.write('QUIT\r\n'); sock.end(); resolve();
    })().catch(fail);
  });
}

// ---------- upload ----------
const ALLOWED_EXT = new Set(['png', 'jpg', 'jpeg', 'gif', 'webp', 'svg', 'mp4', 'webm', 'mov', 'mp3', 'wav', 'ogg', 'm4a', 'pdf', 'txt', 'md', 'zip', 'json', 'csv']);
const MIME_BY_EXT = { png: 'image/png', jpg: 'image/jpeg', jpeg: 'image/jpeg', gif: 'image/gif', webp: 'image/webp', svg: 'image/svg+xml', mp4: 'video/mp4', webm: 'video/webm', mov: 'video/quicktime', mp3: 'audio/mpeg', wav: 'audio/wav', ogg: 'audio/ogg', m4a: 'audio/mp4', pdf: 'application/pdf', txt: 'text/plain', md: 'text/markdown', zip: 'application/zip', json: 'application/json', csv: 'text/csv' };

// ---------- API router ----------
async function handleApi(req, res, url) {
  const p = url.pathname;
  const method = req.method;
  const seg = p.split('/').filter(Boolean); // ['api', ...]
  const body = ['POST', 'PATCH', 'PUT', 'DELETE'].includes(method) ? await readBody(req) : {};
  const ip = clientIp(req);

  if (p === '/api/config' && method === 'GET') {
    const turn = process.env.TURN_URL ? { urls: process.env.TURN_URL, username: process.env.TURN_USERNAME || '', credential: process.env.TURN_CREDENTIAL || '' } : null;
    return sendJson(res, 200, {
      googleEnabled: !!(process.env.GOOGLE_CLIENT_ID && process.env.GOOGLE_CLIENT_SECRET),
      smtpEnabled: !!process.env.SMTP_URL, aiEnabled: !!process.env.AI_API_KEY,
      turn, maxUploadMb: MAX_UPLOAD_MB, siteName: SITE_NAME, publicUrl: PUBLIC_URL || null,
      // WebSocket upgrade is unavailable on Vercel; the frontend then uses
      // polling instead of realtime (calls/typing indicators need WS).
      realtime: !IS_VERCEL, ephemeralData: IS_VERCEL,
    });
  }

  // ----- auth -----
  if (p === '/api/auth/register' && method === 'POST') {
    rateLimit(`auth:${ip}`, 30, 600e3);
    const username = str(body.username, 24).trim();
    const displayName = str(body.displayName, 50).trim() || username;
    const email = str(body.email, 254).trim().toLowerCase();
    if (!/^[A-Za-z0-9_.\-]{3,24}$/.test(username)) err(400, 'ユーザー名は英数字・_・.・- の3〜24文字にしてください');
    if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) err(400, 'メールアドレスの形式が正しくありません');
    validatePassword(body.password);
    if (db.prepare('SELECT 1 FROM users WHERE username=? COLLATE NOCASE').get(username)) err(409, 'そのユーザー名は既に使われています');
    if (db.prepare('SELECT 1 FROM users WHERE email=? COLLATE NOCASE').get(email)) err(409, 'そのメールアドレスは既に登録されています');
    const user = {
      id: id(), username, email, password_hash: hashPassword(body.password), display_name: displayName,
      is_site_admin: ADMIN_EMAIL && email === ADMIN_EMAIL ? 1 : 0, created_at: now(),
    };
    db.prepare(`INSERT INTO users(id,username,email,password_hash,display_name,is_site_admin,created_at) VALUES(?,?,?,?,?,?,?)`)
      .run(user.id, user.username, user.email, user.password_hash, user.display_name, user.is_site_admin, user.created_at);
    joinServer(officialServer.id, user.id);
    notify(user.id, 'welcome', 'Connect 2.0 / tokukama へようこそ！', 'tokukama公式サーバーに自動参加しました。#自己紹介 で挨拶してみましょう。', { serverId: officialServer.id });
    recordLogin(user.id, req, true);
    createSession(res, user.id, req);
    return sendJson(res, 201, { user: publicUser(getUser(user.id), true) });
  }
  if (p === '/api/auth/login' && method === 'POST') {
    rateLimit(`auth:${ip}`, 30, 600e3);
    const ident = str(body.emailOrUsername, 254).trim();
    const u = db.prepare('SELECT * FROM users WHERE email=? COLLATE NOCASE OR username=? COLLATE NOCASE').get(ident, ident);
    if (!u || !verifyPassword(body.password || '', u.password_hash)) {
      if (u) recordLogin(u.id, req, false);
      err(401, 'メールアドレス/ユーザー名またはパスワードが違います');
    }
    if (u.is_banned) err(403, 'このアカウントは停止されています');
    // re-check initial admin designation on login too (server-side only)
    if (ADMIN_EMAIL && u.email.toLowerCase() === ADMIN_EMAIL && !u.is_site_admin) {
      db.prepare('UPDATE users SET is_site_admin=1 WHERE id=?').run(u.id); u.is_site_admin = 1;
    }
    recordLogin(u.id, req, true);
    createSession(res, u.id, req);
    return sendJson(res, 200, { user: publicUser(u, true) });
  }
  if (p === '/api/auth/logout' && method === 'POST') {
    const token = parseCookies(req).connect_session;
    if (token) db.prepare('DELETE FROM sessions WHERE token_hash=?').run(sha256(token));
    res.setHeader('Set-Cookie', `connect_session=; HttpOnly; Path=/; ${cookieAttrs(req)}; Max-Age=0`);
    return sendJson(res, 200, { ok: true });
  }
  if (p === '/api/auth/forgot' && method === 'POST') {
    rateLimit(`auth:${ip}`, 30, 600e3);
    if (!process.env.SMTP_URL) err(503, 'メール送信が未設定です。管理者が SMTP_URL を設定するとパスワード再設定メールを利用できます');
    const email = str(body.email, 254).trim().toLowerCase();
    const u = db.prepare('SELECT * FROM users WHERE email=? COLLATE NOCASE').get(email);
    if (u) {
      const token = crypto.randomBytes(32).toString('base64url');
      db.prepare('INSERT INTO password_resets(token_hash,user_id,expires_at) VALUES(?,?,?)')
        .run(sha256(token), u.id, new Date(Date.now() + 3600e3).toISOString());
      try { await sendSmtpMail(u.email, 'Connect 2.0 パスワード再設定', `パスワード再設定リンク（1時間有効）:\n${publicBase(req)}/reset-password?token=${token}\n心当たりがない場合は無視してください。`); }
      catch { err(502, 'メール送信に失敗しました。時間をおいて再試行してください'); }
    }
    return sendJson(res, 200, { ok: true, message: '登録済みのメールアドレスであれば、再設定リンクを送信しました' });
  }
  if (p === '/api/auth/reset' && method === 'POST') {
    rateLimit(`auth:${ip}`, 30, 600e3);
    validatePassword(body.newPassword);
    const row = db.prepare('SELECT * FROM password_resets WHERE token_hash=?').get(sha256(str(body.token, 200)));
    if (!row || new Date(row.expires_at) < new Date()) err(400, '再設定リンクが無効か期限切れです');
    db.prepare('UPDATE users SET password_hash=? WHERE id=?').run(hashPassword(body.newPassword), row.user_id);
    db.prepare('DELETE FROM password_resets WHERE user_id=?').run(row.user_id);
    db.prepare('DELETE FROM sessions WHERE user_id=?').run(row.user_id);
    return sendJson(res, 200, { ok: true });
  }
  if (p === '/api/auth/google' && method === 'GET') {
    if (!process.env.GOOGLE_CLIENT_ID || !process.env.GOOGLE_CLIENT_SECRET) {
      err(503, 'Googleログインが未設定です。管理者が GOOGLE_CLIENT_ID / GOOGLE_CLIENT_SECRET を設定すると利用できます');
    }
    const state = crypto.randomBytes(16).toString('hex');
    res.setHeader('Set-Cookie', `connect_oauth_state=${state}; HttpOnly; Path=/; ${cookieAttrs(req)}; Max-Age=600`);
    const redirectUri = `${publicBase(req)}/api/auth/google/callback`;
    const authUrl = 'https://accounts.google.com/o/oauth2/v2/auth?' + new URLSearchParams({
      client_id: process.env.GOOGLE_CLIENT_ID, redirect_uri: redirectUri, response_type: 'code',
      scope: 'openid email profile', state, access_type: 'online', prompt: 'select_account',
    });
    res.writeHead(302, { Location: authUrl }); return res.end();
  }
  if (p === '/api/auth/google/callback' && method === 'GET') {
    if (!process.env.GOOGLE_CLIENT_ID || !process.env.GOOGLE_CLIENT_SECRET) err(503, 'Googleログインが未設定です');
    if (!url.searchParams.get('state') || url.searchParams.get('state') !== parseCookies(req).connect_oauth_state) err(400, 'OAuth stateが一致しません');
    const tokenResp = await fetch('https://oauth2.googleapis.com/token', {
      method: 'POST', headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
      body: new URLSearchParams({
        code: url.searchParams.get('code') || '', client_id: process.env.GOOGLE_CLIENT_ID,
        client_secret: process.env.GOOGLE_CLIENT_SECRET, redirect_uri: `${publicBase(req)}/api/auth/google/callback`, grant_type: 'authorization_code',
      }),
    });
    if (!tokenResp.ok) err(502, 'Google認証に失敗しました');
    const tokens = await tokenResp.json();
    const infoResp = await fetch('https://openidconnect.googleapis.com/v1/userinfo', { headers: { Authorization: `Bearer ${tokens.access_token}` } });
    if (!infoResp.ok) err(502, 'Googleユーザー情報の取得に失敗しました');
    const info = await infoResp.json();
    const email = String(info.email || '').toLowerCase();
    if (!email) err(400, 'Googleアカウントのメールアドレスを取得できませんでした');
    let u = db.prepare('SELECT * FROM users WHERE email=? COLLATE NOCASE').get(email);
    if (!u) {
      let base = email.split('@')[0].replace(/[^A-Za-z0-9_.\-]/g, '').slice(0, 20) || 'user';
      if (base.length < 3) base = (base + 'user').slice(0, 20);
      let username = base, n = 1;
      while (db.prepare('SELECT 1 FROM users WHERE username=? COLLATE NOCASE').get(username)) username = `${base}${++n}`.slice(0, 24);
      const uid = id();
      db.prepare('INSERT INTO users(id,username,email,password_hash,display_name,avatar_url,is_site_admin,created_at) VALUES(?,?,?,?,?,?,?,?)')
        .run(uid, username, email, hashPassword(crypto.randomBytes(24).toString('hex')), str(info.name, 50) || username,
          str(info.picture, 500), ADMIN_EMAIL && email === ADMIN_EMAIL ? 1 : 0, now());
      joinServer(officialServer.id, uid);
      notify(uid, 'welcome', 'Connect 2.0 / tokukama へようこそ！', 'tokukama公式サーバーに自動参加しました。', { serverId: officialServer.id });
      u = getUser(uid);
    }
    if (u.is_banned) err(403, 'このアカウントは停止されています');
    recordLogin(u.id, req, true);
    createSession(res, u.id, req);
    res.writeHead(302, { Location: '/' }); return res.end();
  }

  // ----- me -----
  if (p === '/api/me' && method === 'GET') return sendJson(res, 200, mePayload(requireAuth(req)));
  if (p === '/api/me' && method === 'PATCH') {
    const user = requireAuth(req);
    const fields = { displayName: 'display_name', bio: 'bio', color: 'color', link: 'link', status: 'status', customStatus: 'custom_status', avatarUrl: 'avatar_url', bannerUrl: 'banner_url', theme: 'theme' };
    for (const [k, col] of Object.entries(fields)) {
      if (body[k] !== undefined) {
        let v = str(body[k], k === 'bio' ? 500 : 300);
        if (k === 'status' && !['online', 'idle', 'dnd', 'invisible'].includes(v)) err(400, 'ステータスが不正です');
        if (k === 'link' && v && !/^https?:\/\//.test(v)) err(400, 'リンクは http(s):// で始めてください');
        db.prepare(`UPDATE users SET ${col}=? WHERE id=?`).run(v, user.id);
      }
    }
    if (body.settings !== undefined) {
      if (typeof body.settings !== 'object' || body.settings === null) err(400, 'settingsの形式が不正です');
      const merged = { ...parseJson(user.settings, {}), ...body.settings };
      db.prepare('UPDATE users SET settings=? WHERE id=?').run(JSON.stringify(merged).slice(0, 20000), user.id);
    }
    const updated = getUser(user.id);
    wsBroadcastAll({ type: 'presence', userId: user.id, online: isOnline(user.id), status: updated.status, user: publicUser(updated) });
    return sendJson(res, 200, { user: publicUser(updated, true) });
  }
  if (p === '/api/me/password' && method === 'POST') {
    const user = requireAuth(req);
    if (!verifyPassword(body.currentPassword || '', user.password_hash)) err(401, '現在のパスワードが違います');
    validatePassword(body.newPassword);
    db.prepare('UPDATE users SET password_hash=? WHERE id=?').run(hashPassword(body.newPassword), user.id);
    const token = parseCookies(req).connect_session;
    db.prepare('DELETE FROM sessions WHERE user_id=? AND token_hash<>?').run(user.id, sha256(token || ''));
    return sendJson(res, 200, { ok: true });
  }
  if (p === '/api/me' && method === 'DELETE') {
    const user = requireAuth(req);
    if (!verifyPassword(body.password || '', user.password_hash)) err(401, 'パスワードが違います');
    // delete owned non-official servers, then the account (FK cascades the rest)
    db.prepare('DELETE FROM servers WHERE owner_id=? AND is_official=0').run(user.id);
    db.prepare('DELETE FROM users WHERE id=?').run(user.id);
    res.setHeader('Set-Cookie', `connect_session=; HttpOnly; Path=/; ${cookieAttrs(req)}; Max-Age=0`);
    return sendJson(res, 200, { ok: true });
  }
  if (p === '/api/me/login-history' && method === 'GET') {
    const user = requireAuth(req);
    const history = db.prepare('SELECT ip,user_agent,success,created_at FROM login_history WHERE user_id=? ORDER BY created_at DESC LIMIT 50').all(user.id)
      .map((h) => ({ ip: h.ip, userAgent: h.user_agent, success: !!h.success, createdAt: h.created_at }));
    return sendJson(res, 200, { history });
  }

  // ----- upload -----
  if (p === '/api/upload' && method === 'POST') {
    const user = requireAuth(req);
    rateLimit(`upload:${user.id}`, 30, 600e3);
    const name = path.basename(str(body.name, 255));
    const ext = (name.split('.').pop() || '').toLowerCase();
    if (!ALLOWED_EXT.has(ext)) err(400, `この拡張子（.${ext}）のファイルはアップロードできません`);
    if (typeof body.dataBase64 !== 'string' || !body.dataBase64) err(400, 'ファイルデータがありません');
    const buf = Buffer.from(body.dataBase64.replace(/^data:[^;]+;base64,/, ''), 'base64');
    if (!buf.length) err(400, 'ファイルデータが不正です');
    if (buf.length > MAX_UPLOAD_MB * 1024 * 1024) err(413, `ファイルサイズは${MAX_UPLOAD_MB}MB以下にしてください`);
    const fileName = `${crypto.randomBytes(16).toString('hex')}.${ext}`;
    fs.writeFileSync(path.join(UPLOAD_DIR, fileName), buf);
    return sendJson(res, 201, { url: `/uploads/${fileName}`, name, mime: MIME_BY_EXT[ext] || str(body.mime, 100) || 'application/octet-stream', size: buf.length });
  }

  // ----- servers -----
  if (p === '/api/servers/mine' && method === 'GET') {
    const user = requireAuth(req);
    const servers = db.prepare('SELECT s.* FROM servers s JOIN members m ON m.server_id=s.id WHERE m.user_id=? ORDER BY s.is_official DESC, m.joined_at')
      .all(user.id).map((s) => publicServer(s, user.id));
    return sendJson(res, 200, { servers });
  }
  if (p === '/api/discover' && method === 'GET') {
    const user = requireAuth(req);
    const q = (url.searchParams.get('q') || '').trim();
    const category = (url.searchParams.get('category') || '').trim();
    let rows = db.prepare('SELECT * FROM servers WHERE public=1 ORDER BY is_official DESC, created_at').all();
    if (q) rows = rows.filter((s) => (s.name + s.description + s.tags).toLowerCase().includes(q.toLowerCase()));
    if (category) rows = rows.filter((s) => s.category === category);
    return sendJson(res, 200, { servers: rows.map((s) => publicServer(s, user.id)) });
  }
  if (p === '/api/servers' && method === 'POST') {
    const user = requireAuth(req);
    rateLimit(`server:${user.id}`, 10, 3600e3);
    const name = str(body.name, 100).trim();
    if (!name) err(400, 'サーバー名を入力してください');
    const sid = id();
    db.prepare(`INSERT INTO servers(id,name,description,public,category,tags,icon_url,banner_url,owner_id,invite_code,is_official,created_at)
      VALUES(?,?,?,?,?,?,?,?,?,?,0,?)`).run(sid, name, str(body.description, 1000), body.public ? 1 : 0,
      str(body.category, 50), JSON.stringify(Array.isArray(body.tags) ? body.tags.map((t) => str(t, 30)).slice(0, 10) : []),
      str(body.iconUrl, 500), str(body.bannerUrl, 500), user.id, inviteCode(), now());
    const roles = createDefaultRoles(sid);
    joinServer(sid, user.id);
    db.prepare('INSERT OR IGNORE INTO member_roles(server_id,user_id,role_id) VALUES(?,?,?)').run(sid, user.id, roles.admin);
    const ins = db.prepare('INSERT INTO channels(id,server_id,name,type,topic,category,position,created_at) VALUES(?,?,?,?,?,?,?,?)');
    ins.run(id(), sid, '一般', 'text', 'メインチャンネル', 'テキストチャンネル', 0, now());
    ins.run(id(), sid, 'お知らせ', 'announce', 'サーバーからのお知らせ', 'テキストチャンネル', 1, now());
    ins.run(id(), sid, '雑談', 'text', '', 'テキストチャンネル', 2, now());
    ins.run(id(), sid, 'ボイス', 'voice', '', 'ボイスチャンネル', 3, now());
    audit(sid, user.id, 'server.create', name);
    const s = getServerOr404(sid);
    return sendJson(res, 201, { server: { ...publicServer(s, user.id), inviteUrl: inviteUrl(req, s.invite_code) } });
  }
  // invite lookup / join
  if (seg[1] === 'invite' && seg[2]) {
    const user = requireAuth(req);
    const s = db.prepare('SELECT * FROM servers WHERE invite_code=?').get(seg[2]);
    if (!s) err(404, '招待リンクが無効です');
    if (method === 'GET' && seg.length === 3) return sendJson(res, 200, { server: publicServer(s, user.id) });
    if (method === 'POST' && seg[3] === 'join') {
      if (db.prepare('SELECT 1 FROM server_bans WHERE server_id=? AND user_id=?').get(s.id, user.id)) err(403, 'このサーバーからBANされています');
      const already = !!db.prepare('SELECT 1 FROM members WHERE server_id=? AND user_id=?').get(s.id, user.id);
      joinServer(s.id, user.id);
      if (!already && s.welcome_message) notify(user.id, 'welcome', `${s.name} へようこそ！`, s.welcome_message, { serverId: s.id });
      return sendJson(res, 200, { server: publicServer(s, user.id), joined: true });
    }
  }

  // /api/servers/:id/... and /api/channels/:id/... etc. handled below via seg matching
  if (seg[1] === 'servers' && seg[2] && seg[2] !== 'mine') {
    const user = requireAuth(req);
    const server = getServerOr404(seg[2]);
    const sub = seg[3];
    if (!sub && method === 'GET') {
      requireMember(server.id, user.id);
      const channels = db.prepare('SELECT * FROM channels WHERE server_id=? ORDER BY position, created_at').all(server.id).map(publicChannel);
      const members = db.prepare('SELECT u.*, m.timeout_until, m.joined_at FROM members m JOIN users u ON u.id=m.user_id WHERE m.server_id=? ORDER BY m.joined_at')
        .all(server.id).map((u) => ({
          ...publicUser(u), role: memberRoleLabel(server, u.id),
          roleIds: db.prepare('SELECT role_id FROM member_roles WHERE server_id=? AND user_id=?').all(server.id, u.id).map((r) => r.role_id),
          roles: db.prepare('SELECT r.* FROM member_roles mr JOIN roles r ON r.id=mr.role_id WHERE mr.server_id=? AND mr.user_id=?').all(server.id, u.id).map(publicRole),
          timeoutUntil: u.timeout_until, joinedAt: u.joined_at,
        }));
      const roles = db.prepare('SELECT * FROM roles WHERE server_id=? ORDER BY position DESC').all(server.id).map(publicRole);
      const perms = myPermissions(server, user);
      return sendJson(res, 200, {
        server: { ...publicServer(server, user.id), inviteUrl: inviteUrl(req, server.invite_code) },
        channels, members, roles, myRole: memberRoleLabel(server, user.id), myPermissions: perms,
        myPermissionNames: Object.entries(PERM).filter(([, v]) => perms & v).map(([k]) => k),
        emojis: db.prepare('SELECT * FROM emojis WHERE server_id=?').all(server.id).map((e) => ({ id: e.id, name: e.name, url: e.url })),
      });
    }
    if (!sub && method === 'PATCH') {
      requirePerm(server, user, PERM.MANAGE_SERVER);
      const fields = { name: 'name', description: 'description', category: 'category', iconUrl: 'icon_url', bannerUrl: 'banner_url', welcomeMessage: 'welcome_message' };
      for (const [k, col] of Object.entries(fields)) if (body[k] !== undefined) db.prepare(`UPDATE servers SET ${col}=? WHERE id=?`).run(str(body[k], 1000), server.id);
      if (body.public !== undefined) db.prepare('UPDATE servers SET public=? WHERE id=?').run(body.public ? 1 : 0, server.id);
      if (body.tags !== undefined) db.prepare('UPDATE servers SET tags=? WHERE id=?').run(JSON.stringify(Array.isArray(body.tags) ? body.tags.map((t) => str(t, 30)).slice(0, 10) : []), server.id);
      audit(server.id, user.id, 'server.update', '');
      return sendJson(res, 200, { server: publicServer(getServerOr404(server.id), user.id) });
    }
    if (!sub && method === 'DELETE') {
      if (server.is_official) err(400, '公式サーバーは削除できません');
      if (server.owner_id !== user.id && !user.is_site_admin) err(403, 'オーナーまたはサイト管理人のみ削除できます');
      db.prepare('DELETE FROM servers WHERE id=?').run(server.id);
      return sendJson(res, 200, { ok: true });
    }
    if (sub === 'join' && method === 'POST') {
      if (!server.public && !server.is_official) err(403, 'このサーバーは非公開です。招待リンクが必要です');
      if (db.prepare('SELECT 1 FROM server_bans WHERE server_id=? AND user_id=?').get(server.id, user.id)) err(403, 'このサーバーからBANされています');
      joinServer(server.id, user.id);
      if (server.welcome_message) notify(user.id, 'welcome', `${server.name} へようこそ！`, server.welcome_message, { serverId: server.id });
      return sendJson(res, 200, { server: publicServer(server, user.id), joined: true });
    }
    if (sub === 'leave' && method === 'POST') {
      requireMember(server.id, user.id);
      if (server.owner_id === user.id) err(400, 'オーナーは退出前に所有権を移譲してください');
      db.prepare('DELETE FROM members WHERE server_id=? AND user_id=?').run(server.id, user.id);
      db.prepare('DELETE FROM member_roles WHERE server_id=? AND user_id=?').run(server.id, user.id);
      return sendJson(res, 200, { ok: true });
    }
    if (sub === 'transfer' && method === 'POST') {
      if (server.owner_id !== user.id && !user.is_site_admin) err(403, 'オーナーのみ移譲できます');
      const target = getUser(str(body.userId, 100));
      if (!target) err(404, 'ユーザーが見つかりません');
      requireMember(server.id, target.id);
      db.prepare('UPDATE servers SET owner_id=? WHERE id=?').run(target.id, server.id);
      audit(server.id, user.id, 'server.transfer', target.username);
      notify(target.id, 'server', 'サーバーの所有権が移譲されました', server.name, { serverId: server.id });
      return sendJson(res, 200, { server: publicServer(getServerOr404(server.id), user.id) });
    }
    if (sub === 'invite' && seg[4] === 'regenerate' && method === 'POST') {
      requirePerm(server, user, PERM.CREATE_INVITE);
      const code = inviteCode();
      db.prepare('UPDATE servers SET invite_code=? WHERE id=?').run(code, server.id);
      audit(server.id, user.id, 'invite.regenerate', '');
      return sendJson(res, 200, { inviteCode: code, inviteUrl: inviteUrl(req, code) });
    }
    if (sub === 'settings' && method === 'PATCH') {
      requirePerm(server, user, PERM.MANAGE_SERVER);
      if (body.welcomeMessage !== undefined) db.prepare('UPDATE servers SET welcome_message=? WHERE id=?').run(str(body.welcomeMessage, 1000), server.id);
      if (body.botEnabled !== undefined) db.prepare('UPDATE servers SET bot_enabled=? WHERE id=?').run(body.botEnabled ? 1 : 0, server.id);
      return sendJson(res, 200, { server: publicServer(getServerOr404(server.id), user.id) });
    }
    if (sub === 'channels' && method === 'POST' && !seg[4]) {
      requirePerm(server, user, PERM.MANAGE_CHANNELS);
      const name = str(body.name, 100).trim();
      const type = ['text', 'voice', 'announce', 'forum', 'media', 'stage'].includes(body.type) ? body.type : 'text';
      if (!name) err(400, 'チャンネル名を入力してください');
      const pos = db.prepare('SELECT COALESCE(MAX(position),-1)+1 p FROM channels WHERE server_id=?').get(server.id).p;
      const ch = { id: id(), server_id: server.id, name, type, topic: str(body.topic, 500), category: str(body.category, 100), position: pos, created_at: now() };
      db.prepare('INSERT INTO channels(id,server_id,name,type,topic,category,position,created_at) VALUES(?,?,?,?,?,?,?,?)')
        .run(ch.id, ch.server_id, ch.name, ch.type, ch.topic, ch.category, ch.position, ch.created_at);
      audit(server.id, user.id, 'channel.create', name);
      return sendJson(res, 201, { channel: publicChannel(ch) });
    }
    if (sub === 'channels' && seg[4] === 'reorder' && method === 'POST') {
      requirePerm(server, user, PERM.MANAGE_CHANNELS);
      const ids = Array.isArray(body.ids) ? body.ids : [];
      ids.forEach((cid, i) => db.prepare('UPDATE channels SET position=? WHERE id=? AND server_id=?').run(i, str(cid, 100), server.id));
      return sendJson(res, 200, { channels: db.prepare('SELECT * FROM channels WHERE server_id=? ORDER BY position').all(server.id).map(publicChannel) });
    }
    if (sub === 'search' && method === 'GET') {
      requireMember(server.id, user.id);
      const q = (url.searchParams.get('q') || '').trim();
      if (!q) return sendJson(res, 200, { messages: [] });
      const rows = db.prepare(`SELECT m.* FROM messages m JOIN channels c ON c.id=m.channel_id
        WHERE c.server_id=? AND m.content LIKE ? ORDER BY m.created_at DESC LIMIT 100`).all(server.id, `%${q}%`);
      return sendJson(res, 200, { messages: rows.reverse().map((m) => publicMessage(m, user.id)) });
    }
    // roles
    if (sub === 'roles' && method === 'POST') {
      requirePerm(server, user, PERM.MANAGE_ROLES);
      const name = str(body.name, 50).trim();
      if (!name) err(400, 'ロール名を入力してください');
      const r = { id: id(), server_id: server.id, name, color: str(body.color, 20) || '#99aab5', permissions: clampInt(body.permissions, PERM.SEND_MESSAGES, 0, ALL_PERMS), position: 0, created_at: now() };
      db.prepare('INSERT INTO roles(id,server_id,name,color,permissions,position,created_at) VALUES(?,?,?,?,?,?,?)').run(r.id, r.server_id, r.name, r.color, r.permissions, r.position, r.created_at);
      audit(server.id, user.id, 'role.create', name);
      return sendJson(res, 201, { role: publicRole(r) });
    }
    // members moderation
    if (sub === 'members' && seg[4]) {
      const targetId = seg[4]; const action = seg[5];
      const target = getUser(targetId);
      if (!target) err(404, 'ユーザーが見つかりません');
      if (action === 'roles' && method === 'POST') {
        requirePerm(server, user, PERM.MANAGE_ROLES);
        requireMember(server.id, targetId);
        const roleIds = Array.isArray(body.roleIds) ? body.roleIds.map((r) => str(r, 100)) : [];
        db.prepare('DELETE FROM member_roles WHERE server_id=? AND user_id=?').run(server.id, targetId);
        for (const rid of roleIds) {
          if (db.prepare('SELECT 1 FROM roles WHERE id=? AND server_id=?').get(rid, server.id)) {
            db.prepare('INSERT OR IGNORE INTO member_roles(server_id,user_id,role_id) VALUES(?,?,?)').run(server.id, targetId, rid);
          }
        }
        audit(server.id, user.id, 'member.roles', target.username);
        return sendJson(res, 200, { ok: true, roleIds });
      }
      if (['kick', 'ban', 'unban', 'timeout'].includes(action) && method === 'POST') {
        if (targetId === user.id) err(400, '自分自身には実行できません');
        if (server.owner_id === targetId) err(403, 'オーナーには実行できません');
        if (action === 'kick') {
          requirePerm(server, user, PERM.KICK);
          requireMember(server.id, targetId);
          db.prepare('DELETE FROM members WHERE server_id=? AND user_id=?').run(server.id, targetId);
          db.prepare('DELETE FROM member_roles WHERE server_id=? AND user_id=?').run(server.id, targetId);
          notify(targetId, 'moderation', `${server.name} からキックされました`, str(body.reason, 300), { serverId: server.id });
        } else if (action === 'ban') {
          requirePerm(server, user, PERM.BAN);
          db.prepare('INSERT OR REPLACE INTO server_bans(server_id,user_id,reason,created_at) VALUES(?,?,?,?)').run(server.id, targetId, str(body.reason, 300), now());
          db.prepare('DELETE FROM members WHERE server_id=? AND user_id=?').run(server.id, targetId);
          db.prepare('DELETE FROM member_roles WHERE server_id=? AND user_id=?').run(server.id, targetId);
          notify(targetId, 'moderation', `${server.name} からBANされました`, str(body.reason, 300), { serverId: server.id });
        } else if (action === 'unban') {
          requirePerm(server, user, PERM.BAN);
          db.prepare('DELETE FROM server_bans WHERE server_id=? AND user_id=?').run(server.id, targetId);
        } else if (action === 'timeout') {
          requirePerm(server, user, PERM.MANAGE_MESSAGES);
          requireMember(server.id, targetId);
          const minutes = clampInt(body.minutes, 10, 0, 60 * 24 * 28);
          const until = minutes ? new Date(Date.now() + minutes * 60e3).toISOString() : null;
          db.prepare('UPDATE members SET timeout_until=? WHERE server_id=? AND user_id=?').run(until, server.id, targetId);
          notify(targetId, 'moderation', minutes ? `${server.name} で${minutes}分タイムアウトされました` : `${server.name} のタイムアウトが解除されました`, '', { serverId: server.id });
          audit(server.id, user.id, 'member.timeout', `${target.username} ${minutes}m`);
          return sendJson(res, 200, { ok: true, timeoutUntil: until });
        }
        audit(server.id, user.id, `member.${action}`, target.username);
        return sendJson(res, 200, { ok: true });
      }
    }
    if (sub === 'audit' && method === 'GET') {
      requirePerm(server, user, PERM.MANAGE_MESSAGES);
      const entries = db.prepare('SELECT * FROM audit WHERE server_id=? ORDER BY created_at DESC LIMIT 200').all(server.id)
        .map((a) => ({ id: a.id, actor: publicUser(getUser(a.actor_id)), action: a.action, details: a.details, createdAt: a.created_at }));
      return sendJson(res, 200, { audit: entries, entries });
    }
    if (sub === 'reports' && method === 'GET') {
      requirePerm(server, user, PERM.MANAGE_MESSAGES);
      const reports = db.prepare('SELECT * FROM reports WHERE server_id=? ORDER BY created_at DESC LIMIT 200').all(server.id).map((r) => publicReport(r, user.id));
      return sendJson(res, 200, { reports });
    }
    if (sub === 'ngwords') {
      if (method === 'GET') { requirePerm(server, user, PERM.MANAGE_MESSAGES); return sendJson(res, 200, { ngwords: db.prepare('SELECT * FROM ngwords WHERE server_id=?').all(server.id).map((w) => ({ id: w.id, word: w.word })) }); }
      if (method === 'POST') {
        requirePerm(server, user, PERM.MANAGE_MESSAGES);
        const word = str(body.word, 100).trim();
        if (!word) err(400, 'NGワードを入力してください');
        const wid = id();
        db.prepare('INSERT INTO ngwords(id,server_id,word) VALUES(?,?,?)').run(wid, server.id, word);
        audit(server.id, user.id, 'ngword.add', word);
        return sendJson(res, 201, { ngword: { id: wid, word } });
      }
      if (method === 'DELETE') {
        requirePerm(server, user, PERM.MANAGE_MESSAGES);
        const wid = seg[4] || body.id || url.searchParams.get('id');
        if (wid) db.prepare('DELETE FROM ngwords WHERE id=? AND server_id=?').run(wid, server.id);
        else if (body.word) db.prepare('DELETE FROM ngwords WHERE word=? AND server_id=?').run(str(body.word, 100), server.id);
        return sendJson(res, 200, { ok: true });
      }
    }
    if (sub === 'bot-rules') {
      if (method === 'GET') { requireMember(server.id, user.id); return sendJson(res, 200, { rules: db.prepare('SELECT * FROM bot_rules WHERE server_id=?').all(server.id).map(publicBotRule), botRules: db.prepare('SELECT * FROM bot_rules WHERE server_id=?').all(server.id).map(publicBotRule) }); }
      if (method === 'POST') {
        requirePerm(server, user, PERM.MANAGE_SERVER);
        const trigger = str(body.trigger, 200).trim(); const response = str(body.response, 2000).trim();
        if (!trigger || !response) err(400, 'トリガーと応答を入力してください');
        const rid = id();
        db.prepare('INSERT INTO bot_rules(id,server_id,trigger_text,response,created_by) VALUES(?,?,?,?,?)').run(rid, server.id, trigger, response, user.id);
        audit(server.id, user.id, 'bot-rule.create', trigger);
        return sendJson(res, 201, { rule: { id: rid, trigger, response } });
      }
      if (method === 'DELETE') {
        requirePerm(server, user, PERM.MANAGE_SERVER);
        const rid = seg[4] || body.id;
        if (rid) db.prepare('DELETE FROM bot_rules WHERE id=? AND server_id=?').run(rid, server.id);
        return sendJson(res, 200, { ok: true });
      }
    }
    if (sub === 'emojis') {
      if (method === 'GET') { requireMember(server.id, user.id); return sendJson(res, 200, { emojis: db.prepare('SELECT * FROM emojis WHERE server_id=?').all(server.id).map((e) => ({ id: e.id, name: e.name, url: e.url })) }); }
      if (method === 'POST') {
        requirePerm(server, user, PERM.MANAGE_EMOJIS);
        const name = str(body.name, 50).trim(); const emojiUrl = str(body.url, 500);
        if (!name || !emojiUrl) err(400, '絵文字名と画像URLを入力してください');
        const eid = id();
        db.prepare('INSERT INTO emojis(id,server_id,name,url) VALUES(?,?,?,?)').run(eid, server.id, name, emojiUrl);
        return sendJson(res, 201, { emoji: { id: eid, name, url: emojiUrl } });
      }
      if (method === 'DELETE') {
        requirePerm(server, user, PERM.MANAGE_EMOJIS);
        const eid = seg[4] || body.id;
        if (eid) db.prepare('DELETE FROM emojis WHERE id=? AND server_id=?').run(eid, server.id);
        return sendJson(res, 200, { ok: true });
      }
    }
    err(404, 'APIが見つかりません');
  }

  // ----- channels / messages -----
  if (seg[1] === 'channels' && seg[2]) {
    const user = requireAuth(req);
    const channel = db.prepare('SELECT * FROM channels WHERE id=?').get(seg[2]);
    if (!channel) err(404, 'チャンネルが見つかりません');
    const server = getServerOr404(channel.server_id);
    if (!seg[3] && method === 'PATCH') {
      requirePerm(server, user, PERM.MANAGE_CHANNELS);
      if (body.name !== undefined) db.prepare('UPDATE channels SET name=? WHERE id=?').run(str(body.name, 100), channel.id);
      if (body.topic !== undefined) db.prepare('UPDATE channels SET topic=? WHERE id=?').run(str(body.topic, 500), channel.id);
      if (body.category !== undefined) db.prepare('UPDATE channels SET category=? WHERE id=?').run(str(body.category, 100), channel.id);
      if (body.type !== undefined && ['text', 'voice', 'announce', 'forum', 'media', 'stage'].includes(body.type)) db.prepare('UPDATE channels SET type=? WHERE id=?').run(body.type, channel.id);
      audit(server.id, user.id, 'channel.update', channel.name);
      return sendJson(res, 200, { channel: publicChannel(db.prepare('SELECT * FROM channels WHERE id=?').get(channel.id)) });
    }
    if (!seg[3] && method === 'DELETE') {
      requirePerm(server, user, PERM.MANAGE_CHANNELS);
      db.prepare('DELETE FROM channels WHERE id=?').run(channel.id);
      audit(server.id, user.id, 'channel.delete', channel.name);
      return sendJson(res, 200, { ok: true });
    }
    if (seg[3] === 'messages' && method === 'GET') {
      requireMember(server.id, user.id);
      const before = url.searchParams.get('before');
      const q = (url.searchParams.get('q') || '').trim();
      let rows = db.prepare('SELECT * FROM messages WHERE channel_id=? ORDER BY created_at DESC, rowid DESC LIMIT 500').all(channel.id);
      if (before) { const b = db.prepare('SELECT created_at FROM messages WHERE id=?').get(before); if (b) rows = rows.filter((m) => m.created_at < b.created_at); }
      if (q) rows = rows.filter((m) => m.content.toLowerCase().includes(q.toLowerCase()));
      const messages = rows.slice(0, 100).reverse().map((m) => publicMessage(m, user.id));
      db.prepare('INSERT INTO channel_reads(user_id,channel_id,last_read_at) VALUES(?,?,?) ON CONFLICT(user_id,channel_id) DO UPDATE SET last_read_at=excluded.last_read_at')
        .run(user.id, channel.id, now());
      return sendJson(res, 200, { messages });
    }
    if (seg[3] === 'messages' && method === 'POST') {
      rateLimit(`post:${user.id}`, 60, 60e3);
      const member = requireMember(server.id, user.id);
      if (db.prepare('SELECT 1 FROM server_bans WHERE server_id=? AND user_id=?').get(server.id, user.id)) err(403, 'BANされているため投稿できません');
      if (member.timeout_until && new Date(member.timeout_until) > new Date()) err(403, 'タイムアウト中のため投稿できません');
      if (['voice', 'stage'].includes(channel.type)) err(400, 'ボイスチャンネルには投稿できません');
      const content = str(body.content, 4000).trim();
      const attachment = validateAttachment(body.attachment);
      const poll = validatePoll(body.poll);
      if (!content && !attachment && !poll) err(400, 'メッセージを入力してください');
      checkNgWords(server.id, content);
      const m = insertMessage({ channelId: channel.id, serverId: server.id, authorId: user.id, content, replyToId: body.replyToId ? str(body.replyToId, 100) : null, attachment, poll });
      broadcastMessage(m);
      handleMentionsAndBot(server, channel, user, content);
      db.prepare('INSERT INTO channel_reads(user_id,channel_id,last_read_at) VALUES(?,?,?) ON CONFLICT(user_id,channel_id) DO UPDATE SET last_read_at=excluded.last_read_at').run(user.id, channel.id, now());
      return sendJson(res, 201, { message: publicMessage(m, user.id) });
    }
    if (seg[3] === 'read' && method === 'POST') {
      requireMember(server.id, user.id);
      db.prepare('INSERT INTO channel_reads(user_id,channel_id,last_read_at) VALUES(?,?,?) ON CONFLICT(user_id,channel_id) DO UPDATE SET last_read_at=excluded.last_read_at').run(user.id, channel.id, now());
      return sendJson(res, 200, { ok: true });
    }
    err(404, 'APIが見つかりません');
  }
  if (seg[1] === 'messages' && seg[2]) {
    const user = requireAuth(req);
    const m = db.prepare('SELECT * FROM messages WHERE id=?').get(seg[2]);
    if (!m) err(404, 'メッセージが見つかりません');
    const server = m.server_id ? db.prepare('SELECT * FROM servers WHERE id=?').get(m.server_id) : null;
    const canModerate = server ? hasPerm(server, user, PERM.MANAGE_MESSAGES) : false;
    if (!seg[3] && method === 'PATCH') {
      if (m.author_id !== user.id) err(403, '自分のメッセージのみ編集できます');
      const content = str(body.content, 4000).trim();
      if (!content) err(400, 'メッセージを入力してください');
      if (server) checkNgWords(server.id, content);
      db.prepare('UPDATE messages SET content=?, edited_at=? WHERE id=?').run(content, now(), m.id);
      const updated = db.prepare('SELECT * FROM messages WHERE id=?').get(m.id);
      broadcastMessage(updated, 'message:update');
      return sendJson(res, 200, { message: publicMessage(updated, user.id) });
    }
    if (!seg[3] && method === 'DELETE') {
      if (m.author_id !== user.id && !canModerate) err(403, '削除する権限がありません');
      const recipients = messageRecipients(m);
      db.prepare('DELETE FROM messages WHERE id=?').run(m.id);
      for (const uid of recipients) wsSend(uid, { type: 'message:delete', messageId: m.id, channelId: m.channel_id, dmId: m.dm_id });
      if (server && m.author_id !== user.id) audit(server.id, user.id, 'message.delete', m.id);
      return sendJson(res, 200, { ok: true });
    }
    if (seg[3] === 'react' && method === 'POST') {
      if (server) requireMember(server.id, user.id);
      if (m.dm_id && !db.prepare('SELECT 1 FROM dm_members WHERE dm_id=? AND user_id=?').get(m.dm_id, user.id)) err(403, 'このDMのメンバーではありません');
      const emoji = str(body.emoji, 32).trim();
      if (!emoji) err(400, '絵文字を指定してください');
      const exists = db.prepare('SELECT 1 FROM reactions WHERE message_id=? AND user_id=? AND emoji=?').get(m.id, user.id, emoji);
      if (exists) db.prepare('DELETE FROM reactions WHERE message_id=? AND user_id=? AND emoji=?').run(m.id, user.id, emoji);
      else db.prepare('INSERT INTO reactions(message_id,user_id,emoji) VALUES(?,?,?)').run(m.id, user.id, emoji);
      broadcastMessage(m, 'message:update');
      return sendJson(res, 200, { message: publicMessage(m, user.id) });
    }
    if (seg[3] === 'pin' && method === 'POST') {
      if (!server || !canModerate) err(403, 'ピン留めする権限がありません');
      db.prepare('UPDATE messages SET pinned=? WHERE id=?').run(m.pinned ? 0 : 1, m.id);
      const updated = db.prepare('SELECT * FROM messages WHERE id=?').get(m.id);
      broadcastMessage(updated, 'message:update');
      return sendJson(res, 200, { message: publicMessage(updated, user.id) });
    }
    if (seg[3] === 'vote' && method === 'POST') {
      if (server) requireMember(server.id, user.id);
      if (m.dm_id && !db.prepare('SELECT 1 FROM dm_members WHERE dm_id=? AND user_id=?').get(m.dm_id, user.id)) err(403, 'このDMのメンバーではありません');
      const poll = m.poll ? parseJson(m.poll, null) : null;
      if (!poll) err(400, 'このメッセージには投票がありません');
      if (poll.endsAt && new Date(poll.endsAt) < new Date()) err(400, '投票は終了しています');
      const idx = clampInt(body.optionIndex, -1, -1, poll.options.length - 1);
      if (idx < 0) err(400, '選択肢が不正です');
      const already = db.prepare('SELECT 1 FROM poll_votes WHERE message_id=? AND user_id=? AND option_index=?').get(m.id, user.id, idx);
      if (already) db.prepare('DELETE FROM poll_votes WHERE message_id=? AND user_id=? AND option_index=?').run(m.id, user.id, idx);
      else {
        if (!poll.multiple) db.prepare('DELETE FROM poll_votes WHERE message_id=? AND user_id=?').run(m.id, user.id);
        db.prepare('INSERT INTO poll_votes(message_id,user_id,option_index) VALUES(?,?,?)').run(m.id, user.id, idx);
      }
      broadcastMessage(m, 'message:update');
      return sendJson(res, 200, { message: publicMessage(m, user.id) });
    }
    if (seg[3] === 'report' && method === 'POST') {
      const rid = id();
      db.prepare('INSERT INTO reports(id,message_id,server_id,reporter_id,reason,status,created_at) VALUES(?,?,?,?,?,?,?)')
        .run(rid, m.id, m.server_id, user.id, str(body.reason, 500), 'open', now());
      // notify server moderators / site admins
      const targets = server
        ? db.prepare('SELECT user_id FROM members WHERE server_id=?').all(server.id).map((r) => r.user_id)
            .filter((uid) => { const u = getUser(uid); return u && hasPerm(server, u, PERM.MANAGE_MESSAGES); })
        : db.prepare('SELECT id FROM users WHERE is_site_admin=1').all().map((r) => r.id);
      for (const uid of targets) if (uid !== user.id) notify(uid, 'report', 'メッセージが通報されました', str(body.reason, 200), { serverId: m.server_id, messageId: m.id, reportId: rid });
      return sendJson(res, 201, { ok: true, reportId: rid });
    }
    err(404, 'APIが見つかりません');
  }
  if (seg[1] === 'roles' && seg[2]) {
    const user = requireAuth(req);
    const role = db.prepare('SELECT * FROM roles WHERE id=?').get(seg[2]);
    if (!role) err(404, 'ロールが見つかりません');
    const server = getServerOr404(role.server_id);
    requirePerm(server, user, PERM.MANAGE_ROLES);
    if (method === 'PATCH') {
      if (body.name !== undefined) db.prepare('UPDATE roles SET name=? WHERE id=?').run(str(body.name, 50), role.id);
      if (body.color !== undefined) db.prepare('UPDATE roles SET color=? WHERE id=?').run(str(body.color, 20), role.id);
      if (body.permissions !== undefined) db.prepare('UPDATE roles SET permissions=? WHERE id=?').run(clampInt(body.permissions, 0, 0, ALL_PERMS), role.id);
      if (body.position !== undefined) db.prepare('UPDATE roles SET position=? WHERE id=?').run(clampInt(body.position, 0, 0, 100), role.id);
      audit(server.id, user.id, 'role.update', role.name);
      return sendJson(res, 200, { role: publicRole(db.prepare('SELECT * FROM roles WHERE id=?').get(role.id)) });
    }
    if (method === 'DELETE') {
      db.prepare('DELETE FROM roles WHERE id=?').run(role.id);
      audit(server.id, user.id, 'role.delete', role.name);
      return sendJson(res, 200, { ok: true });
    }
    err(404, 'APIが見つかりません');
  }
  if (seg[1] === 'reports' && seg[2] && seg[3] === 'resolve' && method === 'POST') {
    const user = requireAuth(req);
    const report = db.prepare('SELECT * FROM reports WHERE id=?').get(seg[2]);
    if (!report) err(404, '通報が見つかりません');
    const server = report.server_id ? db.prepare('SELECT * FROM servers WHERE id=?').get(report.server_id) : null;
    if (!user.is_site_admin && !(server && hasPerm(server, user, PERM.MANAGE_MESSAGES))) err(403, '通報を処理する権限がありません');
    db.prepare("UPDATE reports SET status='resolved', resolved_by=? WHERE id=?").run(user.id, report.id);
    if (server) audit(server.id, user.id, 'report.resolve', report.id);
    return sendJson(res, 200, { ok: true });
  }

  // ----- users / friends / blocks / mutes -----
  if (p === '/api/users/search' && method === 'GET') {
    const user = requireAuth(req);
    const q = (url.searchParams.get('q') || '').trim();
    if (!q) return sendJson(res, 200, { users: [] });
    const rows = db.prepare('SELECT * FROM users WHERE (username LIKE ? OR display_name LIKE ?) AND id<>? AND is_banned=0 LIMIT 30')
      .all(`%${q}%`, `%${q}%`, user.id);
    return sendJson(res, 200, { users: rows.map((u) => publicUser(u)) });
  }
  if (p === '/api/friends/request' && method === 'POST') {
    const user = requireAuth(req);
    const target = getUser(str(body.userId, 100));
    if (!target) err(404, 'ユーザーが見つかりません');
    if (target.id === user.id) err(400, '自分自身には申請できません');
    if (db.prepare('SELECT 1 FROM blocks WHERE user_id=? AND target_id=?').get(target.id, user.id)) err(403, 'このユーザーには申請できません');
    if (db.prepare('SELECT 1 FROM blocks WHERE user_id=? AND target_id=?').get(user.id, target.id)) err(403, 'ブロック中のユーザーには申請できません');
    const existing = db.prepare('SELECT * FROM friends WHERE user_id=? AND friend_id=?').get(user.id, target.id);
    if (existing?.status === 'accepted') err(409, '既にフレンドです');
    if (existing?.status === 'pending' && existing.requested_by === target.id) {
      // mutual request -> accept
      db.prepare("UPDATE friends SET status='accepted' WHERE (user_id=? AND friend_id=?) OR (user_id=? AND friend_id=?)").run(user.id, target.id, target.id, user.id);
      notify(target.id, 'friend', `${user.display_name || user.username} さんとフレンドになりました`, '', { userId: user.id });
      return sendJson(res, 200, { ok: true, status: 'accepted' });
    }
    if (existing) err(409, '既に申請済みです');
    db.prepare('INSERT INTO friends(user_id,friend_id,status,requested_by,created_at) VALUES(?,?,?,?,?)').run(user.id, target.id, 'pending', user.id, now());
    db.prepare('INSERT INTO friends(user_id,friend_id,status,requested_by,created_at) VALUES(?,?,?,?,?)').run(target.id, user.id, 'pending', user.id, now());
    notify(target.id, 'friend_request', 'フレンド申請が届きました', `${user.display_name || user.username} さんから`, { userId: user.id });
    return sendJson(res, 201, { ok: true, status: 'pending' });
  }
  if (seg[1] === 'friends' && seg[2]) {
    const user = requireAuth(req);
    const targetId = seg[2];
    if (seg[3] === 'accept' && method === 'POST') {
      const row = db.prepare('SELECT * FROM friends WHERE user_id=? AND friend_id=?').get(user.id, targetId);
      if (!row || row.status !== 'pending' || row.requested_by === user.id) err(404, '承認できる申請がありません');
      db.prepare("UPDATE friends SET status='accepted' WHERE (user_id=? AND friend_id=?) OR (user_id=? AND friend_id=?)").run(user.id, targetId, targetId, user.id);
      notify(targetId, 'friend', `${user.display_name || user.username} さんがフレンド申請を承認しました`, '', { userId: user.id });
      return sendJson(res, 200, { ok: true, status: 'accepted' });
    }
    if (!seg[3] && method === 'DELETE') {
      db.prepare('DELETE FROM friends WHERE (user_id=? AND friend_id=?) OR (user_id=? AND friend_id=?)').run(user.id, targetId, targetId, user.id);
      return sendJson(res, 200, { ok: true });
    }
    err(404, 'APIが見つかりません');
  }
  if ((seg[1] === 'blocks' || seg[1] === 'mutes') && seg[2] && method === 'POST') {
    const user = requireAuth(req);
    const target = getUser(seg[2]);
    if (!target) err(404, 'ユーザーが見つかりません');
    if (target.id === user.id) err(400, '自分自身は対象にできません');
    const table = seg[1] === 'blocks' ? 'blocks' : 'mutes';
    const exists = db.prepare(`SELECT 1 FROM ${table} WHERE user_id=? AND target_id=?`).get(user.id, target.id);
    if (exists) db.prepare(`DELETE FROM ${table} WHERE user_id=? AND target_id=?`).run(user.id, target.id);
    else db.prepare(`INSERT INTO ${table}(user_id,target_id) VALUES(?,?)`).run(user.id, target.id);
    return sendJson(res, 200, { ok: true, active: !exists, blocked: table === 'blocks' ? !exists : undefined, muted: table === 'mutes' ? !exists : undefined });
  }

  // ----- DMs -----
  if (p === '/api/dms' && method === 'GET') {
    const user = requireAuth(req);
    const dms = db.prepare('SELECT d.* FROM dms d JOIN dm_members m ON m.dm_id=d.id WHERE m.user_id=? ORDER BY d.created_at DESC')
      .all(user.id).map((d) => publicDm(d, user.id));
    return sendJson(res, 200, { dms });
  }
  if (p === '/api/dms' && method === 'POST') {
    const user = requireAuth(req);
    const userIds = [...new Set((Array.isArray(body.userIds) ? body.userIds : []).map((x) => str(x, 100)))].filter((x) => x && x !== user.id);
    if (!userIds.length) err(400, 'DMの相手を指定してください');
    for (const uid of userIds) {
      if (!getUser(uid)) err(404, 'ユーザーが見つかりません');
      if (db.prepare('SELECT 1 FROM blocks WHERE user_id=? AND target_id=?').get(uid, user.id)) err(403, 'このユーザーにはDMを送れません');
      if (db.prepare('SELECT 1 FROM blocks WHERE user_id=? AND target_id=?').get(user.id, uid)) err(403, 'ブロック中のユーザーにはDMを送れません');
    }
    if (userIds.length === 1 && !body.name) {
      const existing = db.prepare(`SELECT d.* FROM dms d WHERE d.is_group=0
        AND EXISTS(SELECT 1 FROM dm_members WHERE dm_id=d.id AND user_id=?)
        AND EXISTS(SELECT 1 FROM dm_members WHERE dm_id=d.id AND user_id=?)
        AND (SELECT COUNT(*) FROM dm_members WHERE dm_id=d.id)=2`).get(user.id, userIds[0]);
      if (existing) return sendJson(res, 200, { dm: publicDm(existing, user.id) });
    }
    const dm = { id: id(), name: str(body.name, 100), is_group: userIds.length > 1 || body.name ? 1 : 0, created_by: user.id, created_at: now() };
    db.prepare('INSERT INTO dms(id,name,is_group,created_by,created_at) VALUES(?,?,?,?,?)').run(dm.id, dm.name, dm.is_group, dm.created_by, dm.created_at);
    for (const uid of [user.id, ...userIds]) db.prepare('INSERT INTO dm_members(dm_id,user_id) VALUES(?,?)').run(dm.id, uid);
    return sendJson(res, 201, { dm: publicDm(dm, user.id) });
  }
  if (seg[1] === 'dms' && seg[2]) {
    const user = requireAuth(req);
    const dm = db.prepare('SELECT * FROM dms WHERE id=?').get(seg[2]);
    if (!dm) err(404, 'DMが見つかりません');
    if (!db.prepare('SELECT 1 FROM dm_members WHERE dm_id=? AND user_id=?').get(dm.id, user.id)) err(403, 'このDMのメンバーではありません');
    if (seg[3] === 'messages' && method === 'GET') {
      const before = url.searchParams.get('before');
      let rows = db.prepare('SELECT * FROM messages WHERE dm_id=? ORDER BY created_at DESC, rowid DESC LIMIT 500').all(dm.id);
      if (before) { const b = db.prepare('SELECT created_at FROM messages WHERE id=?').get(before); if (b) rows = rows.filter((m) => m.created_at < b.created_at); }
      const messages = rows.slice(0, 100).reverse().map((m) => publicMessage(m, user.id));
      db.prepare('UPDATE dm_members SET last_read_at=? WHERE dm_id=? AND user_id=?').run(now(), dm.id, user.id);
      return sendJson(res, 200, { messages, dm: publicDm(dm, user.id) });
    }
    if (seg[3] === 'messages' && method === 'POST') {
      rateLimit(`post:${user.id}`, 60, 60e3);
      const content = str(body.content, 4000).trim();
      const attachment = validateAttachment(body.attachment);
      const poll = validatePoll(body.poll);
      if (!content && !attachment && !poll) err(400, 'メッセージを入力してください');
      const m = insertMessage({ dmId: dm.id, authorId: user.id, content, replyToId: body.replyToId ? str(body.replyToId, 100) : null, attachment, poll });
      broadcastMessage(m);
      db.prepare('UPDATE dm_members SET last_read_at=? WHERE dm_id=? AND user_id=?').run(now(), dm.id, user.id);
      for (const r of db.prepare('SELECT user_id FROM dm_members WHERE dm_id=? AND user_id<>?').all(dm.id, user.id)) {
        if (isOnline(r.user_id)) continue;
        if (db.prepare('SELECT 1 FROM mutes WHERE user_id=? AND target_id=?').get(r.user_id, user.id)) continue;
        notify(r.user_id, 'dm', `${user.display_name || user.username} さんからDM`, content.slice(0, 140), { dmId: dm.id });
      }
      return sendJson(res, 201, { message: publicMessage(m, user.id) });
    }
    if (!seg[3] && method === 'GET') return sendJson(res, 200, { dm: publicDm(dm, user.id) });
    err(404, 'APIが見つかりません');
  }

  // ----- site admin / announcements -----
  if (p === '/api/admin/overview' && method === 'GET') {
    requireSiteAdmin(req);
    const users = db.prepare('SELECT * FROM users ORDER BY created_at').all().map((u) => ({ ...publicUser(u), isBanned: !!u.is_banned }));
    const servers = db.prepare('SELECT * FROM servers ORDER BY is_official DESC, created_at').all().map((s) => publicServer(s));
    const announcements = db.prepare('SELECT * FROM announcements ORDER BY created_at DESC').all().map(publicAnnouncement);
    const reports = db.prepare('SELECT * FROM reports ORDER BY created_at DESC LIMIT 200').all().map((r) => publicReport(r, null));
    return sendJson(res, 200, {
      stats: { userCount: users.length, serverCount: servers.length, messageCount: db.prepare('SELECT COUNT(*) c FROM messages').get().c, openReports: reports.filter((r) => r.status === 'open').length },
      users, servers, announcements, reports,
    });
  }
  if (p === '/api/admin/announcements' && method === 'POST') {
    const admin = requireSiteAdmin(req);
    const title = str(body.title, 200).trim();
    if (!title) err(400, 'タイトルを入力してください');
    const kind = ['info', 'update', 'maintenance'].includes(body.kind) ? body.kind : 'info';
    const recurrence = ['none', 'daily', 'weekly'].includes(body.recurrence) ? body.recurrence : 'none';
    const publishAt = body.publishAt ? new Date(body.publishAt).toISOString() : now();
    const a = {
      id: id(), title, body: str(body.body, 5000), kind, publish_at: publishAt,
      starts_at: body.startsAt ? new Date(body.startsAt).toISOString() : publishAt,
      ends_at: body.endsAt ? new Date(body.endsAt).toISOString() : null,
      recurrence, banner: body.banner ? 1 : 0, posted: 0, created_by: admin.id, created_at: now(), updated_at: now(),
    };
    db.prepare(`INSERT INTO announcements(id,title,body,kind,publish_at,starts_at,ends_at,recurrence,banner,posted,created_by,created_at,updated_at)
      VALUES(?,?,?,?,?,?,?,?,?,0,?,?,?)`).run(a.id, a.title, a.body, a.kind, a.publish_at, a.starts_at, a.ends_at, a.recurrence, a.banner, a.created_by, a.created_at, a.updated_at);
    if (new Date(publishAt) <= new Date()) postAnnouncementToOfficial(a);
    return sendJson(res, 201, { announcement: publicAnnouncement(db.prepare('SELECT * FROM announcements WHERE id=?').get(a.id)) });
  }
  if (seg[1] === 'admin' && seg[2] === 'announcements' && seg[3]) {
    requireSiteAdmin(req);
    const a = db.prepare('SELECT * FROM announcements WHERE id=?').get(seg[3]);
    if (!a) err(404, 'アナウンスが見つかりません');
    if (method === 'PATCH') {
      const fields = { title: 'title', body: 'body', kind: 'kind', recurrence: 'recurrence' };
      for (const [k, col] of Object.entries(fields)) if (body[k] !== undefined) db.prepare(`UPDATE announcements SET ${col}=? WHERE id=?`).run(str(body[k], 5000), a.id);
      for (const [k, col] of Object.entries({ publishAt: 'publish_at', startsAt: 'starts_at', endsAt: 'ends_at' })) {
        if (body[k] !== undefined) db.prepare(`UPDATE announcements SET ${col}=? WHERE id=?`).run(body[k] ? new Date(body[k]).toISOString() : null, a.id);
      }
      if (body.banner !== undefined) db.prepare('UPDATE announcements SET banner=? WHERE id=?').run(body.banner ? 1 : 0, a.id);
      db.prepare('UPDATE announcements SET updated_at=? WHERE id=?').run(now(), a.id);
      processScheduledAnnouncements();
      return sendJson(res, 200, { announcement: publicAnnouncement(db.prepare('SELECT * FROM announcements WHERE id=?').get(a.id)) });
    }
    if (method === 'DELETE') { db.prepare('DELETE FROM announcements WHERE id=?').run(a.id); return sendJson(res, 200, { ok: true }); }
    err(404, 'APIが見つかりません');
  }
  if (seg[1] === 'admin' && seg[2] === 'users' && seg[3]) {
    const admin = requireSiteAdmin(req);
    const target = getUser(seg[3]) || db.prepare('SELECT * FROM users WHERE username=? COLLATE NOCASE').get(seg[3]);
    if (!target) err(404, 'ユーザーが見つかりません');
    if (seg[4] === 'site-admin' && method === 'POST') {
      const grant = !!body.grant;
      if (!grant && target.id === admin.id) err(400, '自分自身の管理人権限は外せません');
      db.prepare('UPDATE users SET is_site_admin=? WHERE id=?').run(grant ? 1 : 0, target.id);
      notify(target.id, 'admin', grant ? 'サイト管理人に任命されました' : 'サイト管理人権限が外れました', '', {});
      return sendJson(res, 200, { user: publicUser(getUser(target.id)) });
    }
    if (seg[4] === 'ban' && method === 'POST') {
      const ban = body.ban !== false;
      if (ban && target.id === admin.id) err(400, '自分自身はBANできません');
      db.prepare('UPDATE users SET is_banned=? WHERE id=?').run(ban ? 1 : 0, target.id);
      if (ban) db.prepare('DELETE FROM sessions WHERE user_id=?').run(target.id);
      return sendJson(res, 200, { user: { ...publicUser(getUser(target.id)), isBanned: ban } });
    }
    err(404, 'APIが見つかりません');
  }
  if (p === '/api/announcements' && method === 'GET') {
    const list = db.prepare('SELECT * FROM announcements ORDER BY publish_at DESC').all()
      .filter((a) => announcementVisible(a)).map(publicAnnouncement);
    return sendJson(res, 200, { announcements: list });
  }

  // ----- home / notifications -----
  if (p === '/api/home' && method === 'GET') {
    const user = requireAuth(req);
    const { friends } = friendLists(user.id);
    const recentDms = db.prepare('SELECT d.* FROM dms d JOIN dm_members m ON m.dm_id=d.id WHERE m.user_id=? ORDER BY d.created_at DESC LIMIT 10')
      .all(user.id).map((d) => publicDm(d, user.id));
    const servers = db.prepare('SELECT s.* FROM servers s JOIN members m ON m.server_id=s.id WHERE m.user_id=? ORDER BY s.is_official DESC').all(user.id).map((s) => publicServer(s, user.id));
    const recommended = db.prepare('SELECT * FROM servers WHERE public=1 ORDER BY created_at DESC LIMIT 20').all()
      .map((s) => publicServer(s, user.id)).filter((s) => !s.joined).slice(0, 10);
    const events = db.prepare('SELECT * FROM events WHERE starts_at IS NULL OR starts_at>=? ORDER BY starts_at LIMIT 10').all(now()).map((e) => publicEvent(e, user.id));
    const recruits = db.prepare("SELECT * FROM recruits WHERE status='open' ORDER BY created_at DESC LIMIT 10").all().map((r) => publicRecruit(r, user.id));
    const posts = db.prepare('SELECT * FROM posts ORDER BY created_at DESC LIMIT 10').all().map((x) => publicPost(x, user.id));
    const notifications = db.prepare('SELECT * FROM notifications WHERE user_id=? ORDER BY created_at DESC LIMIT 20').all(user.id).map(publicNotification);
    return sendJson(res, 200, { friends, recentDms, servers, recommended, events, recruits, posts, notifications });
  }
  if (p === '/api/notifications' && method === 'GET') {
    const user = requireAuth(req);
    return sendJson(res, 200, { notifications: db.prepare('SELECT * FROM notifications WHERE user_id=? ORDER BY created_at DESC LIMIT 100').all(user.id).map(publicNotification) });
  }
  if (p === '/api/notifications/read' && method === 'POST') {
    const user = requireAuth(req);
    if (Array.isArray(body.ids) && body.ids.length) {
      for (const nid of body.ids) db.prepare('UPDATE notifications SET read=1 WHERE id=? AND user_id=?').run(str(nid, 100), user.id);
    } else if (body.id) db.prepare('UPDATE notifications SET read=1 WHERE id=? AND user_id=?').run(str(body.id, 100), user.id);
    else db.prepare('UPDATE notifications SET read=1 WHERE user_id=?').run(user.id);
    return sendJson(res, 200, { ok: true, unread: unreadSummary(user.id) });
  }

  // ----- posts (掲示板) -----
  if (p === '/api/posts' && method === 'GET') {
    const user = requireAuth(req);
    const q = (url.searchParams.get('q') || '').trim();
    const tag = (url.searchParams.get('tag') || '').trim();
    let rows = db.prepare('SELECT * FROM posts ORDER BY created_at DESC LIMIT 100').all();
    if (q) rows = rows.filter((x) => (x.title + x.body).toLowerCase().includes(q.toLowerCase()));
    if (tag) rows = rows.filter((x) => x.tag === tag);
    return sendJson(res, 200, { posts: rows.map((x) => publicPost(x, user.id)) });
  }
  if (p === '/api/posts' && method === 'POST') {
    const user = requireAuth(req);
    rateLimit(`post:${user.id}`, 60, 60e3);
    const title = str(body.title, 200).trim();
    if (!title) err(400, 'タイトルを入力してください');
    const post = { id: id(), author_id: user.id, title, body: str(body.body, 10000), tag: str(body.tag, 50), created_at: now(), updated_at: now() };
    db.prepare('INSERT INTO posts(id,author_id,title,body,tag,created_at,updated_at) VALUES(?,?,?,?,?,?,?)')
      .run(post.id, post.author_id, post.title, post.body, post.tag, post.created_at, post.updated_at);
    return sendJson(res, 201, { post: publicPost(post, user.id) });
  }
  if (seg[1] === 'posts' && seg[2]) {
    const user = requireAuth(req);
    const post = db.prepare('SELECT * FROM posts WHERE id=?').get(seg[2]);
    if (!post) err(404, '投稿が見つかりません');
    if (seg[3] === 'comments' && method === 'POST') {
      const text = str(body.body, 2000).trim();
      if (!text) err(400, 'コメントを入力してください');
      db.prepare('INSERT INTO post_comments(id,post_id,author_id,body,created_at) VALUES(?,?,?,?,?)').run(id(), post.id, user.id, text, now());
      if (post.author_id && post.author_id !== user.id) notify(post.author_id, 'post', '掲示板の投稿にコメントがつきました', text.slice(0, 120), { postId: post.id });
      return sendJson(res, 201, { post: publicPost(post, user.id) });
    }
    if ((seg[3] === 'like' || seg[3] === 'bookmark') && method === 'POST') {
      const table = seg[3] === 'like' ? 'post_likes' : 'post_bookmarks';
      const exists = db.prepare(`SELECT 1 FROM ${table} WHERE post_id=? AND user_id=?`).get(post.id, user.id);
      if (exists) db.prepare(`DELETE FROM ${table} WHERE post_id=? AND user_id=?`).run(post.id, user.id);
      else db.prepare(`INSERT INTO ${table}(post_id,user_id) VALUES(?,?)`).run(post.id, user.id);
      return sendJson(res, 200, { post: publicPost(post, user.id), active: !exists });
    }
    if (!seg[3] && method === 'PATCH') {
      if (post.author_id !== user.id && !user.is_site_admin) err(403, '編集する権限がありません');
      if (body.title !== undefined) db.prepare('UPDATE posts SET title=? WHERE id=?').run(str(body.title, 200), post.id);
      if (body.body !== undefined) db.prepare('UPDATE posts SET body=? WHERE id=?').run(str(body.body, 10000), post.id);
      if (body.tag !== undefined) db.prepare('UPDATE posts SET tag=? WHERE id=?').run(str(body.tag, 50), post.id);
      db.prepare('UPDATE posts SET updated_at=? WHERE id=?').run(now(), post.id);
      return sendJson(res, 200, { post: publicPost(db.prepare('SELECT * FROM posts WHERE id=?').get(post.id), user.id) });
    }
    if (!seg[3] && method === 'DELETE') {
      if (post.author_id !== user.id && !user.is_site_admin) err(403, '削除する権限がありません');
      db.prepare('DELETE FROM posts WHERE id=?').run(post.id);
      return sendJson(res, 200, { ok: true });
    }
    if (!seg[3] && method === 'GET') return sendJson(res, 200, { post: publicPost(post, user.id) });
    err(404, 'APIが見つかりません');
  }

  // ----- events -----
  if (p === '/api/events' && method === 'GET') {
    const user = requireAuth(req);
    return sendJson(res, 200, { events: db.prepare('SELECT * FROM events ORDER BY starts_at, created_at DESC LIMIT 100').all().map((e) => publicEvent(e, user.id)) });
  }
  if (p === '/api/events' && method === 'POST') {
    const user = requireAuth(req);
    const title = str(body.title, 200).trim();
    if (!title) err(400, 'タイトルを入力してください');
    const ev = {
      id: id(), creator_id: user.id, title, description: str(body.description, 5000),
      starts_at: body.startsAt ? new Date(body.startsAt).toISOString() : null,
      ends_at: body.endsAt ? new Date(body.endsAt).toISOString() : null,
      location: str(body.location, 200), category: str(body.category, 50), created_at: now(),
    };
    db.prepare('INSERT INTO events(id,creator_id,title,description,starts_at,ends_at,location,category,created_at) VALUES(?,?,?,?,?,?,?,?,?)')
      .run(ev.id, ev.creator_id, ev.title, ev.description, ev.starts_at, ev.ends_at, ev.location, ev.category, ev.created_at);
    db.prepare('INSERT INTO event_participants(event_id,user_id) VALUES(?,?)').run(ev.id, user.id);
    return sendJson(res, 201, { event: publicEvent(ev, user.id) });
  }
  if (seg[1] === 'events' && seg[2]) {
    const user = requireAuth(req);
    const ev = db.prepare('SELECT * FROM events WHERE id=?').get(seg[2]);
    if (!ev) err(404, 'イベントが見つかりません');
    if (seg[3] === 'join' && method === 'POST') {
      db.prepare('INSERT OR IGNORE INTO event_participants(event_id,user_id) VALUES(?,?)').run(ev.id, user.id);
      return sendJson(res, 200, { event: publicEvent(ev, user.id) });
    }
    if (seg[3] === 'cancel' && method === 'POST') {
      db.prepare('DELETE FROM event_participants WHERE event_id=? AND user_id=?').run(ev.id, user.id);
      return sendJson(res, 200, { event: publicEvent(ev, user.id) });
    }
    if (!seg[3] && method === 'DELETE') {
      if (ev.creator_id !== user.id && !user.is_site_admin) err(403, '削除する権限がありません');
      db.prepare('DELETE FROM events WHERE id=?').run(ev.id);
      return sendJson(res, 200, { ok: true });
    }
    err(404, 'APIが見つかりません');
  }

  // ----- recruits -----
  if (p === '/api/recruits' && method === 'GET') {
    const user = requireAuth(req);
    return sendJson(res, 200, { recruits: db.prepare('SELECT * FROM recruits ORDER BY created_at DESC LIMIT 100').all().map((r) => publicRecruit(r, user.id)) });
  }
  if (p === '/api/recruits' && method === 'POST') {
    const user = requireAuth(req);
    const title = str(body.title, 200).trim();
    if (!title) err(400, 'タイトルを入力してください');
    const r = { id: id(), creator_id: user.id, title, game: str(body.game, 100), description: str(body.description, 5000), slots: clampInt(body.slots, 4, 1, 100), status: 'open', created_at: now() };
    db.prepare('INSERT INTO recruits(id,creator_id,title,game,description,slots,status,created_at) VALUES(?,?,?,?,?,?,?,?)')
      .run(r.id, r.creator_id, r.title, r.game, r.description, r.slots, r.status, r.created_at);
    return sendJson(res, 201, { recruit: publicRecruit(r, user.id) });
  }
  if (seg[1] === 'recruits' && seg[2]) {
    const user = requireAuth(req);
    const r = db.prepare('SELECT * FROM recruits WHERE id=?').get(seg[2]);
    if (!r) err(404, '募集が見つかりません');
    if (seg[3] === 'apply' && method === 'POST') {
      if (r.status !== 'open') err(400, 'この募集は締め切られています');
      if (r.creator_id === user.id) err(400, '自分の募集には応募できません');
      db.prepare('INSERT OR IGNORE INTO recruit_applications(recruit_id,user_id,status,created_at) VALUES(?,?,?,?)').run(r.id, user.id, 'pending', now());
      if (r.creator_id) notify(r.creator_id, 'recruit', 'ゲーム募集に応募がありました', r.title, { recruitId: r.id, userId: user.id });
      return sendJson(res, 200, { recruit: publicRecruit(r, user.id) });
    }
    if (seg[3] === 'approve' && method === 'POST') {
      if (r.creator_id !== user.id && !user.is_site_admin) err(403, '募集者のみ承認できます');
      const targetId = str(body.userId, 100);
      const approved = db.prepare("SELECT COUNT(*) c FROM recruit_applications WHERE recruit_id=? AND status='approved'").get(r.id).c;
      const current = db.prepare('SELECT status FROM recruit_applications WHERE recruit_id=? AND user_id=?').get(r.id, targetId);
      if (!current) err(404, '応募が見つかりません');
      if (current.status !== 'approved' && approved >= r.slots) err(400, '募集人数に達しています');
      db.prepare("UPDATE recruit_applications SET status='approved' WHERE recruit_id=? AND user_id=?").run(r.id, targetId);
      notify(targetId, 'recruit', 'ゲーム募集への参加が承認されました', r.title, { recruitId: r.id });
      return sendJson(res, 200, { recruit: publicRecruit(r, user.id) });
    }
    if (seg[3] === 'close' && method === 'POST') {
      if (r.creator_id !== user.id && !user.is_site_admin) err(403, '募集者のみ締め切れます');
      db.prepare("UPDATE recruits SET status='closed' WHERE id=?").run(r.id);
      return sendJson(res, 200, { recruit: publicRecruit(db.prepare('SELECT * FROM recruits WHERE id=?').get(r.id), user.id) });
    }
    err(404, 'APIが見つかりません');
  }

  // ----- AI -----
  if (p === '/api/ai' && method === 'POST') {
    const user = requireAuth(req);
    rateLimit(`ai:${user.id}`, 30, 600e3);
    const action = str(body.action, 20);
    const text = str(body.text, 20000).trim();
    if (!text) err(400, 'テキストを入力してください');
    const out = await runAi(action, text);
    return sendJson(res, 200, { action, ...out });
  }

  err(404, 'APIが見つかりません');
}
function publicReport(r, viewerId) {
  const m = r.message_id ? db.prepare('SELECT * FROM messages WHERE id=?').get(r.message_id) : null;
  return {
    id: r.id, messageId: r.message_id, serverId: r.server_id,
    reporter: publicUser(getUser(r.reporter_id)), reason: r.reason, status: r.status,
    message: m ? publicMessage(m, viewerId) : null, createdAt: r.created_at,
  };
}
function publicBotRule(r) { return { id: r.id, serverId: r.server_id, trigger: r.trigger_text, response: r.response }; }

// ---------- CORS (split deployment, e.g. frontend on Vercel) ----------
const CORS_ORIGINS = (process.env.CORS_ORIGINS || '').split(',').map((s) => s.trim()).filter(Boolean);
function corsHeaders(req, res) {
  const origin = req.headers.origin;
  if (!origin || !CORS_ORIGINS.includes(origin)) return false;
  res.setHeader('Access-Control-Allow-Origin', origin);
  res.setHeader('Access-Control-Allow-Credentials', 'true');
  res.setHeader('Access-Control-Allow-Headers', 'X-Connect-Client, Content-Type');
  res.setHeader('Access-Control-Allow-Methods', 'GET, POST, PATCH, DELETE, OPTIONS');
  res.setHeader('Vary', 'Origin');
  return true;
}
function cookieAttrs(req) {
  // Cross-origin split deployment over https needs SameSite=None; Secure.
  if (CORS_ORIGINS.length && isHttps(req)) return 'SameSite=None; Secure';
  return `SameSite=Lax${isHttps(req) ? '; Secure' : ''}`;
}

// ---------- static files ----------
const MIME = { '.html': 'text/html; charset=utf-8', '.js': 'text/javascript', '.mjs': 'text/javascript', '.css': 'text/css', '.json': 'application/json', '.svg': 'image/svg+xml', '.png': 'image/png', '.jpg': 'image/jpeg', '.jpeg': 'image/jpeg', '.gif': 'image/gif', '.webp': 'image/webp', '.ico': 'image/x-icon', '.mp4': 'video/mp4', '.webm': 'video/webm', '.mp3': 'audio/mpeg', '.wav': 'audio/wav', '.ogg': 'audio/ogg', '.pdf': 'application/pdf', '.txt': 'text/plain; charset=utf-8', '.webmanifest': 'application/manifest+json', '.woff2': 'font/woff2' };
function serveFile(res, filePath, cache = 'public, max-age=3600') {
  const ext = path.extname(filePath).toLowerCase();
  res.writeHead(200, { 'Content-Type': MIME[ext] || 'application/octet-stream', 'Cache-Control': cache });
  fs.createReadStream(filePath).pipe(res);
}
function handleStatic(req, res, url) {
  const pathname = decodeURIComponent(url.pathname);
  if (pathname.startsWith('/uploads/')) {
    const name = path.basename(pathname);
    const fp = path.join(UPLOAD_DIR, name);
    if (!fp.startsWith(UPLOAD_DIR) || !fs.existsSync(fp) || !fs.statSync(fp).isFile()) {
      return sendJson(res, 404, { error: 'ファイルが見つかりません' });
    }
    // uploaded SVG must not execute scripts in our origin
    if (name.endsWith('.svg')) res.setHeader('Content-Security-Policy', "default-src 'none'; sandbox");
    res.setHeader('Content-Disposition', `inline; filename="${name}"`);
    return serveFile(res, fp, 'public, max-age=86400, immutable');
  }
  const candidate = path.join(DIST_DIR, pathname);
  if (pathname !== '/' && candidate.startsWith(DIST_DIR) && fs.existsSync(candidate) && fs.statSync(candidate).isFile()) {
    return serveFile(res, candidate, pathname.startsWith('/assets/') ? 'public, max-age=31536000, immutable' : 'public, max-age=3600');
  }
  const index = path.join(DIST_DIR, 'index.html');
  if (fs.existsSync(index)) return serveFile(res, index, 'no-cache');
  res.writeHead(404, { 'Content-Type': 'text/plain; charset=utf-8' });
  res.end('Connect 2.0: フロントエンドが未ビルドです（npm run build を実行してください）。APIは /api/config で確認できます。');
}

// ---------- main request handler (exported for serverless evaluation) ----------
export async function requestHandler(req, res) {
  securityHeaders(res);
  const url = new URL(req.url, 'http://localhost');
  const started = Date.now();
  res.on('finish', () => {
    // never log query strings or bodies (may contain tokens / addresses)
    console.log(`${req.method} ${url.pathname} ${res.statusCode} ${Date.now() - started}ms`);
  });
  try {
    const corsOk = corsHeaders(req, res);
    if (req.method === 'OPTIONS') {
      if (corsOk || !req.headers.origin) { res.writeHead(204); return res.end(); }
      return sendJson(res, 403, { error: '許可されていないOriginです' });
    }
    if (url.pathname === '/healthz') return sendJson(res, 200, { ok: true });
    if (url.pathname.startsWith('/api/')) {
      // CSRF: header required for mutations; cross-origin allowed only for CORS_ORIGINS
      if (!['GET', 'HEAD'].includes(req.method)) {
        if (req.headers['x-connect-client'] !== '1') err(403, '不正なリクエストです（CSRF対策ヘッダーがありません）');
        const origin = req.headers.origin;
        if (origin && !CORS_ORIGINS.includes(origin)) csrfCheck(req);
      }
      return await handleApi(req, res, url);
    }
    if (req.method !== 'GET' && req.method !== 'HEAD') return sendJson(res, 405, { error: 'メソッドが許可されていません' });
    return handleStatic(req, res, url);
  } catch (e) {
    if (res.headersSent) { try { res.end(); } catch { /* noop */ } return; }
    if (e instanceof HttpError) return sendJson(res, e.status, { error: e.message });
    console.error('internal error:', e?.message || 'unknown');
    return sendJson(res, 500, { error: 'サーバー内部エラーが発生しました' });
  }
}
export default requestHandler;

// ---------- HTTP + WebSocket server ----------
const server = http.createServer(requestHandler);
const wss = new WebSocketServer({ noServer: true });
const callRooms = new Map(); // room(channelId) -> Map<userId, ws>
const MAX_CALL_PEERS = 8;

server.on('upgrade', (req, socket, head) => {
  const url = new URL(req.url, 'http://localhost');
  if (url.pathname !== '/ws') { socket.destroy(); return; }
  const origin = req.headers.origin;
  if (origin && !CORS_ORIGINS.includes(origin)) {
    let oh; try { oh = new URL(origin).hostname; } catch { socket.destroy(); return; }
    const host = String((TRUST_PROXY && req.headers['x-forwarded-host']) || req.headers.host || '').split(':')[0];
    const publicHost = PUBLIC_URL ? (() => { try { return new URL(PUBLIC_URL).hostname; } catch { return ''; } })() : '';
    if (oh !== host && oh !== publicHost) { socket.destroy(); return; }
  }
  const user = currentUser(req);
  if (!user) { socket.write('HTTP/1.1 401 Unauthorized\r\n\r\n'); socket.destroy(); return; }
  wss.handleUpgrade(req, socket, head, (ws) => wss.emit('connection', ws, req, user));
});

function broadcastPresence(user) {
  wsBroadcastAll({ type: 'presence', userId: user.id, online: isOnline(user.id), status: user.status, user: publicUser(user) });
}
function leaveCall(ws) {
  if (!ws._callRoom) return;
  const room = callRooms.get(ws._callRoom);
  if (room) {
    room.delete(ws._user.id);
    for (const peer of room.values()) if (peer.readyState === 1) peer.send(JSON.stringify({ type: 'call:leave', room: ws._callRoom, user: publicUser(ws._user), userId: ws._user.id }));
    if (!room.size) callRooms.delete(ws._callRoom);
  }
  ws._callRoom = null;
}
wss.on('connection', (ws, req, user) => {
  ws._user = user; ws._callRoom = null; ws._alive = true;
  if (!sockets.has(user.id)) sockets.set(user.id, new Set());
  sockets.get(user.id).add(ws);
  ws.send(JSON.stringify({ type: 'hello', user: publicUser(user, true) }));
  broadcastPresence(user);
  ws.on('pong', () => { ws._alive = true; });
  ws.on('message', (raw) => {
    let msg; try { msg = JSON.parse(raw.toString()); } catch { return; }
    try {
      if (msg.type === 'ping') return ws.send(JSON.stringify({ type: 'pong' }));
      if (msg.type === 'typing') {
        let recipients = [];
        if (msg.channelId) {
          const ch = db.prepare('SELECT * FROM channels WHERE id=?').get(str(msg.channelId, 100));
          if (!ch || !db.prepare('SELECT 1 FROM members WHERE server_id=? AND user_id=?').get(ch.server_id, user.id)) return;
          recipients = db.prepare('SELECT user_id FROM members WHERE server_id=? AND user_id<>?').all(ch.server_id, user.id).map((r) => r.user_id);
        } else if (msg.dmId) {
          if (!db.prepare('SELECT 1 FROM dm_members WHERE dm_id=? AND user_id=?').get(str(msg.dmId, 100), user.id)) return;
          recipients = db.prepare('SELECT user_id FROM dm_members WHERE dm_id=? AND user_id<>?').all(str(msg.dmId, 100), user.id).map((r) => r.user_id);
        }
        for (const uid of recipients) wsSend(uid, { type: 'typing', channelId: msg.channelId || null, dmId: msg.dmId || null, user: publicUser(user) });
        return;
      }
      if (msg.type === 'call:join') {
        const roomId = str(msg.room, 100);
        const ch = db.prepare('SELECT * FROM channels WHERE id=?').get(roomId);
        if (!ch) return ws.send(JSON.stringify({ type: 'call:error', error: 'チャンネルが見つかりません' }));
        if (!db.prepare('SELECT 1 FROM members WHERE server_id=? AND user_id=?').get(ch.server_id, user.id)) {
          return ws.send(JSON.stringify({ type: 'call:error', error: 'このサーバーのメンバーではありません' }));
        }
        leaveCall(ws);
        if (!callRooms.has(roomId)) callRooms.set(roomId, new Map());
        const room = callRooms.get(roomId);
        if (!room.has(user.id) && room.size >= MAX_CALL_PEERS) {
          return ws.send(JSON.stringify({ type: 'call:full', room: roomId, error: `通話は最大${MAX_CALL_PEERS}人までです` }));
        }
        const peers = [...room.keys()].map((uid) => publicUser(getUser(uid))).filter(Boolean);
        room.set(user.id, ws); ws._callRoom = roomId;
        ws.send(JSON.stringify({ type: 'call:peers', room: roomId, peers }));
        for (const [uid, peer] of room) if (uid !== user.id && peer.readyState === 1) {
          peer.send(JSON.stringify({ type: 'call:join', room: roomId, user: publicUser(user) }));
        }
        return;
      }
      if (msg.type === 'call:leave') return leaveCall(ws);
      if (msg.type === 'rtc') {
        const roomId = str(msg.room, 100);
        const room = callRooms.get(roomId);
        if (!room || !room.has(user.id)) return;
        const target = room.get(str(msg.to, 100));
        if (target && target.readyState === 1) {
          target.send(JSON.stringify({ type: 'rtc', from: user.id, user: publicUser(user), room: roomId, data: msg.data }));
        }
        return;
      }
    } catch (e) { console.error('ws error:', e?.message || 'unknown'); }
  });
  const cleanup = () => {
    leaveCall(ws);
    const set = sockets.get(user.id);
    if (set) { set.delete(ws); if (!set.size) sockets.delete(user.id); }
    broadcastPresence(user);
  };
  ws.on('close', cleanup);
  ws.on('error', cleanup);
});
const heartbeat = setInterval(() => {
  for (const set of sockets.values()) for (const ws of set) {
    if (!ws._alive) { ws.terminate(); continue; }
    ws._alive = false; ws.ping();
  }
}, 30000);
heartbeat.unref();

processScheduledAnnouncements();
const isMain = process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url);
if (isMain) {
  server.listen(PORT, HOST, () => {
    console.log(`${SITE_NAME} listening on http://${HOST}:${PORT} (data: ${DATA_DIR})`);
  });
  let shuttingDown = false;
  const shutdown = (signal) => {
    if (shuttingDown) return; shuttingDown = true;
    console.log(`${signal} received, shutting down...`);
    clearInterval(heartbeat);
    for (const set of sockets.values()) for (const ws of set) try { ws.close(1001, 'server shutting down'); } catch { /* noop */ }
    wss.close();
    server.close(() => { try { db.close(); } catch { /* noop */ } process.exit(0); });
    setTimeout(() => { try { db.close(); } catch { /* noop */ } process.exit(0); }, 5000).unref();
  };
  process.on('SIGTERM', () => shutdown('SIGTERM'));
  process.on('SIGINT', () => shutdown('SIGINT'));
}
export { server, db };
