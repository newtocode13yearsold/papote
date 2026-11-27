// Papote — le serveur, sur Cloudflare.
//
// - Le Worker (en bas du fichier, "export default") reçoit toutes les adresses /api/...
//   Le reste (index.html, app.js, style.css...) est servi directement par Cloudflare.
// - Papote (Durable Object) = le cerveau : comptes, amis, groupes, messages, qui est en ligne.
//   Tout le monde y est connecté en direct par une WebSocket (une connexion qui reste ouverte).
// - BlobStore (Durable Object) = les photos et fichiers, un coffre par conversation.
import { DurableObject } from 'cloudflare:workers';

const USERNAME_RE = /^[A-Za-z0-9_.]{3,20}$/;
const EMAIL_RE = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;
const KEY_RE = /^[0-9a-f]{64}$/;          // le mot de passe, déjà "haché" par le navigateur
const ID_RE = /^[A-Za-z0-9]{16,40}$/;     // ids des messages, photos, sessions
const CHAT_RE = /^([A-Za-z0-9]{20}_[A-Za-z0-9]{20}|g_[A-Za-z0-9]{20})$/;
const GROUP_MAX = 20;
const MAX_UPLOAD = 15 * 1024 * 1024;     // 15 Mo par fichier
const CHUNK = 1024 * 1024;               // les fichiers sont rangés en morceaux de 1 Mo
const PAGE = 50;                          // messages chargés à la fois
const MIN = 60 * 1000;
const HOUR = 60 * MIN;
const DAY = 24 * HOUR;
const SESSION_DAYS = 60;
const COOKIE = 'papote_session';

const THEMES = ['auto', 'light', 'dark'];
const WALLS = ['none', 'dots', 'grid', 'gradient', 'stars'];
const SIZES = ['s', 'm', 'l'];
const IMAGE_TYPES = ['image/jpeg', 'image/png', 'image/webp', 'image/gif'];
// Types que le navigateur peut afficher directement ; tout le reste est téléchargé
const INLINE_TYPES = new Set([
  ...IMAGE_TYPES, 'video/mp4', 'video/webm', 'video/quicktime', 'video/ogg',
  'audio/mpeg', 'audio/mp4', 'audio/ogg', 'audio/wav', 'audio/webm', 'audio/aac', 'audio/x-m4a',
]);

// ---------- Petits outils ----------
const enc = new TextEncoder();

function b64url(bytes) {
  let s = '';
  for (const b of new Uint8Array(bytes)) s += String.fromCharCode(b);
  return btoa(s).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
}
function unb64url(str) {
  const s = atob(str.replace(/-/g, '+').replace(/_/g, '/'));
  const out = new Uint8Array(s.length);
  for (let i = 0; i < s.length; i++) out[i] = s.charCodeAt(i);
  return out;
}
function randomId(n = 20) {
  const A = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789';
  let s = '';
  for (const x of crypto.getRandomValues(new Uint8Array(n))) s += A[x % 62];
  return s;
}
async function hmacKey(secret) {
  return crypto.subtle.importKey('raw', enc.encode(secret), { name: 'HMAC', hash: 'SHA-256' }, false, ['sign', 'verify']);
}
async function pwHash(salt, key) {
  return b64url(await crypto.subtle.digest('SHA-256', enc.encode(`${salt}:${key}`)));
}
function sameString(a, b) {
  if (a.length !== b.length) return false;
  let diff = 0;
  for (let i = 0; i < a.length; i++) diff |= a.charCodeAt(i) ^ b.charCodeAt(i);
  return diff === 0;
}
function cut(text, n) {
  return text.length > n ? text.slice(0, n) + '…' : text;
}
function fileLabel(kind, type, name) {
  if (kind === 'image' || type.startsWith('image/')) return '📷 Photo';
  if (type.startsWith('video/')) return '🎬 Vidéo';
  if (type.startsWith('audio/')) return '🎵 Audio';
  return cut('📎 ' + name, 80);
}

// Une action refusée (on renvoie le code au navigateur, qui affiche un message)
class Refuse extends Error {
  constructor(code) { super(code); this.code = code; }
}
function must(ok, code = 'refused') { if (!ok) throw new Refuse(code); }

// =====================================================================
// Papote : le cerveau
// =====================================================================
export class Papote extends DurableObject {
  constructor(ctx, env) {
    super(ctx, env);
    this.sql = ctx.storage.sql;
    this.key = null; // clé pour signer les sessions (gardée en mémoire)
    ctx.blockConcurrencyWhile(async () => this.migrate());
    // "ping" -> "pong" sans réveiller l'objet (gratuit) : garde la connexion en vie
    ctx.setWebSocketAutoResponse(new WebSocketRequestResponsePair('ping', 'pong'));
  }

