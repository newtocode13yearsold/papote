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
const AVATAR_MAX = 300 * 1024;            // photo de profil : 300 Ko max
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
function concat(...parts) {
  const out = new Uint8Array(parts.reduce((n, p) => n + p.length, 0));
  let i = 0;
  for (const p of parts) { out.set(p, i); i += p.length; }
  return out;
}
async function sha256(text) {
  return b64url(await crypto.subtle.digest('SHA-256', enc.encode(text)));
}
function fileLabel(kind, type, name) {
  if (kind === 'voice') return '🎤 Message vocal';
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

// ---------- Notifications "Web Push" (même quand Papote est fermé) ----------
// Le message est chiffré pour le téléphone/ordi qui le reçoit (RFC 8291), puis envoyé au
// service de notifications du navigateur (Google, Mozilla, Apple, Microsoft).
const PUSH_HOSTS = /^https:\/\/(fcm\.googleapis\.com|android\.googleapis\.com|updates\.push\.services\.mozilla\.com|push\.services\.mozilla\.com|[a-z0-9.-]+\.push\.apple\.com|[a-z0-9.-]+\.notify\.windows\.com)\//;

async function hkdf(salt, ikm, info, len) {
  const k = await crypto.subtle.importKey('raw', ikm, 'HKDF', false, ['deriveBits']);
  return new Uint8Array(await crypto.subtle.deriveBits({ name: 'HKDF', hash: 'SHA-256', salt, info }, k, len * 8));
}

async function encryptPush(p256dh, authSecret, text) {
  const uaPub = unb64url(p256dh);
  const auth = unb64url(authSecret);
  const uaKey = await crypto.subtle.importKey('raw', uaPub, { name: 'ECDH', namedCurve: 'P-256' }, false, []);
  const local = await crypto.subtle.generateKey({ name: 'ECDH', namedCurve: 'P-256' }, true, ['deriveBits']);
  const asPub = new Uint8Array(await crypto.subtle.exportKey('raw', local.publicKey));
  const shared = new Uint8Array(await crypto.subtle.deriveBits({ name: 'ECDH', public: uaKey }, local.privateKey, 256));
  const ikm = await hkdf(auth, shared, concat(enc.encode('WebPush: info\0'), uaPub, asPub), 32);
  const salt = crypto.getRandomValues(new Uint8Array(16));
  const cek = await hkdf(salt, ikm, enc.encode('Content-Encoding: aes128gcm\0'), 16);
  const nonce = await hkdf(salt, ikm, enc.encode('Content-Encoding: nonce\0'), 12);
  const key = await crypto.subtle.importKey('raw', cek, 'AES-GCM', false, ['encrypt']);
  const data = new Uint8Array(await crypto.subtle.encrypt({ name: 'AES-GCM', iv: nonce }, key, concat(enc.encode(text), new Uint8Array([2]))));
  const head = new Uint8Array(21 + asPub.length);
  head.set(salt, 0);
  new DataView(head.buffer).setUint32(16, 4096);
  head[20] = asPub.length;
  head.set(asPub, 21);
  return concat(head, data);
}

// =====================================================================
// Papote : le cerveau
// =====================================================================
export class Papote extends DurableObject {
  constructor(ctx, env) {
    super(ctx, env);
    this.sql = ctx.storage.sql;
    this.key = null; // clé pour signer les sessions (gardée en mémoire)
    this.vapid = null; // clés pour les notifications push
    this.origin = null; // l'adresse du site (pour les liens dans les emails et les notifications)
    ctx.blockConcurrencyWhile(async () => { this.migrate(); await this.loadVapid(); });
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
    // Nouveautés : messages modifiés / supprimés, GIF, photo de profil, conversations épinglées
    this.addColumn('messages', 'edited_at', 'INTEGER');
    this.addColumn('messages', 'deleted', 'INTEGER NOT NULL DEFAULT 0');
    this.addColumn('messages', 'gif', 'TEXT');
    this.addColumn('users', 'avatar', 'TEXT');
    this.addColumn('users', 'pins', 'TEXT');
    // Les appareils qui reçoivent les notifications push
    s.exec(`CREATE TABLE IF NOT EXISTS push_subs (
      endpoint TEXT PRIMARY KEY, uid TEXT NOT NULL, sid TEXT NOT NULL,
      p256dh TEXT NOT NULL, auth TEXT NOT NULL, created_at INTEGER NOT NULL
    )`);
    s.exec(`CREATE INDEX IF NOT EXISTS push_uid ON push_subs(uid)`);
    // "Mot de passe oublié" : un lien valable 1 heure
    s.exec(`CREATE TABLE IF NOT EXISTS resets (token_hash TEXT PRIMARY KEY, uid TEXT NOT NULL, exp INTEGER NOT NULL)`);
  }

  addColumn(table, col, def) {
    const cols = this.all(`SELECT name FROM pragma_table_info('${table}')`).map((r) => r.name);
    if (!cols.includes(col)) this.sql.exec(`ALTER TABLE ${table} ADD COLUMN ${col} ${def}`);
  }

  // ---------- Clés des notifications push (créées une seule fois) ----------
  async loadVapid() {
    let row = this.one(`SELECT value FROM meta WHERE key = 'vapid'`);
    if (!row) {
      const kp = await crypto.subtle.generateKey({ name: 'ECDSA', namedCurve: 'P-256' }, true, ['sign', 'verify']);
      const value = JSON.stringify({
        priv: await crypto.subtle.exportKey('jwk', kp.privateKey),
        pub: b64url(await crypto.subtle.exportKey('raw', kp.publicKey)),
      });
      this.sql.exec(`INSERT OR IGNORE INTO meta (key, value) VALUES ('vapid', ?)`, value);
      row = this.one(`SELECT value FROM meta WHERE key = 'vapid'`);
    }
    const v = JSON.parse(row.value);
    this.vapid = {
      pub: v.pub,
      priv: await crypto.subtle.importKey('jwk', v.priv, { name: 'ECDSA', namedCurve: 'P-256' }, false, ['sign']),
    };
    this.origin = this.one(`SELECT value FROM meta WHERE key = 'origin'`)?.value || null;
  }

  rememberOrigin(origin) {
    if (!origin || origin === this.origin) return;
    this.origin = origin;
    this.sql.exec(`INSERT OR REPLACE INTO meta (key, value) VALUES ('origin', ?)`, origin);
  }

  async vapidHeader(endpoint) {
    const aud = new URL(endpoint).origin;
    const sub = this.env.MAIL_FROM ? `mailto:${this.env.MAIL_FROM}` : (this.origin || 'https://papote.workers.dev');
    const head = b64url(enc.encode(JSON.stringify({ typ: 'JWT', alg: 'ES256' })));
    const body = b64url(enc.encode(JSON.stringify({ aud, exp: Math.floor(Date.now() / 1000) + 12 * 3600, sub })));
    const sig = await crypto.subtle.sign({ name: 'ECDSA', hash: 'SHA-256' }, this.vapid.priv, enc.encode(`${head}.${body}`));
    return `vapid t=${head}.${body}.${b64url(sig)}, k=${this.vapid.pub}`;
  }

  // Prévient par notification push ceux qui n'ont pas Papote sous les yeux
  notify(uids, data) {
    const away = [...new Set(uids)].filter((u) => !this.hasVisibleTab(u));
    if (!away.length) return;
    const subs = this.all(`SELECT * FROM push_subs WHERE uid IN (${away.map(() => '?').join(',')})`, ...away);
    for (const s of subs) this.sendPush(s, data).catch((err) => console.error('push', err));
  }
  async sendPush(s, data) {
    const body = await encryptPush(s.p256dh, s.auth, JSON.stringify(data));
    const r = await fetch(s.endpoint, {
      method: 'POST',
      headers: {
        TTL: '86400',
        Urgency: 'high',
        'Content-Encoding': 'aes128gcm',
        'Content-Type': 'application/octet-stream',
        Authorization: await this.vapidHeader(s.endpoint),
      },
      body,
    });
    // L'appareil ne veut plus de notifications (désinstallé, autorisation retirée...)
    if (r.status === 404 || r.status === 410) this.sql.exec('DELETE FROM push_subs WHERE endpoint = ?', s.endpoint);
    else if (!r.ok) console.warn('push refusé', r.status, await r.text().catch(() => ''));
  }
  hasVisibleTab(uid) {
    return this.ctx.getWebSockets(uid).some((ws) => ws.readyState === 1 && !ws.deserializeAttachment()?.hidden);
  }

  // ---------- Mot de passe oublié ----------
  async forgot({ email, ip, origin }) {
    if (!this.env.EMAIL || !this.env.MAIL_FROM) return { error: 'no-email' };
    email = String(email || '').trim().toLowerCase();
    if (!EMAIL_RE.test(email)) return { error: 'invalid-email' };
    if (!this.hit(`forgot-ip:${ip}`, 10, HOUR) || !this.hit(`forgot:${email}`, 3, HOUR)) return { error: 'too-many' };
    const u = this.one('SELECT uid, username FROM users WHERE email = ?', email);
    if (!u) return { ok: true }; // on ne dit pas si le compte existe
    const token = randomId(32);
    const hash = await sha256(token);
    this.sql.exec('DELETE FROM resets WHERE uid = ? OR exp < ?', u.uid, Date.now());
    this.sql.exec('INSERT INTO resets (token_hash, uid, exp) VALUES (?, ?, ?)', hash, u.uid, Date.now() + HOUR);
    const link = `${origin}/#reset=${token}`;
    try {
      await this.env.EMAIL.send({
        to: email,
        from: { email: this.env.MAIL_FROM, name: 'Papote' },
        subject: 'Changer ton mot de passe Papote',
        text: `Salut ${u.username} !\n\nPour choisir un nouveau mot de passe, ouvre ce lien (valable 1 heure) :\n${link}\n\nSi tu n'as rien demandé, ignore cet email : ton mot de passe ne change pas.`,
        html: `<p>Salut <b>${u.username}</b> !</p><p>Pour choisir un nouveau mot de passe, clique ici (valable 1 heure) :</p>`
          + `<p><a href="${link}" style="display:inline-block;padding:12px 18px;background:#6d4aff;color:#fff;border-radius:10px;text-decoration:none;font-weight:bold">Changer mon mot de passe</a></p>`
          + `<p style="color:#666">Si tu n'as rien demandé, ignore cet email : ton mot de passe ne change pas.</p>`,
      });
    } catch (err) {
      console.error('email', err?.code, err?.message);
      return { error: 'email-failed' };
    }
    return { ok: true };
  }

  async resetPassword({ token, email, key }) {
    email = String(email || '').trim().toLowerCase();
    if (typeof token !== 'string' || !/^[A-Za-z0-9]{32}$/.test(token) || !KEY_RE.test(String(key))) return { error: 'bad-reset' };
    const hash = await sha256(token);
    const salt = randomId(16);
    const pw = await pwHash(salt, key);
    const r = this.one('SELECT uid, exp FROM resets WHERE token_hash = ?', hash);
    if (!r || r.exp < Date.now()) return { error: 'bad-reset' };
    const u = this.one('SELECT uid, username, email FROM users WHERE uid = ?', r.uid);
    if (!u || u.email !== email) return { error: 'bad-reset-email' };
    this.sql.exec('UPDATE users SET pw_salt = ?, pw_hash = ? WHERE uid = ?', salt, pw, u.uid);
    this.sql.exec('DELETE FROM resets WHERE uid = ?', u.uid);
    // Déconnecté partout (au cas où quelqu'un d'autre utilisait le compte)
    this.sql.exec('DELETE FROM sessions WHERE uid = ?', u.uid);
    this.sql.exec('DELETE FROM push_subs WHERE uid = ?', u.uid);
    for (const ws of this.ctx.getWebSockets(u.uid)) { try { ws.close(4001, 'logged-out'); } catch {} }
    return { uid: u.uid, username: u.username, ...(await this.newSession(u.uid)) };
  }

  // ---------- Photo de profil ----------
  setAvatar(uid) {
    const ver = randomId(8);
    this.sql.exec('UPDATE users SET avatar = ? WHERE uid = ?', ver, uid);
    this.sendPerson(uid);
    return { avatar: ver };
  }
  sendPerson(uid) {
    const u = this.one('SELECT uid, username, avatar FROM users WHERE uid = ?', uid);
    if (u) this.sendAll({ t: 'person', person: u });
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
    this.sendAll({ t: 'person', person: { uid, username, avatar: null } });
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

  // Compte de l'ancienne version (Firebase) : le navigateur a vérifié le mot de passe auprès de
  // Firebase et nous donne la preuve (idToken). On la fait confirmer par Google, puis on recrée
  // le compte ici avec le même pseudo. Le mot de passe, lui, n'arrive jamais jusqu'ici.
  async migrate({ idToken, email, key, ip, origin }) {
    const apiKey = this.env.FIREBASE_API_KEY;
    const project = this.env.FIREBASE_PROJECT;
    email = String(email || '').trim().toLowerCase();
    if (!apiKey || !project || !EMAIL_RE.test(email) || !KEY_RE.test(String(key))) return { error: 'bad-credentials' };
    if (typeof idToken !== 'string' || idToken.length < 20 || idToken.length > 5000) return { error: 'bad-credentials' };
    if (!this.hit(`migrate-ip:${ip}`, 30, HOUR)) return { error: 'too-many' };
    let fb = null;
    try {
      const r = await fetch(`https://identitytoolkit.googleapis.com/v1/accounts:lookup?key=${encodeURIComponent(apiKey)}`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Referer: `${origin}/` },
        body: JSON.stringify({ idToken }),
      });
      if (r.ok) fb = (await r.json()).users?.[0] || null;
    } catch (err) { console.error('firebase', err); }
    if (!fb || fb.disabled || String(fb.email || '').toLowerCase() !== email || !/^[A-Za-z0-9]{1,128}$/.test(fb.localId || '')) {
      return { error: 'bad-credentials' };
    }
    // Le pseudo de l'ancienne version
    let wanted = '';
    try {
      const d = await fetch(`https://firestore.googleapis.com/v1/projects/${project}/databases/(default)/documents/users/${fb.localId}`, {
        headers: { Authorization: `Bearer ${idToken}` },
      });
      if (d.ok) wanted = (await d.json()).fields?.username?.stringValue || '';
    } catch (err) { console.error('firestore', err); }
    const salt = randomId(16);
    const hash = await pwHash(salt, key);
    // À partir d'ici, plus d'attente
    // Déjà un compte ici avec cet email (et un autre mot de passe) : on ne touche à rien
    if (this.one('SELECT 1 AS x FROM users WHERE email = ?', email)) return { error: 'bad-credentials' };
    let base = USERNAME_RE.test(wanted) ? wanted : email.split('@')[0].replace(/[^A-Za-z0-9_.]/g, '').slice(0, 16);
    if (base.length < 3) base = (base + 'ami').slice(0, 3);
    let username = base;
    for (let i = 2; this.one('SELECT 1 AS x FROM users WHERE username_lower = ?', username.toLowerCase()); i++) {
      username = `${base.slice(0, 19 - String(i).length)}_${i}`;
    }
    const uid = randomId(20);
    this.sql.exec(
      'INSERT INTO users (uid, email, username, username_lower, pw_salt, pw_hash, created_at) VALUES (?, ?, ?, ?, ?, ?, ?)',
      uid, email, username, username.toLowerCase(), salt, hash, Date.now(),
    );
    this.sendAll({ t: 'person', person: { uid, username, avatar: null } });
    return { uid, username, ...(await this.newSession(uid)) };
  }

  logout(sid) {
    this.sql.exec('DELETE FROM sessions WHERE sid = ?', sid);
    this.sql.exec('DELETE FROM push_subs WHERE sid = ?', sid);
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
    const kind = ['image', 'voice'].includes(meta.kind) ? meta.kind : 'file';
    let type = String(meta.type || '').toLowerCase();
    if (!/^[a-z0-9.+-]+\/[a-z0-9.+-]+$/.test(type) || type.length > 100) type = 'application/octet-stream';
    const name = String(meta.name || 'fichier').slice(0, 200) || 'fichier';
    const size = Number(meta.size);
    if (!Number.isInteger(size) || size <= 0 || size > MAX_UPLOAD) return { error: 'too-big' };
    let w = null;
    let h = null;
    if (kind === 'voice') {
      // Message vocal : w = sa durée en secondes
      w = Math.round(Number(meta.w));
      if (!type.startsWith('audio/') || !Number.isInteger(w) || w < 0 || w > 600) return { error: 'invalid' };
    }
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
    this.rememberOrigin(new URL(request.url).origin);
    const wasOnline = this.isOnline(uid, server);
    server.serializeAttachment({ uid, sid, away: false, hidden: false });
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
    const u = this.one('SELECT uid, username, prefs, avatar, pins FROM users WHERE uid = ?', uid);
    let prefs = null;
    try { prefs = u.prefs ? JSON.parse(u.prefs) : null; } catch {}
    const status = {};
    for (const other of this.contacts(uid)) status[other] = this.statusOf(other);
    return {
      now: Date.now(),
      me: { uid: u.uid, username: u.username, prefs, avatar: u.avatar || null },
      pins: this.pinsOf(uid),
      chats: this.chatsFor(uid),
      people: this.all('SELECT uid, username, avatar FROM users WHERE uid != ? ORDER BY username_lower LIMIT 2000', uid),
      status,
      pushKey: this.vapid?.pub || null,
      gifs: !!this.env.GIPHY_KEY,
    };
  }

  pinsOf(uid) {
    const row = this.one('SELECT pins FROM users WHERE uid = ?', uid);
    try { const p = JSON.parse(row?.pins || '[]'); return Array.isArray(p) ? p : []; } catch { return []; }
  }

  // Le dernier message (encore là) d'une conversation, pour l'aperçu dans la liste
  refreshLast(chatId) {
    const r = this.one(this.msgSelect('m.chat_id = ? ORDER BY m.seq DESC LIMIT 1'), chatId);
    let text = '';
    if (r) {
      if (r.deleted) text = '🚫 Message supprimé';
      else if (r.gif) text = 'GIF';
      else if (r.blob_id) text = fileLabel(r.kind, r.type, r.name);
      else text = cut(r.text, 80);
    }
    this.sql.exec('UPDATE chats SET last_text = ? WHERE id = ?', text, chatId);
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
      if (r.deleted) { m.deleted = true; return m; }
      if (r.edited_at) m.edited = r.edited_at;
      if (r.gif) { try { m.gif = JSON.parse(r.gif); } catch {} }
      if (r.blob_id) {
        const url = `/api/blob/${r.chat_id}/${r.blob_id}`;
        if (r.kind === 'image') m.image = { url, w: r.w, h: r.h, name: r.name };
        else if (r.kind === 'voice') m.voice = { url, type: r.type, size: r.size, dur: r.w || 0 };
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
  // Un message a changé : on renvoie aussi les réponses qui le citent
  sendUpdates(chatId, id) {
    const rows = this.all(this.msgSelect('(m.id = ? OR m.reply_id = ?) AND m.chat_id = ? LIMIT 200'), id, id, chatId);
    const members = this.memberUids(chatId);
    for (const msg of this.msgPayloads(rows)) this.sendTo(members, { t: 'msgUpd', chatId, msg });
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
  // L'onglet est caché / affiché (tout de suite) : sert à savoir s'il faut une notification push
  vis(uid, { hidden }, ws) {
    const att = ws.deserializeAttachment();
    ws.serializeAttachment({ ...att, hidden: !!hidden });
  },

  // "… est en train d'écrire" : rien n'est enregistré, on prévient juste les autres
  typing(uid, { chatId }) {
    const c = this.chatRow(chatId);
    must(c && c.accepted && this.isMember(chatId, uid));
    this.sendTo(this.memberUids(chatId).filter((u) => u !== uid), { t: 'typing', chatId, uid });
  },

  // Recevoir les notifications sur cet appareil (même Papote fermé)
  pushSub(uid, { endpoint, p256dh, auth }, ws) {
    must(typeof endpoint === 'string' && endpoint.length < 1000 && PUSH_HOSTS.test(endpoint), 'invalid');
    must(typeof p256dh === 'string' && /^[A-Za-z0-9_-]{80,100}$/.test(p256dh), 'invalid');
    must(typeof auth === 'string' && /^[A-Za-z0-9_-]{16,30}$/.test(auth), 'invalid');
    const sid = ws.deserializeAttachment().sid;
    this.sql.exec(
      'INSERT OR REPLACE INTO push_subs (endpoint, uid, sid, p256dh, auth, created_at) VALUES (?, ?, ?, ?, ?, ?)',
      endpoint, uid, sid, p256dh, auth, Date.now(),
    );
    // 10 appareils maximum par compte (on oublie les plus anciens)
    this.sql.exec(
      `DELETE FROM push_subs WHERE uid = ? AND endpoint NOT IN
       (SELECT endpoint FROM push_subs WHERE uid = ? ORDER BY created_at DESC LIMIT 10)`, uid, uid,
    );
  },
  pushUnsub(uid, { endpoint }) {
    this.sql.exec('DELETE FROM push_subs WHERE endpoint = ? AND uid = ?', String(endpoint), uid);
  },

  removeAvatar(uid) {
    this.sql.exec('UPDATE users SET avatar = NULL WHERE uid = ?', uid);
    this.sendPerson(uid);
  },

  // Épingler une conversation en haut de la liste (seulement pour moi)
  pin(uid, { chatId, pinned }) {
    must(this.chatRow(chatId) && this.isMember(chatId, uid));
    let pins = this.pinsOf(uid).filter((id) => id !== chatId && this.isMember(id, uid));
    if (pinned) {
      must(pins.length < 10, 'too-many-pins');
      pins = [chatId, ...pins];
    }
    this.sql.exec('UPDATE users SET pins = ? WHERE uid = ?', JSON.stringify(pins), uid);
    this.sendTo([uid], { t: 'pins', pins });
    return { pins };
  },

  // Chercher un mot dans une conversation
  search(uid, { chatId, q }) {
    must(this.chatRow(chatId) && this.isMember(chatId, uid));
    q = typeof q === 'string' ? q.trim() : '';
    must(q.length >= 1 && q.length <= 100, 'invalid');
    const like = '%' + q.replace(/[\\%_]/g, (ch) => '\\' + ch) + '%';
    const rows = this.all(
      this.msgSelect(`m.chat_id = ? AND m.deleted = 0 AND m.text LIKE ? ESCAPE '\\' ORDER BY m.seq DESC LIMIT 50`),
      chatId, like,
    );
    return { msgs: this.msgPayloads(rows) };
  },

  // Modifier un de ses messages
  editMsg(uid, { chatId, msgId, text }) {
    const c = this.chatRow(chatId);
    must(c && c.accepted && this.isMember(chatId, uid));
    const r = this.one('SELECT * FROM messages WHERE id = ? AND chat_id = ?', String(msgId), chatId);
    must(r, 'not-found');
    must(r.from_uid === uid && !r.deleted);
    text = typeof text === 'string' ? text : '';
    must(text.length <= 1000, 'too-long');
    must(r.blob_id || r.gif || text.trim().length > 0, 'empty');
    if (text !== r.text) {
      this.sql.exec('UPDATE messages SET text = ?, edited_at = ? WHERE id = ?', text, Date.now(), r.id);
      // Les réponses à ce message montrent le nouveau texte
      const b = r.blob_id ? this.one('SELECT kind, type, name FROM blobs WHERE id = ?', r.blob_id) : null;
      const label = b ? fileLabel(b.kind, b.type, b.name) : r.gif ? 'GIF' : '';
      const raw = label ? label + (text ? ' · ' + text : '') : text;
      this.sql.exec('UPDATE messages SET reply_text = ? WHERE reply_id = ? AND chat_id = ?', cut(raw.replace(/\s+/g, ' ').trim(), 120), r.id, chatId);
      this.refreshLast(chatId);
    }
    this.sendUpdates(chatId, r.id);
    this.pushChat(chatId);
    return this.msgById(r.id);
  },

  // Supprimer un de ses messages (pour tout le monde)
  deleteMsg(uid, { chatId, msgId }) {
    must(this.chatRow(chatId) && this.isMember(chatId, uid));
    const r = this.one('SELECT * FROM messages WHERE id = ? AND chat_id = ?', String(msgId), chatId);
    must(r, 'not-found');
    must(r.from_uid === uid);
    if (r.deleted) return;
    this.sql.exec(
      `UPDATE messages SET deleted = 1, text = '', gif = NULL, blob_id = NULL, edited_at = NULL,
       reply_id = NULL, reply_from = NULL, reply_text = NULL WHERE id = ?`, r.id,
    );
    this.sql.exec('DELETE FROM reactions WHERE msg_id = ?', r.id);
    this.sql.exec(`UPDATE messages SET reply_text = '🚫 Message supprimé' WHERE reply_id = ? AND chat_id = ?`, r.id, chatId);
    if (r.blob_id) {
      this.sql.exec('DELETE FROM blobs WHERE id = ?', r.blob_id);
      this.env.BLOBS.getByName(chatId).del(r.blob_id).catch((err) => console.error('blob', err));
    }
    this.refreshLast(chatId);
    this.sendUpdates(chatId, r.id);
    this.pushChat(chatId);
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
    const me = this.one('SELECT username FROM users WHERE uid = ?', uid);
    this.notify([other.uid], { title: 'Nouvelle demande d’ami', body: `${me?.username || '?'} veut être ton ami`, tag: 'requests' });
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
  // (avec "from" : tous les messages depuis celui-là, pour aller voir un vieux message trouvé par la recherche)
  messages(uid, { chatId, before, from }) {
    must(this.chatRow(chatId) && this.isMember(chatId, uid));
    let rows;
    if (typeof before === 'string' && typeof from === 'string') {
      const b = this.one('SELECT seq FROM messages WHERE id = ? AND chat_id = ?', before, chatId);
      const f = this.one('SELECT seq FROM messages WHERE id = ? AND chat_id = ?', from, chatId);
      must(b && f, 'not-found');
      const count = this.one('SELECT COUNT(*) AS n FROM messages WHERE chat_id = ? AND seq >= ? AND seq < ?', chatId, f.seq, b.seq).n;
      must(count <= 2000, 'too-old');
      rows = this.all(this.msgSelect('m.chat_id = ? AND m.seq >= ? AND m.seq < ? ORDER BY m.seq'), chatId, f.seq, b.seq);
      const more = !!this.one('SELECT 1 AS x FROM messages WHERE chat_id = ? AND seq < ?', chatId, f.seq);
      return { msgs: this.msgPayloads(rows), more };
    }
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
  send(uid, { chatId, mid, text, replyTo, blob, gif }) {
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
    // Un GIF (choisi dans la recherche GIPHY)
    let g = null;
    if (gif != null && !b) {
      must(typeof gif === 'object' && typeof gif.url === 'string' && /^https:\/\/(media\d*|i)\.giphy\.com\/[A-Za-z0-9/._=&?-]{1,400}$/.test(gif.url), 'invalid');
      const w = Number(gif.w);
      const h = Number(gif.h);
      must(Number.isInteger(w) && Number.isInteger(h) && w > 0 && h > 0 && w <= 2000 && h <= 2000, 'invalid');
      g = JSON.stringify({ url: gif.url, w, h });
    }
    must(b || g || text.trim().length > 0, 'empty');
    must(this.hit(`send:${uid}`, 3000, DAY), 'too-many');

    let reply = null;
    if (replyTo != null) {
      const r = this.one(this.msgSelect('m.id = ? AND m.chat_id = ?'), String(replyTo), chatId);
      must(r && !r.deleted, 'not-found');
      const label = r.blob_id ? fileLabel(r.kind, r.type, r.name) : r.gif ? 'GIF' : '';
      const raw = label ? label + (r.text ? ' · ' + r.text : '') : r.text;
      reply = { id: r.id, from: r.from_uid, text: cut(raw.replace(/\s+/g, ' ').trim(), 120) };
    }

    const now = Date.now();
    this.sql.exec(
      `INSERT INTO messages (id, chat_id, from_uid, text, at, blob_id, reply_id, reply_from, reply_text, gif)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      mid, chatId, uid, text, now, b?.id ?? null, reply?.id ?? null, reply?.from ?? null, reply?.text ?? null, g,
    );
    if (b) this.sql.exec('UPDATE blobs SET used = 1 WHERE id = ?', b.id);
    const last = b ? fileLabel(b.kind, b.type, b.name) : g ? 'GIF' : cut(text, 80);
    this.sql.exec('UPDATE chats SET last_at = ?, last_text = ?, last_from = ? WHERE id = ?', now, last, uid, chatId);

    const msg = this.msgById(mid);
    const members = this.memberUids(chatId);
    this.sendTo(members, { t: 'msg', chatId, msg });
    this.pushChat(chatId);
    // Notification push pour ceux qui n'ont pas Papote ouvert
    const sender = this.one('SELECT username FROM users WHERE uid = ?', uid)?.username || '?';
    const preview = (b || g) && text ? `${last} · ${cut(text, 80)}` : last;
    this.notify(members.filter((u) => u !== uid), c.is_group
      ? { title: c.title || 'Groupe', body: `${sender} : ${preview}`, chatId, tag: chatId }
      : { title: sender, body: preview, chatId, tag: chatId });
    return msg;
  },

  // Réagir avec un emoji (null = retirer sa réaction)
  react(uid, { chatId, msgId, emoji }) {
    const c = this.chatRow(chatId);
    must(c && c.accepted && this.isMember(chatId, uid));
    must(this.one('SELECT 1 AS x FROM messages WHERE id = ? AND chat_id = ? AND deleted = 0', String(msgId), chatId), 'not-found');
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

  del(id) {
    this.sql.exec('DELETE FROM chunks WHERE id = ?', id);
    this.sql.exec('DELETE FROM blobs WHERE id = ?', id);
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

  // Se connecter avec un compte de l'ancienne version (Firebase)
  if (path === '/api/migrate' && method === 'POST') {
    const body = await readJson(request);
    const r = await main.migrate({ idToken: body.idToken, email: body.email, key: body.key, ip, origin: url.origin });
    if (r.error) return json({ error: r.error }, r.error === 'too-many' ? 429 : 400);
    return json({ uid: r.uid, username: r.username }, 200, { 'Set-Cookie': cookieHeader(url, r.token, r.maxAge) });
  }

  // Mot de passe oublié : envoie un lien par email
  if (path === '/api/forgot' && method === 'POST') {
    const body = await readJson(request);
    const r = await main.forgot({ email: body.email, ip, origin: url.origin });
    if (r.error) return json({ error: r.error }, r.error === 'too-many' ? 429 : 400);
    return json({ ok: true });
  }
  // Nouveau mot de passe (avec le lien reçu par email)
  if (path === '/api/reset' && method === 'POST') {
    const body = await readJson(request);
    const r = await main.resetPassword({ token: body.token, email: body.email, key: body.key });
    if (r.error) return json({ error: r.error }, 400);
    return json({ uid: r.uid, username: r.username }, 200, { 'Set-Cookie': cookieHeader(url, r.token, r.maxAge) });
  }

  // Photo de profil : POST /api/avatar (une image JPEG déjà réduite par le navigateur)
  if (path === '/api/avatar' && method === 'POST') {
    const s = await readSession(request, env);
    if (!s) return json({ error: 'logged-out' }, 401);
    const data = await request.arrayBuffer();
    const type = (request.headers.get('Content-Type') || '').toLowerCase();
    if (!data.byteLength || data.byteLength > AVATAR_MAX) return json({ error: 'too-big' }, 413);
    if (!['image/jpeg', 'image/png', 'image/webp'].includes(type)) return json({ error: 'invalid' }, 400);
    const store = env.BLOBS.getByName('avatars');
    await store.del(s.uid);
    await store.put(s.uid, type, 'avatar', data);
    return json(await main.setAvatar(s.uid));
  }
  // Voir la photo de profil de quelqu'un : GET /api/avatar/{uid}?v=...
  const am = path.match(/^\/api\/avatar\/([A-Za-z0-9]{20})$/);
  if (am && method === 'GET') {
    const s = await readSession(request, env);
    if (!s) return new Response('Connecte-toi.', { status: 401 });
    const v = url.searchParams.get('v') || '';
    if (v && request.headers.get('If-None-Match') === `"${v}"`) return new Response(null, { status: 304 });
    const f = await env.BLOBS.getByName('avatars').get(am[1]);
    if (!f || f.bad) return new Response('Introuvable', { status: 404 });
    return new Response(f.data, {
      headers: {
        'Content-Type': f.type,
        'Cache-Control': v ? 'private, max-age=31536000, immutable' : 'private, no-cache',
        ETag: `"${v}"`,
        'X-Content-Type-Options': 'nosniff',
      },
    });
  }

  // Chercher des GIF (avec GIPHY, si une clé est configurée) : GET /api/gif?q=...
  if (path === '/api/gif' && method === 'GET') {
    const s = await readSession(request, env);
    if (!s) return json({ error: 'logged-out' }, 401);
    if (!env.GIPHY_KEY) return json({ error: 'no-gif' }, 404);
    const q = (url.searchParams.get('q') || '').trim().slice(0, 50);
    const api = new URL(`https://api.giphy.com/v1/gifs/${q ? 'search' : 'trending'}`);
    api.search = new URLSearchParams({ api_key: env.GIPHY_KEY, limit: '24', rating: 'pg', lang: 'fr', ...(q ? { q } : {}) });
    const r = await fetch(api, { cf: { cacheTtl: 300 } });
    if (!r.ok) return json({ error: 'server' }, 502);
    const d = await r.json();
    const gifs = (d.data || []).map((x) => {
      const im = x.images?.fixed_width || x.images?.downsized;
      return im?.url ? { id: x.id, url: im.url, w: Number(im.width), h: Number(im.height), title: x.title || '' } : null;
    }).filter(Boolean);
    return json({ gifs });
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