  migrate() {
    const s = this.sql;
    s.exec(`CREATE TABLE IF NOT EXISTS meta (key TEXT PRIMARY KEY, value TEXT NOT NULL)`);
    s.exec(`CREATE TABLE IF NOT EXISTS users (
      uid TEXT PRIMARY KEY,
      email TEXT NOT NULL UNIQUE,
      username TEXT NOT NULL,
      username_lower TEXT NOT NULL UNIQUE,
      pw_salt TEXT NOT NULL,
      pw_hash TEXT NOT NULL,
      prefs TEXT,
      created_at INTEGER NOT NULL,
      last_seen INTEGER NOT NULL DEFAULT 0
    )`);
    s.exec(`CREATE TABLE IF NOT EXISTS sessions (
      sid TEXT PRIMARY KEY, uid TEXT NOT NULL, created_at INTEGER NOT NULL, exp INTEGER NOT NULL
    )`);
    s.exec(`CREATE INDEX IF NOT EXISTS sessions_uid ON sessions(uid)`);
    s.exec(`CREATE TABLE IF NOT EXISTS chats (
      id TEXT PRIMARY KEY,
      is_group INTEGER NOT NULL DEFAULT 0,
      title TEXT,
      created_by TEXT,
      requested_by TEXT,
      accepted INTEGER NOT NULL DEFAULT 0,
      created_at INTEGER NOT NULL,
      last_at INTEGER NOT NULL,
      last_text TEXT NOT NULL DEFAULT '',
      last_from TEXT NOT NULL DEFAULT ''
    )`);
    s.exec(`CREATE TABLE IF NOT EXISTS members (
      chat_id TEXT NOT NULL, uid TEXT NOT NULL, read_at INTEGER NOT NULL DEFAULT 0,
      PRIMARY KEY (chat_id, uid)
    )`);
    s.exec(`CREATE INDEX IF NOT EXISTS members_uid ON members(uid)`);
    s.exec(`CREATE TABLE IF NOT EXISTS messages (
      seq INTEGER PRIMARY KEY AUTOINCREMENT,
      id TEXT NOT NULL UNIQUE,
      chat_id TEXT NOT NULL,
      from_uid TEXT NOT NULL,
      text TEXT NOT NULL,
      at INTEGER NOT NULL,
      blob_id TEXT,
      reply_id TEXT,
      reply_from TEXT,
      reply_text TEXT
    )`);
    s.exec(`CREATE INDEX IF NOT EXISTS messages_chat ON messages(chat_id, seq)`);
    s.exec(`CREATE TABLE IF NOT EXISTS reactions (
      msg_id TEXT NOT NULL, uid TEXT NOT NULL, emoji TEXT NOT NULL, PRIMARY KEY (msg_id, uid)
    )`);
    s.exec(`CREATE TABLE IF NOT EXISTS blobs (
      id TEXT PRIMARY KEY,
      chat_id TEXT NOT NULL,
      uploader TEXT NOT NULL,
      kind TEXT NOT NULL,
      type TEXT NOT NULL,
      name TEXT NOT NULL,
      size INTEGER NOT NULL,
      w INTEGER,
      h INTEGER,
      used INTEGER NOT NULL DEFAULT 0,
      at INTEGER NOT NULL
    )`);
    s.exec(`CREATE INDEX IF NOT EXISTS blobs_chat ON blobs(chat_id)`);
    s.exec(`CREATE TABLE IF NOT EXISTS limits (key TEXT PRIMARY KEY, count INTEGER NOT NULL, reset_at INTEGER NOT NULL)`);
  }

  // ---------- Requêtes SQL ----------
  all(q, ...args) { return this.sql.exec(q, ...args).toArray(); }
  one(q, ...args) { return this.all(q, ...args)[0] || null; }

  // Compte les essais (ex. 10 connexions ratées max en 15 min). false = trop d'essais.
  hit(key, max, windowMs) {
    const now = Date.now();
    const row = this.one('SELECT count, reset_at FROM limits WHERE key = ?', key);
    if (!row || row.reset_at < now) {
      this.sql.exec('INSERT OR REPLACE INTO limits (key, count, reset_at) VALUES (?, 1, ?)', key, now + windowMs);
      if (Math.random() < 0.02) this.sql.exec('DELETE FROM limits WHERE reset_at < ?', now);
      return true;
    }
    if (row.count >= max) return false;
    this.sql.exec('UPDATE limits SET count = count + 1 WHERE key = ?', key);
    return true;
  }

  // ---------- Sessions ----------
  secret() {
    let row = this.one(`SELECT value FROM meta WHERE key = 'secret'`);
    if (!row) {
      row = { value: b64url(crypto.getRandomValues(new Uint8Array(32))) };
      this.sql.exec(`INSERT INTO meta (key, value) VALUES ('secret', ?)`, row.value);
    }
    return row.value;
  }
  // Le Worker vérifie lui-même les sessions avec cette clé (sans déranger l'objet)
  getSecret() { return this.secret(); }

  async newSession(uid) {
    const now = Date.now();
    const sid = randomId(24);
    const exp = now + SESSION_DAYS * DAY;
    this.sql.exec('INSERT INTO sessions (sid, uid, created_at, exp) VALUES (?, ?, ?, ?)', sid, uid, now, exp);
    if (Math.random() < 0.05) this.sql.exec('DELETE FROM sessions WHERE exp < ?', now);
    this.key ||= await hmacKey(this.secret());
    const body = `${uid}.${sid}.${exp}`;
    const sig = b64url(await crypto.subtle.sign('HMAC', this.key, enc.encode(body)));
    return { token: `${body}.${sig}`, maxAge: SESSION_DAYS * 86400 };
  }

  async signup({ email, username, key, ip }) {
    email = String(email || '').trim().toLowerCase();
    username = String(username || '').trim();
    if (!EMAIL_RE.test(email) || email.length > 254) return { error: 'invalid-email' };
    if (!USERNAME_RE.test(username)) return { error: 'invalid-username' };
    if (!KEY_RE.test(String(key))) return { error: 'invalid' };
    // 30 par heure et par connexion internet (toute une classe peut partager le même wifi)
    if (!this.hit(`signup:${ip}`, 30, HOUR)) return { error: 'too-many' };
    const salt = randomId(16);
    const hash = await pwHash(salt, key);
    // À partir d'ici, plus d'attente : personne ne peut prendre le pseudo entre-temps
    if (this.one('SELECT 1 AS x FROM users WHERE email = ?', email)) return { error: 'email-taken' };
    if (this.one('SELECT 1 AS x FROM users WHERE username_lower = ?', username.toLowerCase())) return { error: 'username-taken' };
    const uid = randomId(20);
    this.sql.exec(
      'INSERT INTO users (uid, email, username, username_lower, pw_salt, pw_hash, created_at) VALUES (?, ?, ?, ?, ?, ?, ?)',
      uid, email, username, username.toLowerCase(), salt, hash, Date.now(),
    );
    this.sendAll({ t: 'person', person: { uid, username } });
    return { uid, username, ...(await this.newSession(uid)) };
  }

  async login({ email, key, ip }) {
    email = String(email || '').trim().toLowerCase();
    if (!KEY_RE.test(String(key))) return { error: 'bad-credentials' };
    if (!this.hit(`login-ip:${ip}`, 100, 15 * MIN) || !this.hit(`login:${email}`, 10, 15 * MIN)) return { error: 'too-many' };
    const u = this.one('SELECT uid, username, pw_salt, pw_hash FROM users WHERE email = ?', email);
    const hash = await pwHash(u ? u.pw_salt : 'personne', key);
    if (!u || !sameString(hash, u.pw_hash)) return { error: 'bad-credentials' };
    this.sql.exec('DELETE FROM limits WHERE key = ?', `login:${email}`);
    return { uid: u.uid, username: u.username, ...(await this.newSession(u.uid)) };
  }

  logout(sid) {
    this.sql.exec('DELETE FROM sessions WHERE sid = ?', sid);
    for (const ws of this.ctx.getWebSockets()) {
      if (ws.deserializeAttachment()?.sid === sid) {
        try { ws.close(4001, 'logged-out'); } catch {}
      }
    }
    return { ok: true };
  }

  // Avant d'envoyer une photo ou un fichier : on vérifie et on lui donne un id
  registerBlob(uid, chatId, meta) {
    const chat = this.chatRow(chatId);
    if (!chat || !chat.accepted || !this.isMember(chatId, uid)) return { error: 'refused' };
    if (!this.hit(`upload:${uid}`, 300, DAY)) return { error: 'too-many' };
    const kind = meta.kind === 'image' ? 'image' : 'file';
    let type = String(meta.type || '').toLowerCase();
    if (!/^[a-z0-9.+-]+\/[a-z0-9.+-]+$/.test(type) || type.length > 100) type = 'application/octet-stream';
    const name = String(meta.name || 'fichier').slice(0, 200) || 'fichier';
    const size = Number(meta.size);
    if (!Number.isInteger(size) || size <= 0 || size > MAX_UPLOAD) return { error: 'too-big' };
    let w = null;
    let h = null;
    if (kind === 'image') {
      w = Number(meta.w); h = Number(meta.h);
      if (!IMAGE_TYPES.includes(type) || !Number.isInteger(w) || !Number.isInteger(h)
        || w < 1 || h < 1 || w > 5000 || h > 5000) return { error: 'invalid' };
    }
    const id = randomId(24);
    this.sql.exec(
      'INSERT INTO blobs (id, chat_id, uploader, kind, type, name, size, w, h, at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)',
      id, chatId, uid, kind, type, name, size, w, h, Date.now(),
    );
    return { id };
  }

  // ---------- Connexion en direct (WebSocket) ----------
  async fetch(request) {
    if (request.headers.get('Upgrade') !== 'websocket') return new Response('WebSocket attendue', { status: 426 });
    const uid = request.headers.get('X-Papote-Uid') || '';
    const sid = request.headers.get('X-Papote-Sid') || '';
    const pair = new WebSocketPair();
    const [client, server] = Object.values(pair);
    const ok = this.one('SELECT 1 AS x FROM sessions WHERE sid = ? AND uid = ? AND exp > ?', sid, uid, Date.now())
      && this.one('SELECT 1 AS x FROM users WHERE uid = ?', uid);
    this.ctx.acceptWebSocket(server, ok ? [uid] : []);
    if (!ok) {
      server.close(4001, 'logged-out'); // session finie (déconnecté ailleurs)
      return new Response(null, { status: 101, webSocket: client });
    }
    const wasOnline = this.isOnline(uid, server);
    server.serializeAttachment({ uid, sid, away: false });
    server.send(JSON.stringify({ t: 'ready', ...this.stateFor(uid) }));
    if (!wasOnline) this.sendStatus(uid);
    return new Response(null, { status: 101, webSocket: client });
  }

  async webSocketMessage(ws, raw) {
    if (typeof raw !== 'string' || raw.length > 20000) return;
    let msg;
    try { msg = JSON.parse(raw); } catch { return; }
    const att = ws.deserializeAttachment();
    if (!att?.uid || !msg || typeof msg !== 'object') return;
    const reply = (data) => { try { ws.send(JSON.stringify({ re: msg.id, ...data })); } catch {} };
    const op = Object.hasOwn(OPS, msg.op) ? OPS[msg.op] : null;
    if (!op) return reply({ error: 'unknown' });
    try {
      // Tout se fait d'un coup, sans attente : deux actions ne peuvent pas se mélanger
      reply({ ok: true, data: op.call(this, att.uid, msg, ws) ?? null });
    } catch (err) {
      if (err instanceof Refuse) reply({ error: err.code });
      else { console.error(msg.op, err); reply({ error: 'server' }); }
    }
  }

  async webSocketClose(ws) { this.socketGone(ws); }
  async webSocketError(ws) { this.socketGone(ws); }

  socketGone(ws) {
    const att = ws.deserializeAttachment();
    try { ws.close(1000, 'bye'); } catch {}
    if (!att?.uid || att.away) return;
    if (!this.isOnline(att.uid, ws)) {
      this.sql.exec('UPDATE users SET last_seen = ? WHERE uid = ?', Date.now(), att.uid);
      this.sendStatus(att.uid);
    }
  }

  // ---------- Envoyer aux gens connectés ----------
  sendTo(uids, obj) {
    const str = JSON.stringify(obj);
    for (const uid of new Set(uids)) {
      for (const ws of this.ctx.getWebSockets(uid)) {
        try { ws.send(str); } catch {}
      }
    }
  }
  sendAll(obj) {
    const str = JSON.stringify(obj);
    for (const ws of this.ctx.getWebSockets()) {
      try { ws.send(str); } catch {}
    }
  }

  // ---------- Qui est en ligne ----------
  // En ligne = au moins un onglet ouvert et affiché (pas caché depuis 2 minutes)
  isOnline(uid, except = null) {
    return this.ctx.getWebSockets(uid).some((ws) => ws !== except && ws.readyState === 1 && !ws.deserializeAttachment()?.away);
  }
  statusOf(uid) {
    const u = this.one('SELECT last_seen FROM users WHERE uid = ?', uid);
    return { online: this.isOnline(uid), lastSeen: u?.last_seen || 0 };
  }
  // Les gens avec qui on a une conversation (ils voient si on est en ligne)
  contacts(uid) {
    return this.all(
      `SELECT DISTINCT m2.uid AS uid FROM members m1
       JOIN chats c ON c.id = m1.chat_id AND c.accepted = 1
       JOIN members m2 ON m2.chat_id = m1.chat_id
       WHERE m1.uid = ? AND m2.uid != ?`, uid, uid,
    ).map((r) => r.uid);
  }
  sendStatus(uid) {
    this.sendTo(this.contacts(uid), { t: 'status', uid, ...this.statusOf(uid) });
  }

  // ---------- Conversations ----------
  chatRow(id) { return typeof id === 'string' ? this.one('SELECT * FROM chats WHERE id = ?', id) : null; }
  isMember(chatId, uid) { return !!this.one('SELECT 1 AS x FROM members WHERE chat_id = ? AND uid = ?', chatId, uid); }
  memberUids(chatId) { return this.all('SELECT uid FROM members WHERE chat_id = ?', chatId).map((r) => r.uid); }
  areFriends(a, b) {
    const id = [a, b].sort().join('_');
    return !!this.one('SELECT 1 AS x FROM chats WHERE id = ? AND accepted = 1', id);
  }

  // Une conversation telle que le navigateur la voit
  chatPayload(row, members) {
    const c = {
      id: row.id,
      members: members.map((m) => m.uid),
      names: Object.fromEntries(members.map((m) => [m.uid, m.username])),
      reads: Object.fromEntries(members.filter((m) => m.read_at).map((m) => [m.uid, m.read_at])),
      accepted: !!row.accepted,
      createdAt: row.created_at,
      lastAt: row.last_at,
      lastText: row.last_text,
      lastFrom: row.last_from,
    };
    if (row.is_group) Object.assign(c, { group: true, title: row.title, createdBy: row.created_by });
    else c.requestedBy = row.requested_by;
    return c;
  }
  chatMembers(chatId) {
    return this.all(
      `SELECT m.uid, m.read_at, u.username FROM members m JOIN users u ON u.uid = m.uid
       WHERE m.chat_id = ? ORDER BY m.rowid`, chatId,
    );
  }
  chatById(id) {
    const row = this.chatRow(id);
    return row ? this.chatPayload(row, this.chatMembers(id)) : null;
  }
  // Prévient tous les membres qu'une conversation a changé
  pushChat(chatId, alsoTo = []) {
    const chat = this.chatById(chatId);
    if (chat) this.sendTo([...chat.members, ...alsoTo], { t: 'chat', chat });
    return chat;
  }

  chatsFor(uid) {
    const rows = this.all(
      `SELECT c.* FROM chats c JOIN members m ON m.chat_id = c.id WHERE m.uid = ?`, uid,
    );
    const mem = this.all(
      `SELECT m.chat_id, m.uid, m.read_at, u.username FROM members m JOIN users u ON u.uid = m.uid
       WHERE m.chat_id IN (SELECT chat_id FROM members WHERE uid = ?) ORDER BY m.rowid`, uid,
    );
    const byChat = new Map();
    for (const m of mem) {
      if (!byChat.has(m.chat_id)) byChat.set(m.chat_id, []);
      byChat.get(m.chat_id).push(m);
    }
    return rows.map((r) => this.chatPayload(r, byChat.get(r.id) || []));
  }

  stateFor(uid) {
    const u = this.one('SELECT uid, username, prefs FROM users WHERE uid = ?', uid);
    let prefs = null;
    try { prefs = u.prefs ? JSON.parse(u.prefs) : null; } catch {}
    const status = {};
    for (const other of this.contacts(uid)) status[other] = this.statusOf(other);
    return {
      now: Date.now(),
      me: { uid: u.uid, username: u.username, prefs },
      chats: this.chatsFor(uid),
      people: this.all('SELECT uid, username FROM users WHERE uid != ? ORDER BY username_lower LIMIT 2000', uid),
      status,
    };
  }

  deleteChat(chatId) {
    const uids = this.memberUids(chatId);
    this.sql.exec('DELETE FROM reactions WHERE msg_id IN (SELECT id FROM messages WHERE chat_id = ?)', chatId);
    this.sql.exec('DELETE FROM messages WHERE chat_id = ?', chatId);
    this.sql.exec('DELETE FROM members WHERE chat_id = ?', chatId);
    this.sql.exec('DELETE FROM chats WHERE id = ?', chatId);
    const hadBlobs = this.one('SELECT 1 AS x FROM blobs WHERE chat_id = ?', chatId);
    this.sql.exec('DELETE FROM blobs WHERE chat_id = ?', chatId);
    this.sendTo(uids, { t: 'chatGone', id: chatId });
    // Les photos et fichiers de la conversation sont effacés aussi
    if (hadBlobs) {
      const p = this.env.BLOBS.getByName(chatId).deleteAll().catch((err) => console.error('blobs', err));
      this.ctx.waitUntil?.(p);
    }
  }

  // ---------- Messages ----------
  msgPayloads(rows) {
    if (!rows.length) return [];
    const ids = rows.map((r) => r.id);
    const reacts = this.all(
      `SELECT msg_id, uid, emoji FROM reactions WHERE msg_id IN (${ids.map(() => '?').join(',')})`, ...ids,
    );
    const byMsg = new Map();
    for (const r of reacts) {
      if (!byMsg.has(r.msg_id)) byMsg.set(r.msg_id, {});
      byMsg.get(r.msg_id)[r.uid] = r.emoji;
    }
    return rows.map((r) => {
      const m = { id: r.id, from: r.from_uid, text: r.text, at: r.at };
      if (r.blob_id) {
        const url = `/api/blob/${r.chat_id}/${r.blob_id}`;
        if (r.kind === 'image') m.image = { url, w: r.w, h: r.h, name: r.name };
        else m.file = { url, name: r.name, type: r.type, size: r.size };
      }
      if (r.reply_id) m.replyTo = { id: r.reply_id, from: r.reply_from, text: r.reply_text || '' };
      const re = byMsg.get(r.id);
      if (re) m.reactions = re;
      return m;
    });
  }
  msgSelect(where) {
    return `SELECT m.*, b.kind, b.type, b.name, b.size, b.w, b.h FROM messages m
            LEFT JOIN blobs b ON b.id = m.blob_id WHERE ${where}`;
  }
  msgById(id) {
    const rows = this.all(this.msgSelect('m.id = ?'), id);
    return this.msgPayloads(rows)[0] || null;
  }
}

// Tout ce que le navigateur peut demander par la WebSocket.
// Chaque action vérifie qu'on a le droit (comme les anciennes règles Firestore).
const OPS = {
  // Onglet caché depuis 2 minutes / de nouveau affiché
  away(uid, _msg, ws) {
    const att = ws.deserializeAttachment();
    if (att.away) return;
    const was = this.isOnline(uid);
    ws.serializeAttachment({ ...att, away: true });
    if (was && !this.isOnline(uid)) {
      this.sql.exec('UPDATE users SET last_seen = ? WHERE uid = ?', Date.now(), uid);
      this.sendStatus(uid);
    }
  },
  back(uid, _msg, ws) {
    const att = ws.deserializeAttachment();
    if (!att.away) return;
    const was = this.isOnline(uid);
    ws.serializeAttachment({ ...att, away: false });
    if (!was) this.sendStatus(uid);
  },

  // Mode nuit, couleur, fond, taille du texte
  prefs(uid, { prefs: p }) {
    must(p && typeof p === 'object'
      && THEMES.includes(p.theme) && WALLS.includes(p.wallpaper) && SIZES.includes(p.textSize)
      && typeof p.accent === 'string' && /^#[0-9a-f]{6}$/.test(p.accent), 'invalid');
    const clean = { theme: p.theme, accent: p.accent, wallpaper: p.wallpaper, textSize: p.textSize };
    this.sql.exec('UPDATE users SET prefs = ? WHERE uid = ?', JSON.stringify(clean), uid);
  },

  // Demande d'ami (avec l'uid ou le pseudo)
  request(uid, { to, name }) {
    let other = null;
    if (typeof name === 'string') other = this.one('SELECT uid FROM users WHERE username_lower = ?', name.trim().toLowerCase());
    else if (typeof to === 'string') other = this.one('SELECT uid FROM users WHERE uid = ?', to);
    must(other, 'not-found');
    must(other.uid !== uid, 'self');
    const id = [uid, other.uid].sort().join('_');
    const existing = this.chatRow(id);
    if (existing) {
      must(!existing.accepted, 'already-friends');
      must(existing.requested_by !== uid, 'already-sent');
      // L'autre m'avait déjà demandé : on devient amis
      return OPS.accept.call(this, uid, { chatId: id });
    }
    must(this.hit(`request:${uid}`, 100, DAY), 'too-many');
    const now = Date.now();
    this.sql.exec(
      'INSERT INTO chats (id, is_group, requested_by, accepted, created_at, last_at) VALUES (?, 0, ?, 0, ?, ?)',
      id, uid, now, now,
    );
    this.sql.exec('INSERT INTO members (chat_id, uid) VALUES (?, ?), (?, ?)', id, uid, id, other.uid);
    this.pushChat(id);
    return { chatId: id, accepted: false };
  },

  accept(uid, { chatId }) {
    const c = this.chatRow(chatId);
    must(c && !c.is_group && !c.accepted && c.requested_by !== uid && this.isMember(chatId, uid));
    this.sql.exec('UPDATE chats SET accepted = 1 WHERE id = ?', chatId);
    const chat = this.pushChat(chatId);
    // Maintenant amis : chacun voit si l'autre est en ligne
    const other = chat.members.find((u) => u !== uid);
    this.sendTo([uid], { t: 'status', uid: other, ...this.statusOf(other) });
    this.sendTo([other], { t: 'status', uid, ...this.statusOf(uid) });
    return { chatId, accepted: true };
  },

  // Refuser / annuler une demande, retirer un ami, supprimer un groupe
  remove(uid, { chatId }) {
    const c = this.chatRow(chatId);
    must(c && this.isMember(chatId, uid));
    if (c.is_group) must(c.created_by === uid || this.memberUids(chatId).length === 1);
    this.deleteChat(chatId);
  },

  createGroup(uid, { title, members }) {
    title = typeof title === 'string' ? title.trim().replace(/\s+/g, ' ') : '';
    must(title.length >= 1 && title.length <= 40, 'invalid');
    must(Array.isArray(members) && members.every((m) => typeof m === 'string'), 'invalid');
    const list = [...new Set(members)].filter((m) => m !== uid);
    must(list.length >= 2, 'too-few');
    must(list.length + 1 <= GROUP_MAX, 'too-many-members');
    must(list.every((m) => this.areFriends(uid, m)), 'not-friends');
    const id = 'g_' + randomId(20);
    const now = Date.now();
    this.sql.exec(
      'INSERT INTO chats (id, is_group, title, created_by, accepted, created_at, last_at) VALUES (?, 1, ?, ?, 1, ?, ?)',
      id, title, uid, now, now,
    );
    for (const m of [uid, ...list]) this.sql.exec('INSERT INTO members (chat_id, uid) VALUES (?, ?)', id, m);
    this.pushChat(id);
    return { chatId: id };
  },

  rename(uid, { chatId, title }) {
    const c = this.chatRow(chatId);
    must(c && c.is_group && this.isMember(chatId, uid));
    title = typeof title === 'string' ? title.trim().replace(/\s+/g, ' ') : '';
    must(title.length >= 1 && title.length <= 40, 'invalid');
    this.sql.exec('UPDATE chats SET title = ? WHERE id = ?', title, chatId);
    this.pushChat(chatId);
  },

  // Ajouter des amis à un groupe (seulement SES amis)
  addMembers(uid, { chatId, uids }) {
    const c = this.chatRow(chatId);
    must(c && c.is_group && this.isMember(chatId, uid));
    must(Array.isArray(uids) && uids.every((m) => typeof m === 'string'), 'invalid');
    const current = new Set(this.memberUids(chatId));
    const add = [...new Set(uids)].filter((m) => !current.has(m));
    must(add.length > 0, 'invalid');
    must(current.size + add.length <= GROUP_MAX, 'too-many-members');
    must(add.every((m) => this.areFriends(uid, m)), 'not-friends');
    for (const m of add) this.sql.exec('INSERT INTO members (chat_id, uid) VALUES (?, ?)', chatId, m);
    this.pushChat(chatId);
  },

  // Quitter un groupe (le dernier qui part le supprime)
  leave(uid, { chatId }) {
    const c = this.chatRow(chatId);
    must(c && c.is_group && this.isMember(chatId, uid));
    if (this.memberUids(chatId).length <= 1) { this.deleteChat(chatId); return; }
    this.sql.exec('DELETE FROM members WHERE chat_id = ? AND uid = ?', chatId, uid);
    this.sendTo([uid], { t: 'chatGone', id: chatId });
    this.pushChat(chatId);
  },

  // Les messages d'une conversation : les 50 derniers, ou les 50 d'avant "before"
  messages(uid, { chatId, before }) {
    must(this.chatRow(chatId) && this.isMember(chatId, uid));
    let rows;
    if (typeof before === 'string') {
      const b = this.one('SELECT seq FROM messages WHERE id = ? AND chat_id = ?', before, chatId);
      must(b, 'not-found');
      rows = this.all(this.msgSelect('m.chat_id = ? AND m.seq < ? ORDER BY m.seq DESC LIMIT ?'), chatId, b.seq, PAGE + 1);
    } else {
      rows = this.all(this.msgSelect('m.chat_id = ? ORDER BY m.seq DESC LIMIT ?'), chatId, PAGE + 1);
    }
    const more = rows.length > PAGE;
    return { msgs: this.msgPayloads(rows.slice(0, PAGE).reverse()), more };
  },

  // Envoyer un message (texte, photo ou fichier ; peut répondre à un autre message)
  send(uid, { chatId, mid, text, replyTo, blob }) {
    const c = this.chatRow(chatId);
    must(c && c.accepted && this.isMember(chatId, uid));
    must(typeof mid === 'string' && ID_RE.test(mid), 'invalid');
    // Déjà reçu (renvoyé après une coupure de réseau) : on ne le met pas deux fois
    const dup = this.one('SELECT from_uid, chat_id FROM messages WHERE id = ?', mid);
    if (dup) { must(dup.from_uid === uid && dup.chat_id === chatId, 'invalid'); return this.msgById(mid); }

    text = typeof text === 'string' ? text : '';
    must(text.length <= 1000, 'too-long');
    let b = null;
    if (blob != null) {
      b = this.one('SELECT * FROM blobs WHERE id = ? AND chat_id = ? AND uploader = ? AND used = 0', String(blob), chatId, uid);
      must(b, 'invalid');
    }
    must(b || text.trim().length > 0, 'empty');
    must(this.hit(`send:${uid}`, 3000, DAY), 'too-many');

    let reply = null;
    if (replyTo != null) {
      const r = this.one(this.msgSelect('m.id = ? AND m.chat_id = ?'), String(replyTo), chatId);
      must(r, 'not-found');
      const label = r.blob_id ? fileLabel(r.kind, r.type, r.name) : '';
      const raw = label ? label + (r.text ? ' · ' + r.text : '') : r.text;
      reply = { id: r.id, from: r.from_uid, text: cut(raw.replace(/\s+/g, ' ').trim(), 120) };
    }

    const now = Date.now();
    this.sql.exec(
      `INSERT INTO messages (id, chat_id, from_uid, text, at, blob_id, reply_id, reply_from, reply_text)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      mid, chatId, uid, text, now, b?.id ?? null, reply?.id ?? null, reply?.from ?? null, reply?.text ?? null,
    );
    if (b) this.sql.exec('UPDATE blobs SET used = 1 WHERE id = ?', b.id);
    const last = b ? fileLabel(b.kind, b.type, b.name) : cut(text, 80);
    this.sql.exec('UPDATE chats SET last_at = ?, last_text = ?, last_from = ? WHERE id = ?', now, last, uid, chatId);

    const msg = this.msgById(mid);
    const members = this.memberUids(chatId);
    this.sendTo(members, { t: 'msg', chatId, msg });
    this.pushChat(chatId);
    return msg;
  },

  // Réagir avec un emoji (null = retirer sa réaction)
  react(uid, { chatId, msgId, emoji }) {
    const c = this.chatRow(chatId);
    must(c && c.accepted && this.isMember(chatId, uid));
    must(this.one('SELECT 1 AS x FROM messages WHERE id = ? AND chat_id = ?', String(msgId), chatId), 'not-found');
    if (emoji == null) {
      this.sql.exec('DELETE FROM reactions WHERE msg_id = ? AND uid = ?', msgId, uid);
    } else {
      must(typeof emoji === 'string' && emoji.length > 0 && emoji.length <= 16, 'invalid');
      this.sql.exec('INSERT OR REPLACE INTO reactions (msg_id, uid, emoji) VALUES (?, ?, ?)', msgId, uid, emoji);
    }
    this.sendTo(this.memberUids(chatId), { t: 'msgUpd', chatId, msg: this.msgById(msgId) });
  },

  // "J'ai vu les messages" (pour les ✓✓ de tes amis)
  seen(uid, { chatId }) {
    const c = this.chatRow(chatId);
    must(c && c.accepted && this.isMember(chatId, uid));
    this.sql.exec('UPDATE members SET read_at = ? WHERE chat_id = ? AND uid = ?', Date.now(), chatId, uid);
    this.pushChat(chatId);
  },
};

// =====================================================================
// BlobStore : les photos et fichiers d'UNE conversation
// =====================================================================
export class BlobStore extends DurableObject {
  constructor(ctx, env) {
    super(ctx, env);
    this.sql = ctx.storage.sql;
    ctx.blockConcurrencyWhile(async () => this.migrate());
  }

  migrate() {
    this.sql.exec(`CREATE TABLE IF NOT EXISTS blobs (
      id TEXT PRIMARY KEY, type TEXT NOT NULL, name TEXT NOT NULL, size INTEGER NOT NULL, at INTEGER NOT NULL
    )`);
    this.sql.exec(`CREATE TABLE IF NOT EXISTS chunks (
      id TEXT NOT NULL, n INTEGER NOT NULL, data BLOB NOT NULL, PRIMARY KEY (id, n)
    )`);
  }

  put(id, type, name, data) {
    const bytes = new Uint8Array(data);
    for (let n = 0; n * CHUNK < bytes.length; n++) {
      this.sql.exec('INSERT OR REPLACE INTO chunks (id, n, data) VALUES (?, ?, ?)', id, n, bytes.slice(n * CHUNK, (n + 1) * CHUNK));
    }
    this.sql.exec('INSERT OR REPLACE INTO blobs (id, type, name, size, at) VALUES (?, ?, ?, ?, ?)', id, type, name, bytes.length, Date.now());
  }

  // Renvoie le fichier (ou seulement un morceau, pour les vidéos qu'on avance)
  get(id, start = null, end = null) {
    const meta = this.sql.exec('SELECT type, name, size FROM blobs WHERE id = ?', id).toArray()[0];
    if (!meta) return null;
    const size = meta.size;
    if (start == null) { start = 0; end = size - 1; }
    end = Math.min(end ?? size - 1, size - 1);
    if (start > end || start >= size) return { ...meta, bad: true };
    const out = new Uint8Array(end - start + 1);
    const first = Math.floor(start / CHUNK);
    const last = Math.floor(end / CHUNK);
    for (const row of this.sql.exec('SELECT n, data FROM chunks WHERE id = ? AND n BETWEEN ? AND ? ORDER BY n', id, first, last)) {
      const chunk = new Uint8Array(row.data);
      const chunkStart = row.n * CHUNK;
      const from = Math.max(start, chunkStart);
      const to = Math.min(end + 1, chunkStart + chunk.length);
      if (to > from) out.set(chunk.subarray(from - chunkStart, to - chunkStart), from - start);
    }
    return { ...meta, start, end, data: out.buffer };
  }

  // Conversation supprimée : on vide le coffre (il peut resservir si les deux redeviennent amis)
  async deleteAll() {
    await this.ctx.storage.deleteAll();
    this.migrate();
  }
}

// =====================================================================
// Le Worker : reçoit les adresses /api/...
// =====================================================================
let keyPromise = null;
function sessionKey(env) {
  if (!keyPromise) {
    keyPromise = env.PAPOTE.getByName('main').getSecret().then(hmacKey);
    keyPromise.catch(() => { keyPromise = null; });
  }
  return keyPromise;
}

// Lit le cookie de session et vérifie sa signature -> { uid, sid } ou null
async function readSession(request, env) {
  const cookie = request.headers.get('Cookie') || '';
  const m = cookie.match(new RegExp(`(?:^|;\\s*)${COOKIE}=([^;]+)`));
  if (!m) return null;
  const parts = m[1].split('.');
  if (parts.length !== 4) return null;
  const [uid, sid, exp, sig] = parts;
  if (!/^[A-Za-z0-9]{20}$/.test(uid) || !ID_RE.test(sid) || !(Number(exp) > Date.now())) return null;
  try {
    const ok = await crypto.subtle.verify('HMAC', await sessionKey(env), unb64url(sig), enc.encode(`${uid}.${sid}.${exp}`));
    return ok ? { uid, sid } : null;
  } catch {
    return null;
  }
}

function json(data, status = 200, headers = {}) {
  return new Response(JSON.stringify(data), {
    status,
    headers: { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store', ...headers },
  });
}
function cookieHeader(url, token, maxAge) {
  return `${COOKIE}=${token}; Path=/; HttpOnly; SameSite=Lax; Max-Age=${maxAge}${url.protocol === 'https:' ? '; Secure' : ''}`;
}
async function readJson(request) {
  try { return await request.json(); } catch { return {}; }
}

async function route(request, env, url) {
  const path = url.pathname;
  const method = request.method;
  const main = env.PAPOTE.getByName('main');
  const ip = request.headers.get('CF-Connecting-IP') || 'local';

  // Un autre site n'a pas le droit d'agir à ta place
  const origin = request.headers.get('Origin');
  if (method !== 'GET' || path === '/api/ws') {
    if (origin && origin !== url.origin) return json({ error: 'refused' }, 403);
  }

  if (path === '/api/me' && method === 'GET') {
    const s = await readSession(request, env);
    return json({ uid: s ? s.uid : null }); // null = pas connecté
  }

  if ((path === '/api/signup' || path === '/api/login') && method === 'POST') {
    const body = await readJson(request);
    const r = path === '/api/signup'
      ? await main.signup({ email: body.email, username: body.username, key: body.key, ip })
      : await main.login({ email: body.email, key: body.key, ip });
    if (r.error) return json({ error: r.error }, r.error === 'too-many' ? 429 : 400);
    return json({ uid: r.uid, username: r.username }, 200, { 'Set-Cookie': cookieHeader(url, r.token, r.maxAge) });
  }

  if (path === '/api/logout' && method === 'POST') {
    const s = await readSession(request, env);
    if (s) await main.logout(s.sid);
    return json({ ok: true }, 200, { 'Set-Cookie': cookieHeader(url, '', 0) });
  }

  // La connexion en direct
  if (path === '/api/ws' && method === 'GET') {
    if (request.headers.get('Upgrade') !== 'websocket') return json({ error: 'websocket' }, 426);
    const s = await readSession(request, env);
    if (!s) return json({ error: 'logged-out' }, 401);
    const headers = new Headers(request.headers);
    headers.set('X-Papote-Uid', s.uid);
    headers.set('X-Papote-Sid', s.sid);
    return main.fetch(new Request(url.toString(), { headers }));
  }

  // Envoyer une photo ou un fichier : POST /api/upload?chat=...&kind=image|file&name=...&type=...&w=...&h=...
  if (path === '/api/upload' && method === 'POST') {
    const s = await readSession(request, env);
    if (!s) return json({ error: 'logged-out' }, 401);
    const q = url.searchParams;
    const chatId = q.get('chat') || '';
    if (!CHAT_RE.test(chatId)) return json({ error: 'invalid' }, 400);
    const declared = Number(request.headers.get('Content-Length') || 0);
    if (declared > MAX_UPLOAD) return json({ error: 'too-big' }, 413);
    const data = await request.arrayBuffer();
    if (!data.byteLength) return json({ error: 'invalid' }, 400);
    if (data.byteLength > MAX_UPLOAD) return json({ error: 'too-big' }, 413);
    const meta = {
      kind: q.get('kind'), name: q.get('name'), type: q.get('type'),
      size: data.byteLength, w: Number(q.get('w')), h: Number(q.get('h')),
    };
    const r = await main.registerBlob(s.uid, chatId, meta);
    if (r.error) return json({ error: r.error }, r.error === 'too-big' ? 413 : 400);
    const type = meta.kind === 'image' ? meta.type : (meta.type || 'application/octet-stream');
    await env.BLOBS.getByName(chatId).put(r.id, String(type).toLowerCase().slice(0, 100), String(meta.name || 'fichier').slice(0, 200), data);
    return json({ id: r.id });
  }

  // Voir une photo / télécharger un fichier : GET /api/blob/{conversation}/{id}
  const bm = path.match(/^\/api\/blob\/([A-Za-z0-9_]+)\/([A-Za-z0-9]+)$/);
  if (bm && (method === 'GET' || method === 'HEAD')) {
    const s = await readSession(request, env);
    if (!s) return new Response('Connecte-toi pour voir ce fichier.', { status: 401 });
    const [, chatId, id] = bm;
    if (!CHAT_RE.test(chatId) || !ID_RE.test(id)) return new Response('Introuvable', { status: 404 });
    if (request.headers.get('If-None-Match') === `"${id}"`) return new Response(null, { status: 304 });

    let start = null;
    let end = null;
    const range = (request.headers.get('Range') || '').match(/^bytes=(\d*)-(\d*)$/);
    if (range && (range[1] || range[2])) {
      if (range[1]) { start = Number(range[1]); end = range[2] ? Number(range[2]) : null; }
      else { start = -Number(range[2]); } // les N derniers octets
    }
    const store = env.BLOBS.getByName(chatId);
    let f;
    if (start != null && start < 0) {
      const head = await store.get(id, 0, 0);
      if (!head) return new Response('Introuvable', { status: 404 });
      f = await store.get(id, Math.max(0, head.size + start), head.size - 1);
    } else {
      f = await store.get(id, start, end);
    }
    if (!f) return new Response('Introuvable', { status: 404 });
    if (f.bad) return new Response(null, { status: 416, headers: { 'Content-Range': `bytes */${f.size}` } });

    const inline = INLINE_TYPES.has(f.type);
    const headers = {
      'Content-Type': inline ? f.type : 'application/octet-stream',
      'Content-Disposition': `${inline ? 'inline' : 'attachment'}; filename*=UTF-8''${encodeURIComponent(f.name)}`,
      'Content-Length': String(f.data.byteLength),
      'Accept-Ranges': 'bytes',
      'Cache-Control': 'private, max-age=31536000, immutable',
      ETag: `"${id}"`,
      'X-Content-Type-Options': 'nosniff',
      'Content-Security-Policy': "default-src 'none'; sandbox",
    };
    const partial = range && (range[1] || range[2]);
    if (partial) headers['Content-Range'] = `bytes ${f.start}-${f.end}/${f.size}`;
    return new Response(method === 'HEAD' ? null : f.data, { status: partial ? 206 : 200, headers });
  }

  return json({ error: 'not-found' }, 404);
}

export default {
  async fetch(request, env) {
    const url = new URL(request.url);
    if (!url.pathname.startsWith('/api/')) return new Response('Page introuvable', { status: 404 });
    try {
      return await route(request, env, url);
    } catch (err) {
      console.error(err);
      return json({ error: 'server' }, 500);
    }
  },
};
