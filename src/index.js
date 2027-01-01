// Papote — le serveur, sur Cloudflare.
//
// - Le Worker (en bas du fichier, "export default") reçoit toutes les adresses /api/...
//   Le reste (index.html, app.js, style.css...) est servi directement par Cloudflare.
// - Papote (Durable Object) = le cerveau : comptes, amis, groupes, messages, qui est en ligne.
//   Tout le monde y est connecté en direct par une WebSocket (une connexion qui reste ouverte).
// - BlobStore (Durable Object) = les photos et fichiers, un coffre par conversation.
// - Papote Pro (la partie travail, /pro/) a son propre cerveau dans pro.js : même compte, messages à part.
import { DurableObject } from 'cloudflare:workers';
import {
  MIN, HOUR, DAY, ID_RE, MAX_UPLOAD, IMAGE_TYPES,
  enc, b64url, unb64url, randomId, cut, Refuse, must, pushSubOk, newVapid, readVapid, sendPush,
  goodTz, newYear, dayOf, monthStart,
} from './outils.js';
import { proRoute } from './pro.js';
import { spamKind } from './spam.js';
import { POINTS, INVITE, WHEEL, SPAM, KINDS, PASS, ITEMS, itemById, priceFor, onSale, prizeAt } from '../public/boutique.js';
import { TEAM, wishText, welcomeText, invitedText, partyTag } from '../public/equipe.js';
export { Pro } from './pro.js';

const USERNAME_RE = /^[A-Za-z0-9_.]{3,20}$/;
const EMAIL_RE = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;
const dice = (n) => crypto.getRandomValues(new Uint32Array(1))[0] % n; // un nombre au hasard, de 0 à n - 1
const INVITE_RE = /^[A-Za-z0-9]{12}$/;    // le code d'un lien d'invitation (#invite=...)
const SPENT_IGNORED = 10000;              // points dépensés à ne pas compter dans le total du panneau admin
const KEY_RE = /^[0-9a-f]{64}$/;          // le mot de passe, déjà "haché" par le navigateur
const CHAT_RE = /^([A-Za-z0-9]{20}_[A-Za-z0-9]{20}|g_[A-Za-z0-9]{20})$/;
const GROUP_MAX = 20;
// Un compte signalé par ce nombre de personnes différentes ne peut plus envoyer de demandes d'ami,
// jusqu'à ce que l'admin ait traité les signalements (ou 30 jours)
const LIMIT_REPORTERS = 2;
// Les comptes qui ont accepté les règles avant cette date doivent accepter les nouvelles conditions
const RULES_SINCE = Date.UTC(2026, 11, 15, 19);
const GCALL_MAX = 8; // appels de groupe : chacun envoie son image à chacun, au-delà ça rame
const CHUNK = 1024 * 1024;               // les fichiers sont rangés en morceaux de 1 Mo
const PAGE = 50;                          // messages chargés à la fois
const AVATAR_MAX = 300 * 1024;            // photo de profil : 300 Ko max
const SESSION_DAYS = 60;
// Combien de temps on garde les choses (écrit aussi dans public/confidentialite.html : change les deux !)
const KEEP_ONCE = 7 * DAY;          // photo à voir une fois, après avoir été vue par tous
const KEEP_EVIDENCE = 365 * DAY;    // photo ou fichier d'un message signalé
const KEEP_REPORT = 365 * DAY;      // signalement traité
const KEEP_REPORT_OPEN = 180 * DAY; // signalement jamais traité
const KEEP_NOTICE = 180 * DAY;      // décisions de modération (6 mois pour contester)
const KEEP_CONTACT = 180 * DAY;     // message reçu par la page Contact, après la réponse
const KEEP_CONTACT_OPEN = 365 * DAY; // ... s'il n'a jamais eu de réponse
const COOKIE = 'papote_session';
// Cloudflare (offre gratuite) laisse partir 50 notifications à la fois : les vœux partent par paquets, un par seconde
const PUSH_BATCH = 40;
// L'heure de ceux dont on ne connaît pas (encore) le fuseau horaire
const HOME_TZ = 'Europe/Paris';

const THEMES = ['auto', 'light', 'dark'];
const WALLS = ['none', 'dots', 'grid', 'gradient', 'stars', 'hearts', 'waves', 'sunset', 'ocean', 'forest', 'candy', 'night'];
const STATUS_MAX = 40;
const SIZES = ['s', 'm', 'l'];
const BUBBLES = ['round', 'soft', 'square'];
const FONTS = ['system', 'rounded', 'serif', 'mono'];
const DENSITIES = ['compact', 'normal', 'airy'];
const MOTIONS = ['on', 'off'];
// Types que le navigateur peut afficher directement ; tout le reste est téléchargé
const INLINE_TYPES = new Set([
  ...IMAGE_TYPES, 'video/mp4', 'video/webm', 'video/quicktime', 'video/ogg',
  'audio/mpeg', 'audio/mp4', 'audio/ogg', 'audio/wav', 'audio/webm', 'audio/aac', 'audio/x-m4a',
]);

// ---------- Petits outils ----------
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
async function sha256(text) {
  return b64url(await crypto.subtle.digest('SHA-256', enc.encode(text)));
}
// Ce qu'une personne porte (rangé en texte dans la base) : { cadre: 'cadre-or', badge: … }
function readWorn(text) {
  try { return JSON.parse(text || '{}') || {}; } catch { return {}; }
}
function withWorn(u) { return { ...u, worn: readWorn(u.worn) }; }
function fileLabel(kind, type, name) {
  if (kind === 'voice') return '🎤 Message vocal';
  if (kind === 'image' || type.startsWith('image/')) return '📷 Photo';
  if (type.startsWith('video/')) return '🎬 Vidéo';
  if (type.startsWith('audio/')) return '🎵 Audio';
  return cut('📎 ' + name, 80);
}

// ---------- Anciens mini-jeux ----------
// Les jeux ont été retirés : on garde juste leur nom pour les anciens messages.
const GAME_LABELS = { dice: '🎲 Lancer de dé', coin: '🪙 Pile ou face', ball: '🎱 Boule magique', ttt: '❌⭕ Morpion', rps: '✊ Pierre-feuille-ciseaux' };

// Partage de son pendant un appel : seulement « en cours ou pas » et un nom court
function soundInfo(data) {
  return { on: !!data?.on, name: typeof data?.name === 'string' ? data.name.slice(0, 80) : '' };
}
// Pourquoi on signale un message
const REPORT_REASONS = ['enfant', 'harcelement', 'intime', 'menace', 'haine', 'autre'];
// La raison d'une décision de l'admin, dite à la personne sanctionnée
const DECISIONS = {
  enfant: 'mise en danger d’un enfant', harcelement: 'harcèlement, insultes ou moqueries', intime: 'photo intime ou gênante de quelqu’un',
  menace: 'menace ou violence', haine: 'racisme ou haine', illegal: 'contenu ou activité illégale', usurpation: 'compte qui se fait passer pour quelqu’un d’autre',
  autre: 'autre chose qui ne respecte pas les règles',
};
const CONTACT_KINDS = ['question', 'donnees', 'contester', 'illegal'];
// Les signalements graves : en haut de la liste de l'admin (les « auto-… » sont d'anciennes alertes du robot)
const URGENT_REASONS = ['enfant', 'menace', 'auto-enfant', 'auto-detresse', 'auto-crime', 'auto-harcelement'];
// IMPORTANT : le serveur n'analyse JAMAIS le texte des messages privés et n'en envoie jamais à l'admin
// tout seul (secret des correspondances). Les messages dangereux sont repérés sur l'appareil de la
// personne qui les reçoit (public/safety.js), et c'est elle qui choisit de signaler ou non.
// Une seule comparaison se fait ici : un nouveau message ressemble-t-il aux derniers de la même personne ?
// (le spam ne rapporte pas de points : src/spam.js). Le résultat n'est ni gardé, ni montré à l'admin.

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
    ctx.blockConcurrencyWhile(async () => { this.migrateSchema(); await this.loadVapid(); this.scheduleExpiry(); });
    // "ping" -> "pong" sans réveiller l'objet (gratuit) : garde la connexion en vie
    ctx.setWebSocketAutoResponse(new WebSocketRequestResponsePair('ping', 'pong'));
  }

  migrateSchema() {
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
    // Humeur sous le pseudo, conversations en silencieux, fonds d'écran perso par conversation
    this.addColumn('users', 'status', 'TEXT');
    this.addColumn('users', 'muted', 'TEXT');
    this.addColumn('users', 'walls', 'TEXT');
    // 1 : la personne a coupé les notifications (sur tous ses appareils)
    this.addColumn('users', 'notif_off', 'INTEGER NOT NULL DEFAULT 0');
    // Sondages, messages éphémères, photos à voir une fois, messages transférés, stickers
    this.addColumn('messages', 'poll', 'TEXT');
    this.addColumn('messages', 'expires_at', 'INTEGER');
    this.addColumn('messages', 'once', 'INTEGER NOT NULL DEFAULT 0');
    this.addColumn('messages', 'fwd', 'INTEGER NOT NULL DEFAULT 0');
    this.addColumn('messages', 'sticker', 'TEXT');
    this.addColumn('chats', 'ephemeral', 'INTEGER NOT NULL DEFAULT 0');
    s.exec(`CREATE INDEX IF NOT EXISTS messages_expires ON messages(expires_at) WHERE expires_at IS NOT NULL`);
    s.exec(`CREATE TABLE IF NOT EXISTS votes (msg_id TEXT NOT NULL, uid TEXT NOT NULL, opt INTEGER NOT NULL, PRIMARY KEY (msg_id, uid))`);
    s.exec(`CREATE TABLE IF NOT EXISTS views (msg_id TEXT NOT NULL, uid TEXT NOT NULL, PRIMARY KEY (msg_id, uid))`);
    // Messages cachés "pour moi"
    s.exec(`CREATE TABLE IF NOT EXISTS hidden (uid TEXT NOT NULL, msg_id TEXT NOT NULL, chat_id TEXT NOT NULL, PRIMARY KEY (uid, msg_id))`);
    // Personnes bloquées
    s.exec(`CREATE TABLE IF NOT EXISTS blocks (uid TEXT NOT NULL, other TEXT NOT NULL, at INTEGER NOT NULL, PRIMARY KEY (uid, other))`);
    // Ma collection de stickers (faits avec mes images)
    s.exec(`CREATE TABLE IF NOT EXISTS stickers (
      id TEXT PRIMARY KEY, uid TEXT NOT NULL, type TEXT NOT NULL, w INTEGER NOT NULL, h INTEGER NOT NULL,
      removed INTEGER NOT NULL DEFAULT 0, at INTEGER NOT NULL
    )`);
    s.exec(`CREATE INDEX IF NOT EXISTS stickers_uid ON stickers(uid)`);
    // Messages enregistrés (⭐), message épinglé, conversations archivées, surnoms, mini-jeux
    s.exec(`CREATE TABLE IF NOT EXISTS stars (
      uid TEXT NOT NULL, msg_id TEXT NOT NULL, chat_id TEXT NOT NULL, at INTEGER NOT NULL, PRIMARY KEY (uid, msg_id)
    )`);
    s.exec(`CREATE INDEX IF NOT EXISTS stars_msg ON stars(msg_id)`);
    this.addColumn('chats', 'pinned_msg', 'TEXT');
    this.addColumn('users', 'archived', 'TEXT');
    this.addColumn('users', 'nicks', 'TEXT');
    this.addColumn('messages', 'game', 'TEXT');
    // Messages programmés (envoyés plus tard, tout seuls)
    s.exec(`CREATE TABLE IF NOT EXISTS scheduled (
      id TEXT PRIMARY KEY, uid TEXT NOT NULL, chat_id TEXT NOT NULL, text TEXT NOT NULL, at INTEGER NOT NULL, created_at INTEGER NOT NULL
    )`);
    s.exec(`CREATE INDEX IF NOT EXISTS scheduled_at ON scheduled(at)`);
    s.exec(`CREATE INDEX IF NOT EXISTS scheduled_uid ON scheduled(uid)`);
    // Règles de Papote acceptées (date), et messages signalés à l'admin
    this.addColumn('users', 'rules_at', 'INTEGER');
    s.exec(`CREATE TABLE IF NOT EXISTS reports (
      msg_id TEXT NOT NULL, reporter TEXT NOT NULL, chat_id TEXT NOT NULL, author TEXT NOT NULL,
      reason TEXT NOT NULL, note TEXT NOT NULL DEFAULT '', snapshot TEXT NOT NULL DEFAULT '',
      at INTEGER NOT NULL, done INTEGER NOT NULL DEFAULT 0,
      PRIMARY KEY (msg_id, reporter)
    )`);
    s.exec(`CREATE INDEX IF NOT EXISTS reports_done ON reports(done, at)`);
    // Signalements : le pseudo de l'auteur (s'il supprime son compte) et les messages autour
    this.addColumn('reports', 'author_name', 'TEXT');
    this.addColumn('reports', 'context', 'TEXT');
    // Invitations dans un groupe : on n'entre qu'après avoir accepté
    s.exec(`CREATE TABLE IF NOT EXISTS invites (
      chat_id TEXT NOT NULL, uid TEXT NOT NULL, by_uid TEXT NOT NULL, at INTEGER NOT NULL, PRIMARY KEY (chat_id, uid)
    )`);
    s.exec(`CREATE INDEX IF NOT EXISTS invites_uid ON invites(uid)`);
    // Ce que Papote dit à une personne : signalement reçu ou traité, sanction et sa raison, réponse de l'admin
    s.exec(`CREATE TABLE IF NOT EXISTS notices (
      id TEXT PRIMARY KEY, uid TEXT NOT NULL, kind TEXT NOT NULL, text TEXT NOT NULL, at INTEGER NOT NULL,
      seen INTEGER NOT NULL DEFAULT 0, contested INTEGER NOT NULL DEFAULT 0
    )`);
    s.exec(`CREATE INDEX IF NOT EXISTS notices_uid ON notices(uid, at)`);
    // Page Contact (marche sans compte) : on lit la réponse avec un code secret, pas besoin d'email
    s.exec(`CREATE TABLE IF NOT EXISTS contacts (
      id TEXT PRIMARY KEY, code_hash TEXT NOT NULL UNIQUE, kind TEXT NOT NULL, uid TEXT, name TEXT NOT NULL DEFAULT '',
      text TEXT NOT NULL, at INTEGER NOT NULL, answer TEXT, done_at INTEGER
    )`);
    // Points gagnés en discutant, articles achetés dans la boutique, et ceux que je porte
    this.addColumn('users', 'points', 'INTEGER NOT NULL DEFAULT 0');
    this.addColumn('users', 'worn', 'TEXT');
    // Pour compter les points : mes messages envoyés en tout, et à chaque ami
    this.addColumn('users', 'sent', 'INTEGER NOT NULL DEFAULT 0');
    s.exec('CREATE TABLE IF NOT EXISTS talk (uid TEXT NOT NULL, other TEXT NOT NULL, n INTEGER NOT NULL, PRIMARY KEY (uid, other))');
    s.exec(`CREATE TABLE IF NOT EXISTS purchases (
      uid TEXT NOT NULL, item TEXT NOT NULL, price INTEGER NOT NULL, at INTEGER NOT NULL, PRIMARY KEY (uid, item)
    )`);
    // La roue de la chance : tickets achetés le jour « wheel_day » (jour de Paris), tours gratuits gagnés,
    // et points dépensés en tickets depuis le début
    this.addColumn('users', 'wheel_day', 'INTEGER NOT NULL DEFAULT 0');
    this.addColumn('users', 'wheel_n', 'INTEGER NOT NULL DEFAULT 0');
    this.addColumn('users', 'wheel_free', 'INTEGER NOT NULL DEFAULT 0');
    this.addColumn('users', 'wheel_spent', 'INTEGER NOT NULL DEFAULT 0');
    // Mon lien d'invitation, et qui est venu avec le lien de qui.
    // n : messages de l'invité qui comptent ; days : sur combien de jours ; last_day : le dernier de ces jours ;
    // done_at : il a assez discuté ; paid : les points donnés à celui qui l'a invité (0 : maximum du mois déjà atteint)
    this.addColumn('users', 'invite_code', 'TEXT');
    s.exec('CREATE UNIQUE INDEX IF NOT EXISTS users_invite ON users(invite_code) WHERE invite_code IS NOT NULL');
    s.exec(`CREATE TABLE IF NOT EXISTS referrals (
      uid TEXT PRIMARY KEY, by_uid TEXT NOT NULL, at INTEGER NOT NULL, n INTEGER NOT NULL DEFAULT 0,
      days INTEGER NOT NULL DEFAULT 0, last_day INTEGER NOT NULL DEFAULT 0, done_at INTEGER, paid INTEGER NOT NULL DEFAULT 0
    )`);
    s.exec('CREATE INDEX IF NOT EXISTS referrals_by ON referrals(by_uid)');
    this.addColumn('users', 'ban_reason', 'TEXT');
    // Comptes bannis par l'admin (ne peuvent plus se connecter)
    this.addColumn('users', 'banned_at', 'INTEGER');
    // Team Papote (equipe.js) : le compte officiel. Son « email » n'en est pas un et son mot de passe
    // ne correspond à rien : personne ne peut s'y connecter.
    // tz : le fuseau horaire de chacun ; wished : la dernière année où on lui a souhaité la bonne année ;
    // party : l'étiquette d'un message de fête (l'animation à l'ouverture).
    this.addColumn('users', 'tz', 'TEXT');
    this.addColumn('users', 'wished', 'INTEGER NOT NULL DEFAULT 0');
    this.addColumn('messages', 'party', 'TEXT');
    s.exec(
      `INSERT OR IGNORE INTO users (uid, email, username, username_lower, pw_salt, pw_hash, created_at)
       VALUES (?, 'team-papote', ?, ?, 'aucun', 'aucun', ?)`, TEAM.uid, TEAM.name, TEAM.name.toLowerCase(), Date.now(),
    );
    // Preuves : photos/fichiers des messages signalés, gardés 1 an même si le message est effacé
    s.exec(`CREATE TABLE IF NOT EXISTS evidence (blob_id TEXT PRIMARY KEY, chat_id TEXT NOT NULL, msg_id TEXT NOT NULL, at INTEGER NOT NULL)`);
    this.addColumn('evidence', 'report_id', 'TEXT'); // photo à côté d'un message signalé : le message signalé
    // Photos "à voir une fois" déjà vues : gardées encore 7 jours (cachées), pour pouvoir les signaler
    s.exec(`CREATE TABLE IF NOT EXISTS once_purge (blob_id TEXT PRIMARY KEY, chat_id TEXT NOT NULL, at INTEGER NOT NULL)`);
    // Statistiques de l'admin : combien de messages envoyés, heure par heure et par sorte.
    // Juste des chiffres (jamais le texte ni qui écrit à qui), et ils restent même quand
    // les messages sont effacés ou disparaissent (messages éphémères).
    s.exec(`CREATE TABLE IF NOT EXISTS tally (
      hour INTEGER NOT NULL, kind TEXT NOT NULL, grp INTEGER NOT NULL,
      n INTEGER NOT NULL DEFAULT 0, replies INTEGER NOT NULL DEFAULT 0, fwds INTEGER NOT NULL DEFAULT 0,
      PRIMARY KEY (hour, kind, grp)
    )`);
    // La première fois : on compte les messages qui existent déjà
    if (!this.one(`SELECT 1 AS x FROM meta WHERE key = 'tally'`)) {
      s.exec(`INSERT OR REPLACE INTO tally (hour, kind, grp, n, replies, fwds)
        SELECT m.at / ${HOUR},
          CASE WHEN m.deleted = 1 THEN 'gone' WHEN b.kind = 'image' THEN 'photo' WHEN b.kind = 'voice' THEN 'voice'
            WHEN m.blob_id IS NOT NULL THEN 'file' WHEN m.gif IS NOT NULL THEN 'gif' WHEN m.sticker IS NOT NULL THEN 'sticker'
            WHEN m.poll IS NOT NULL THEN 'poll' ELSE 'text' END,
          COALESCE(c.is_group, 0), COUNT(*), SUM(m.reply_id IS NOT NULL), SUM(m.fwd)
        FROM messages m LEFT JOIN blobs b ON b.id = m.blob_id LEFT JOIN chats c ON c.id = m.chat_id
        GROUP BY 1, 2, 3`);
      s.exec(`INSERT INTO meta (key, value) VALUES ('tally', '1')`);
    }
  }

  // Compter un message envoyé (pour les statistiques de l'admin)
  tallyAdd(at, kind, grp, reply = false, fwd = false) {
    this.sql.exec(
      `INSERT INTO tally (hour, kind, grp, n, replies, fwds) VALUES (?, ?, ?, 1, ?, ?)
       ON CONFLICT (hour, kind, grp) DO UPDATE SET n = n + 1, replies = replies + excluded.replies, fwds = fwds + excluded.fwds`,
      Math.floor(at / HOUR), kind, grp ? 1 : 0, reply ? 1 : 0, fwd ? 1 : 0,
    );
  }
  tallyKind(row) {
    if (row.blob_id) return row.kind === 'image' ? 'photo' : row.kind === 'voice' ? 'voice' : 'file';
    if (row.gif) return 'gif';
    if (row.sticker) return 'sticker';
    if (row.poll) return 'poll';
    return 'text';
  }

  addColumn(table, col, def) {
    const cols = this.all(`SELECT name FROM pragma_table_info('${table}')`).map((r) => r.name);
    if (!cols.includes(col)) this.sql.exec(`ALTER TABLE ${table} ADD COLUMN ${col} ${def}`);
  }

  // ---------- Clés des notifications push (créées une seule fois) ----------
  async loadVapid() {
    let row = this.one(`SELECT value FROM meta WHERE key = 'vapid'`);
    if (!row) {
      row = { value: await newVapid() };
      this.sql.exec(`INSERT INTO meta (key, value) VALUES ('vapid', ?)`, row.value);
    }
    this.vapid = await readVapid(row.value);
    this.origin = this.one(`SELECT value FROM meta WHERE key = 'origin'`)?.value || null;
  }

  rememberOrigin(origin) {
    if (!origin || origin === this.origin) return;
    this.origin = origin;
    this.sql.exec(`INSERT OR REPLACE INTO meta (key, value) VALUES ('origin', ?)`, origin);
  }

  // Prévient par notification push ceux qui n'ont pas Papote sous les yeux
  notify(uids, data) {
    let away = [...new Set(uids)].filter((u) => !this.hasVisibleTab(u));
    if (!away.length) return;
    // Ceux qui ont coupé les notifications ne reçoivent rien (téléphone compris)
    const off = new Set(this.all(`SELECT uid FROM users WHERE notif_off = 1 AND uid IN (${away.map(() => '?').join(',')})`, ...away).map((r) => r.uid));
    away = away.filter((u) => !off.has(u));
    if (!away.length) return;
    const subs = this.all(`SELECT * FROM push_subs WHERE uid IN (${away.map(() => '?').join(',')})`, ...away);
    for (const s of subs) this.sendPush(s, data).catch((err) => console.error('push', err));
  }
  async sendPush(s, data) {
    const contact = this.env.MAIL_FROM ? `mailto:${this.env.MAIL_FROM}` : (this.origin || 'https://papote.workers.dev');
    if (!(await sendPush(this.vapid, contact, s, data))) this.sql.exec('DELETE FROM push_subs WHERE endpoint = ?', s.endpoint);
  }
  hasVisibleTab(uid) {
    return this.ctx.getWebSockets(uid).some((ws) => ws.readyState === 1 && !ws.deserializeAttachment()?.hidden);
  }

  // ---------- Mot de passe oublié ----------
  // Avec un nom de domaine sur Cloudflare (MAIL_FROM rempli), le lien part par email.
  // Sinon, c'est l'admin de Papote qui crée le lien (Personnaliser → Mot de passe d'un ami)
  // et qui l'envoie à son ami.
  // ---------- Papote Pro (pro.js) : même compte, mais son cerveau et ses messages sont à part ----------
  pro() { return this.env.PRO.getByName('main'); }
  // Prévenir Pro sans l'attendre (déconnexion, nouvelle photo…)
  tellPro(method, ...args) { this.pro()[method](...args).catch((err) => console.error('pro', method, err)); }
  // Qui se connecte à Pro ? (la session est déjà vérifiée)
  proIdentity(uid) {
    const u = this.one('SELECT username, avatar, rules_at FROM users WHERE uid = ? AND banned_at IS NULL', uid);
    return u ? { username: u.username, avatar: u.avatar, rulesOk: u.rules_at >= RULES_SINCE } : null;
  }
  // Mes amis (demande acceptée, personne n'a bloqué l'autre) : pour les inviter dans un espace de travail
  proFriends(uid) {
    return this.all(
      `SELECT c.id AS chatId, u.uid, u.username, u.avatar FROM members a
       JOIN chats c ON c.id = a.chat_id AND c.is_group = 0 AND c.accepted = 1
       JOIN members b ON b.chat_id = c.id AND b.uid != a.uid
       JOIN users u ON u.uid = b.uid AND u.banned_at IS NULL
       WHERE a.uid = ? AND b.uid != ? AND NOT EXISTS (SELECT 1 FROM blocks x WHERE (x.uid = a.uid AND x.other = b.uid) OR (x.uid = b.uid AND x.other = a.uid))
       ORDER BY u.username_lower`, uid, TEAM.uid,
    );
  }
  // L'invitation arrive chez l'ami comme un message normal, dans notre conversation
  proInvite(uid, chatId, text) {
    try { OPS.send.call(this, uid, { chatId, mid: randomId(20), text }); return { ok: true }; } catch (err) {
      if (err instanceof Refuse) return { error: err.code };
      throw err;
    }
  }
  proAcceptRules(uid) { this.sql.exec('UPDATE users SET rules_at = ? WHERE uid = ?', Date.now(), uid); }
  // Un message de Papote Pro signalé : il arrive dans le même tableau de bord admin
  proReport({ reporter, msgId, channelId, author, reason, note, snapshot, context }) {
    return this.fileReport({ msgId, uid: reporter, chatId: `pro_${channelId}`, author, reason, note, snapshot, context });
  }

  adminEmails() {
    return String(this.env.ADMIN_EMAILS || '').split(',').map((e) => e.trim().toLowerCase()).filter(Boolean);
  }
  isAdmin(uid) {
    const u = this.one('SELECT email FROM users WHERE uid = ?', uid);
    return !!u && this.adminEmails().includes(u.email);
  }
  // Le bouton « Papote Pro » dans Papote : seulement pour l'admin et les pseudos du secret PRO_PSEUDOS
  seesPro(uid) {
    if (this.isAdmin(uid)) return true;
    const names = String(this.env.PRO_PSEUDOS || '').split(',').map((n) => n.trim().replace(/^@/, '').toLowerCase()).filter(Boolean);
    return names.includes(this.one('SELECT username_lower FROM users WHERE uid = ?', uid)?.username_lower);
  }
  // La session existe encore (pas déconnecté, pas de nouveau mot de passe) et le compte n'est pas banni
  sessionOk(uid, sid) {
    return !!this.one(
      `SELECT 1 AS x FROM sessions s JOIN users u ON u.uid = s.uid
       WHERE s.sid = ? AND s.uid = ? AND s.exp > ? AND u.banned_at IS NULL`, String(sid), String(uid), Date.now(),
    );
  }
  // Les preuves d'un signalement qui ne sont plus visibles dans la conversation
  hiddenEvidence(msgId) {
    return this.all('SELECT blob_id, chat_id FROM evidence WHERE (msg_id = ? OR report_id = ?) AND blob_id NOT IN (SELECT id FROM blobs)', msgId, msgId);
  }
  isEvidence(blobId) { return !!this.one('SELECT 1 AS x FROM evidence WHERE blob_id = ?', blobId); }
  // Effacer le fichier d'un message pour de bon (sauf si c'est une preuve gardée pour un signalement)
  dropBlob(chatId, blobId) {
    this.sql.exec('DELETE FROM blobs WHERE id = ?', blobId);
    if (this.isEvidence(blobId)) return;
    this.sql.exec('DELETE FROM once_purge WHERE blob_id = ?', blobId);
    this.env.BLOBS.getByName(chatId).del(blobId).catch((err) => console.error('blob', err));
  }
  // Ménage : preuves de plus d'un an, photos "vue unique" vues il y a plus de 7 jours
  purgeOld(now = Date.now()) {
    for (const e of this.all('SELECT blob_id, chat_id FROM evidence WHERE at < ? LIMIT 200', now - KEEP_EVIDENCE)) {
      this.sql.exec('DELETE FROM evidence WHERE blob_id = ?', e.blob_id);
      if (!this.one('SELECT 1 AS x FROM blobs WHERE id = ?', e.blob_id)) this.env.BLOBS.getByName(e.chat_id).del(e.blob_id).catch(() => {});
    }
    for (const o of this.all('SELECT blob_id, chat_id FROM once_purge WHERE at < ? LIMIT 200', now - KEEP_ONCE)) {
      this.sql.exec('DELETE FROM once_purge WHERE blob_id = ?', o.blob_id);
      if (!this.isEvidence(o.blob_id)) this.env.BLOBS.getByName(o.chat_id).del(o.blob_id).catch(() => {});
    }
    this.sql.exec('DELETE FROM reports WHERE (done = 1 AND at < ?) OR (done = 0 AND at < ?)', now - KEEP_REPORT, now - KEEP_REPORT_OPEN);
    this.sql.exec('DELETE FROM notices WHERE at < ?', now - KEEP_NOTICE);
    this.sql.exec('DELETE FROM contacts WHERE done_at < ? OR (done_at IS NULL AND at < ?)', now - KEEP_CONTACT, now - KEEP_CONTACT_OPEN);
    // Adresses IP (limites d'essais), sessions et liens de mot de passe finis
    this.sql.exec('DELETE FROM limits WHERE reset_at < ?', now);
    this.sql.exec('DELETE FROM sessions WHERE exp < ?', now);
    this.sql.exec('DELETE FROM resets WHERE exp < ?', now);
  }

  // ---------- Décisions : dire à la personne ce qui a été décidé, et pourquoi ----------
  // kind : 'ack' (signalement reçu), 'result' (signalement traité), 'sanction' (on peut contester), 'info', 'answer'
  addNotice(uid, kind, text) {
    if (!this.one('SELECT 1 AS x FROM users WHERE uid = ?', uid)) return;
    this.sql.exec('INSERT INTO notices (id, uid, kind, text, at) VALUES (?, ?, ?, ?, ?)', randomId(20), uid, kind, text, Date.now());
    this.sendTo([uid], { t: 'notices', list: this.noticesOf(uid) });
    if (kind !== 'ack') this.notify([uid], { title: 'Papote', body: 'Tu as un message de l’équipe de Papote.', tag: 'notices' });
  }
  noticesOf(uid) {
    return this.all('SELECT id, kind, text, at, seen, contested FROM notices WHERE uid = ? ORDER BY at DESC LIMIT 100', uid);
  }
  // Les raisons du signalement, sans dire qui a signalé
  reasonsOf(msgId) {
    const keys = this.all('SELECT DISTINCT reason FROM reports WHERE msg_id = ? AND done = 0', msgId).map((r) => r.reason.replace(/^auto-?/, '') || 'autre');
    return [...new Set(keys.map((k) => DECISIONS[k] || DECISIONS.autre))].join(', ');
  }
  // La raison choisie par l'admin (obligatoire), avec ses mots à lui (pas obligatoire)
  decision(reason, note) {
    must(Object.hasOwn(DECISIONS, String(reason)), 'reason');
    note = String(note || '').trim().slice(0, 300).replace(/\.+$/, '');
    return DECISIONS[reason] + (note ? ` — « ${note} »` : '');
  }

  // ---------- Page Contact ----------
  async newContact({ kind, name, text, uid = null }) {
    const code = randomId(16);
    const hash = await sha256(code);
    this.sql.exec('INSERT INTO contacts (id, code_hash, kind, uid, name, text, at) VALUES (?, ?, ?, ?, ?, ?, ?)',
      randomId(20), hash, kind, uid, name, text, Date.now());
    this.sendReportCount();
    this.notify(this.adminUids().filter((a) => a !== uid), { title: '✉️ Nouveau message pour l’admin', body: 'Ouvre le tableau de bord admin.', tag: 'contact' });
    return code;
  }
  async contact({ kind, name, text, ip }) {
    name = String(name || '').trim().slice(0, 40);
    text = typeof text === 'string' ? text.trim() : '';
    if (!CONTACT_KINDS.includes(kind)) return { error: 'invalid' };
    if (text.length < 10) return { error: 'empty' };
    if (text.length > 2000) return { error: 'too-long' };
    if (!this.hit(`contact:${ip}`, 5, DAY) || !this.hit('contact-all', 200, DAY)) return { error: 'too-many' };
    return { code: await this.newContact({ kind, name, text }) };
  }
  async contactAnswer({ code, ip }) {
    if (!this.hit(`contact-read:${ip}`, 30, HOUR)) return { error: 'too-many' };
    const r = this.one('SELECT at, text, answer, done_at FROM contacts WHERE code_hash = ?', await sha256(String(code || '').trim().slice(0, 40)));
    return r ? { at: r.at, text: r.text, answer: r.answer, answeredAt: r.done_at } : { error: 'not-found' };
  }

  // ---------- Mes données (RGPD : droit d'accès, de portabilité et de rectification) ----------
  myData(uid) {
    if (!this.hit(`my-data:${uid}`, 5, HOUR)) return { error: 'too-many' };
    const u = this.one('SELECT * FROM users WHERE uid = ?', uid);
    if (!u) return { error: 'logged-out' };
    const J = (t) => { try { return t ? JSON.parse(t) : null; } catch { return null; } };
    const D = (t) => (t ? new Date(t).toISOString() : null);
    const name = (id) => this.one('SELECT username FROM users WHERE uid = ?', id)?.username || 'compte supprimé';
    return {
      compte: {
        pseudo: u.username, email: u.email, humeur: u.status || '', inscription: D(u.created_at), derniere_visite: D(u.last_seen),
        regles_acceptees: D(u.rules_at), fuseau_horaire: u.tz, notifications_coupees: !!u.notif_off, photo_de_profil: u.avatar ? `/api/avatar/${uid}?v=${u.avatar}` : null,
        mot_de_passe: 'Papote ne connaît pas ton mot de passe : il garde seulement une empreinte, qui ne permet pas de le retrouver.',
      },
      reglages: {
        apparence: J(u.prefs), epinglees: J(u.pins), silencieuses: J(u.muted), archivees: J(u.archived), fonds_d_ecran: J(u.walls),
        surnoms: Object.entries(this.nicksOf(uid)).map(([id, surnom]) => ({ ami: name(id), surnom })),
      },
      conversations: this.all('SELECT c.id, c.is_group, c.title, c.accepted, c.created_at, m.read_at FROM chats c JOIN members m ON m.chat_id = c.id WHERE m.uid = ?', uid).map((c) => ({
        id: c.id, type: c.is_group ? 'groupe' : 'ami', nom: c.is_group ? c.title : this.memberUids(c.id).filter((x) => x !== uid).map(name).join(', '),
        membres: this.memberUids(c.id).map(name), acceptee: !!c.accepted, creee: D(c.created_at), lue_jusqu_a: D(c.read_at),
      })),
      personnes_bloquees: this.all('SELECT other, at FROM blocks WHERE uid = ?', uid).map((b) => ({ pseudo: name(b.other), le: D(b.at) })),
      invitations_recues: this.all('SELECT c.title, i.by_uid, i.at FROM invites i JOIN chats c ON c.id = i.chat_id WHERE i.uid = ?', uid).map((i) => ({ groupe: i.title, par: name(i.by_uid), le: D(i.at) })),
      stickers: this.all('SELECT id, at FROM stickers WHERE uid = ? AND removed = 0', uid).map((x) => ({ fichier: `/api/sticker/${x.id}`, le: D(x.at) })),
      points: u.points,
      messages_comptes_pour_les_points: {
        total: u.sent,
        par_ami: this.all('SELECT f.username, t.n FROM talk t JOIN users f ON f.uid = t.other WHERE t.uid = ?', uid).map((x) => ({ ami: x.username, messages: x.n })),
      },
      achats_boutique: this.all('SELECT item, price, at FROM purchases WHERE uid = ? ORDER BY at', uid).map((x) => ({ article: x.item, prix: x.price, porte: Object.values(readWorn(u.worn)).includes(x.item), le: D(x.at) })),
      roue_de_la_chance: { points_depenses_en_tickets: u.wheel_spent, tours_gratuits: u.wheel_free, tickets_le_dernier_jour: u.wheel_n },
      invitations_sur_papote: {
        mon_code: u.invite_code,
        invite_par: this.all('SELECT by_uid, at FROM referrals WHERE uid = ?', uid).map((x) => ({ pseudo: name(x.by_uid), le: D(x.at) }))[0] || null,
        mes_invites: this.all('SELECT uid, at, n, days, paid FROM referrals WHERE by_uid = ? ORDER BY at', uid).map((x) => ({ pseudo: name(x.uid), le: D(x.at), messages_comptes: x.n, jours: x.days, points_gagnes: x.paid })),
      },
      reactions: this.all('SELECT msg_id AS message, emoji FROM reactions WHERE uid = ?', uid),
      votes: this.all('SELECT msg_id AS message, opt AS reponse FROM votes WHERE uid = ?', uid),
      messages_enregistres: this.all('SELECT msg_id, at FROM stars WHERE uid = ?', uid).map((x) => ({ message: x.msg_id, le: D(x.at) })),
      messages_caches_pour_moi: this.all('SELECT msg_id FROM hidden WHERE uid = ?', uid).map((x) => x.msg_id),
      messages_programmes: this.scheduledOf(uid).map((x) => ({ conversation: x.chatId, texte: x.text, pour_le: D(x.at) })),
      connexions: this.all('SELECT created_at, exp FROM sessions WHERE uid = ?', uid).map((x) => ({ depuis: D(x.created_at), jusqu_au: D(x.exp) })),
      appareils_avec_notifications: this.all('SELECT endpoint, created_at FROM push_subs WHERE uid = ?', uid).map((x) => ({ service: new URL(x.endpoint).hostname, depuis: D(x.created_at) })),
      signalements_que_j_ai_faits: this.all('SELECT msg_id, reason, note, at, done FROM reports WHERE reporter = ?', uid).map((x) => ({ message: x.msg_id, raison: x.reason, details: x.note, le: D(x.at), traite: !!x.done })),
      messages_de_l_equipe: this.noticesOf(uid).map((x) => ({ type: x.kind, texte: x.text, le: D(x.at), conteste: !!x.contested })),
      messages_a_l_admin: this.all('SELECT kind, text, at, answer FROM contacts WHERE uid = ?', uid).map((x) => ({ sujet: x.kind, texte: x.text, le: D(x.at), reponse: x.answer })),
    };
  }
  // Les messages que j'ai écrits, page par page
  myMessages(uid, after) {
    return this.all(
      `SELECT m.seq, m.id, m.chat_id, m.text, m.at, m.edited_at, m.blob_id, m.gif, m.poll, m.sticker, m.once, b.name, b.type, b.size
       FROM messages m LEFT JOIN blobs b ON b.id = m.blob_id WHERE m.from_uid = ? AND m.deleted = 0 AND m.seq > ? ORDER BY m.seq LIMIT 2000`, uid, after,
    ).map((m) => {
      const o = { id: m.id, conversation: m.chat_id, le: new Date(m.at).toISOString(), texte: m.text };
      if (m.edited_at) o.modifie_le = new Date(m.edited_at).toISOString();
      if (m.once) o.photo_a_voir_une_fois = true;
      else if (m.blob_id && m.name != null) o.fichier = { adresse: `/api/blob/${m.chat_id}/${m.blob_id}`, nom: m.name, type: m.type, taille: m.size };
      for (const k of ['gif', 'poll', 'sticker']) if (m[k]) { try { o[k === 'poll' ? 'sondage' : k] = JSON.parse(m[k]); } catch {} }
      return { seq: m.seq, o };
    });
  }
  // Corriger mon email. La clé du mot de passe dépend de l'email : le navigateur envoie l'ancienne et la nouvelle.
  async changeEmail(uid, sid, { email, key, newEmail, newKey }) {
    email = String(email || '').trim().toLowerCase();
    newEmail = String(newEmail || '').trim().toLowerCase();
    if (!this.hit(`change-email:${uid}`, 5, HOUR)) return { error: 'too-many' };
    if (!EMAIL_RE.test(newEmail) || newEmail.length > 254) return { error: 'invalid-email' };
    if (!KEY_RE.test(String(key)) || !KEY_RE.test(String(newKey))) return { error: 'bad-credentials' };
    // Le rôle d'admin est attaché à l'email : on ne peut ni le quitter ni le prendre ici
    if (this.adminEmails().includes(email)) return { error: 'admin-email' };
    const u = this.one('SELECT pw_salt FROM users WHERE uid = ?', uid);
    if (!u) return { error: 'logged-out' };
    const hash = await pwHash(u.pw_salt, key);
    const salt = randomId(16);
    const newHash = await pwHash(salt, newKey);
    // À partir d'ici, plus d'attente : on relit le compte
    const now = this.one('SELECT email, pw_hash FROM users WHERE uid = ?', uid);
    if (!now || now.email !== email || !sameString(hash, now.pw_hash)) return { error: 'bad-credentials' };
    if (this.adminEmails().includes(newEmail) || this.one('SELECT 1 AS x FROM users WHERE email = ? AND uid != ?', newEmail, uid)) return { error: 'email-used' };
    this.sql.exec('UPDATE users SET email = ?, pw_salt = ?, pw_hash = ? WHERE uid = ?', newEmail, salt, newHash, uid);
    this.sql.exec('DELETE FROM resets WHERE uid = ?', uid);
    // Les autres appareils sont déconnectés
    this.sql.exec('DELETE FROM sessions WHERE uid = ? AND sid != ?', uid, sid);
    this.sql.exec('DELETE FROM push_subs WHERE uid = ? AND sid != ?', uid, sid);
    for (const ws of this.ctx.getWebSockets(uid)) {
      if (ws.deserializeAttachment()?.sid !== sid) { try { ws.close(4001, 'logged-out'); } catch {} }
    }
    this.tellPro('signOut', { uid, keepSid: sid });
    return { email: newEmail };
  }
  adminUids() {
    const emails = this.adminEmails();
    if (!emails.length) return [];
    return this.all(`SELECT uid FROM users WHERE email IN (${emails.map(() => '?').join(',')})`, ...emails).map((r) => r.uid);
  }
  // Nombre de messages signalés pas encore traités (pour la pastille de l'admin)
  pendingReports() {
    return this.one('SELECT COUNT(DISTINCT msg_id) AS n FROM reports WHERE done = 0')?.n || 0;
  }
  sendReportCount() {
    this.sendTo(this.adminUids(), { t: 'reports', count: this.pendingReports() });
  }
  // Les messages autour d'un message signalé (10 avant, 10 après), en texte seulement :
  // c'est la personne qui signale (membre de la conversation) qui choisit de les montrer à l'admin.
  // Pas les messages qu'elle a cachés "pour moi", ni les photos (juste « 📷 Photo »).
  reportContext(chatId, seq, reporter, before = 10, after = 10) {
    const pick = (where, order, n) => this.all(
      `SELECT m.id, m.from_uid, m.text, m.at, m.blob_id, m.gif, m.sticker, m.poll, m.game, m.once, b.kind, u.username
       FROM messages m LEFT JOIN blobs b ON b.id = m.blob_id LEFT JOIN users u ON u.uid = m.from_uid
       WHERE m.chat_id = ? AND ${where} AND m.deleted = 0
         AND m.id NOT IN (SELECT msg_id FROM hidden WHERE uid = ?)
       ORDER BY m.seq ${order} LIMIT ${n}`, chatId, seq, reporter,
    );
    const rows = [...pick('m.seq < ?', 'DESC', before).reverse(), ...pick('m.seq >= ?', 'ASC', after + 1)]; // after + 1 : le message signalé lui-même, puis ceux d'après
    return rows.map((m) => {
      let t = m.text || '';
      if (m.once) t = '📷 Photo à voir une fois';
      else if (m.blob_id) t = `${m.kind === 'image' ? '📷 Photo' : m.kind === 'voice' ? '🎤 Message vocal' : '📎 Fichier'}${t ? ' · ' + t : ''}`;
      else if (m.gif) t = `GIF${t ? ' · ' + t : ''}`;
      else if (m.sticker) t = 'Sticker';
      else if (m.game) t = '🎲 Mini-jeu';
      else if (m.poll) t = `📊 Sondage${t ? ' · ' + t : ''}`;
      return { id: m.id, who: m.username || '?', text: t.slice(0, 500), at: m.at, media: !!m.blob_id };
    });
  }
  // Ranger un signalement et prévenir l'admin (pour Papote et pour Papote Pro)
  fileReport({ msgId, uid, chatId, author, reason, note, snapshot, context }) {
    const wasLimited = this.isLimited(author);
    const again = !!this.one('SELECT 1 AS x FROM reports WHERE msg_id = ? AND reporter = ? AND done = 0', msgId, uid);
    this.sql.exec(
      `INSERT OR REPLACE INTO reports (msg_id, reporter, chat_id, author, reason, note, snapshot, at, done, author_name, context)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, 0, ?, ?)`,
      msgId, uid, chatId, author, reason, String(note || '').trim().slice(0, 300), snapshot.trim().slice(0, 1000), Date.now(),
      this.one('SELECT username FROM users WHERE uid = ?', author)?.username || '?',
      JSON.stringify(context),
    );
    this.sendReportCount();
    // L'admin est prévenu sur son téléphone (sans le texte du message ni les pseudos)
    this.notify(this.adminUids().filter((a) => a !== uid), {
      title: URGENT_REASONS.includes(reason) ? '🚨 Signalement grave' : '🚩 Nouveau signalement',
      body: 'Ouvre le tableau de bord admin.', tag: 'reports',
    });
    if (!again) this.addNotice(uid, 'ack', `Ton signalement est bien reçu (raison : ${DECISIONS[reason]}). Une vraie personne va le lire, et tu auras la réponse ici.`);
    if (!wasLimited && this.isLimited(author)) {
      this.addNotice(author, 'sanction', 'Plusieurs personnes ont signalé tes messages. En attendant que l’admin vérifie (30 jours maximum), tu ne peux plus envoyer de demandes d’ami. C’est automatique ; tu peux encore écrire à tes amis.');
    }
    return { admins: this.adminNames().length > 0 };
  }
  // Garder la photo ou le fichier d'un message comme preuve pendant 1 an (caché, même pour l'admin)
  keepEvidence(r, reportId = r.id) {
    if (r.blob_id) this.sql.exec('INSERT OR IGNORE INTO evidence (blob_id, chat_id, msg_id, at, report_id) VALUES (?, ?, ?, ?, ?)', r.blob_id, r.chat_id, r.id, Date.now(), reportId);
  }
  // Supprimer un compte pour toujours (par l'admin) : le compte, ses conversations seul à seul,
  // ses messages dans les groupes, sa photo, ses stickers. Les signalements et les preuves restent.
  async deleteAccount(u) {
    const uid = u.uid;
    for (const ws of this.ctx.getWebSockets(uid)) { try { ws.close(4004, 'deleted'); } catch {} }
    for (const c of this.all('SELECT c.id, c.is_group FROM chats c JOIN members m ON m.chat_id = c.id WHERE m.uid = ?', uid)) {
      if (!c.is_group || this.memberUids(c.id).length <= 1) { this.deleteChat(c.id); continue; }
      // Groupe : ses messages disparaissent, puis il sort du groupe
      for (const r of this.all('SELECT id, chat_id, blob_id FROM messages WHERE chat_id = ? AND from_uid = ?', c.id, uid)) {
        this.wipeMessage(r);
      }
      this.sql.exec('DELETE FROM members WHERE chat_id = ? AND uid = ?', c.id, uid);
      this.refreshLast(c.id);
      this.pushChat(c.id);
    }
    this.dropInvites('uid = ? OR by_uid = ?', uid, uid);
    const walls = Object.keys(this.wallsOf(uid));
    const stickers = this.all('SELECT id FROM stickers WHERE uid = ?', uid).map((r) => r.id);
    for (const t of ['sessions', 'push_subs', 'scheduled', 'stars', 'hidden', 'stickers', 'reactions', 'votes', 'views', 'resets', 'notices', 'contacts', 'purchases']) {
      this.sql.exec(`DELETE FROM ${t} WHERE uid = ?`, uid);
    }
    this.sql.exec('DELETE FROM blocks WHERE uid = ? OR other = ?', uid, uid);
    this.sql.exec('DELETE FROM talk WHERE uid = ? OR other = ?', uid, uid);
    // Un invité déjà récompensé reste compté, sans dire qui c'était : sinon, supprimer un faux compte
    // permettrait de dépasser le maximum du mois
    this.sql.exec('DELETE FROM referrals WHERE by_uid = ? OR (uid = ? AND paid = 0)', uid, uid);
    this.sql.exec('UPDATE referrals SET uid = ? WHERE uid = ?', `supprime_${randomId(20)}`, uid);
    this.sql.exec('DELETE FROM users WHERE uid = ?', uid);
    this.sendAll({ t: 'personGone', uid });
    const store = (name) => this.env.BLOBS.getByName(name);
    await Promise.all([
      this.pro().forget(uid), // son profil et ses messages dans Papote Pro
      store('avatars').del(uid),
      ...walls.map((chatId) => store('walls').del(`${uid}_${chatId}`)),
      ...stickers.map((id) => store('stickers').del(id)),
    ]).catch((err) => console.error('delete account', err));
  }
  // Supprimer MON compte (droit à l'effacement) : il faut redonner son email et son mot de passe,
  // pour qu'un ami qui emprunte le téléphone ne puisse pas le faire à ta place.
  async deleteSelf(uid, { email, key }) {
    email = String(email || '').trim().toLowerCase();
    if (!this.hit(`delete-self:${uid}`, 5, 15 * MIN)) return { error: 'too-many' };
    if (!KEY_RE.test(String(key))) return { error: 'bad-credentials' };
    const u = this.one('SELECT uid, username, email, pw_salt, pw_hash FROM users WHERE uid = ? AND banned_at IS NULL', uid);
    if (!u) return { error: 'logged-out' };
    const hash = await pwHash(u.pw_salt, key);
    // Pendant le hachage, le mot de passe a pu changer : on relit le compte juste après
    const now = this.one('SELECT pw_hash FROM users WHERE uid = ?', uid);
    if (!now || u.email !== email || !sameString(hash, now.pw_hash)) return { error: 'bad-credentials' };
    await this.deleteAccount(u);
    return { ok: true };
  }
  bannedList() {
    return this.all('SELECT uid, username, banned_at AS at FROM users WHERE banned_at IS NOT NULL ORDER BY banned_at DESC LIMIT 200');
  }
  adminNames() {
    const emails = this.adminEmails();
    if (!emails.length) return [];
    return this.all(`SELECT username FROM users WHERE email IN (${emails.map(() => '?').join(',')})`, ...emails).map((r) => r.username);
  }

  async forgot({ email, ip, origin }) {
    if (!this.env.EMAIL || !this.env.MAIL_FROM) {
      const admins = this.adminNames();
      return admins.length ? { askAdmin: admins } : { error: 'no-email' };
    }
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

  // Le lien est ouvert : à quel compte est-il ? (celui qui a le lien peut déjà changer le mot de passe,
  // donc on peut lui dire l'email et le pseudo : pas besoin de s'en souvenir)
  async resetInfo({ token }) {
    if (typeof token !== 'string' || !/^[A-Za-z0-9]{32}$/.test(token)) return { error: 'bad-reset' };
    const r = this.one('SELECT uid, exp FROM resets WHERE token_hash = ?', await sha256(token));
    if (!r || r.exp < Date.now()) return { error: 'bad-reset' };
    const u = this.one('SELECT email, username FROM users WHERE uid = ?', r.uid);
    return u ? { email: u.email, username: u.username } : { error: 'bad-reset' };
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
    return this.setPassword(u, salt, pw);
  }

  // Nouveau mot de passe : déconnecté partout (au cas où quelqu'un d'autre utilisait le compte)
  async setPassword(u, salt, pw) {
    this.sql.exec('UPDATE users SET pw_salt = ?, pw_hash = ? WHERE uid = ?', salt, pw, u.uid);
    this.sql.exec('DELETE FROM resets WHERE uid = ?', u.uid);
    this.sql.exec('DELETE FROM sessions WHERE uid = ?', u.uid);
    this.sql.exec('DELETE FROM push_subs WHERE uid = ?', u.uid);
    for (const ws of this.ctx.getWebSockets(u.uid)) { try { ws.close(4001, 'logged-out'); } catch {} }
    this.tellPro('signOut', { uid: u.uid });
    return { uid: u.uid, username: u.username, ...(await this.newSession(u.uid)) };
  }

  // ---------- Photo de profil ----------
  setAvatar(uid) {
    const ver = randomId(8);
    this.sql.exec('UPDATE users SET avatar = ? WHERE uid = ?', ver, uid);
    this.sendPerson(uid);
    this.tellPro('setAvatar', uid, ver);
    return { avatar: ver };
  }
  // Photo ou humeur changée : seuls ceux qui me connaissent déjà sont prévenus
  sendPerson(uid) {
    const u = this.one('SELECT uid, username, avatar, status, worn FROM users WHERE uid = ?', uid);
    if (u) this.sendTo([uid, ...this.knowers(uid), ...this.adminUids()], { t: 'person', person: withWorn(u) });
  }
  // Ceux qui me connaissent : on a une conversation ensemble (même une demande d'ami ou un groupe),
  // ou ils m'ont bloqué (pour pouvoir me débloquer)
  knowers(uid) {
    return this.all(
      `SELECT m2.uid AS uid FROM members m1 JOIN members m2 ON m2.chat_id = m1.chat_id
       WHERE m1.uid = ? AND m2.uid != ?
       UNION SELECT uid FROM blocks WHERE other = ?`, uid, uid, uid,
    ).map((r) => r.uid);
  }
  // Les comptes que JE connais (pas tous les inscrits : on trouve les autres en cherchant leur pseudo)
  knownPeople(uid) {
    return this.all(
      `SELECT uid, username, avatar, status, worn FROM users
       WHERE uid != ? AND banned_at IS NULL AND (
         uid IN (SELECT m2.uid FROM members m1 JOIN members m2 ON m2.chat_id = m1.chat_id WHERE m1.uid = ?)
         OR uid IN (SELECT other FROM blocks WHERE uid = ?))
       ORDER BY username_lower`, uid, uid, uid,
    ).map(withWorn);
  }
  // Nouvelle conversation (demande d'ami, groupe) : chacun reçoit la photo et l'humeur des autres
  introduce(chatId) {
    const rows = this.all(
      `SELECT u.uid, u.username, u.avatar, u.status, u.worn FROM members m JOIN users u ON u.uid = m.uid
       WHERE m.chat_id = ? AND u.banned_at IS NULL`, chatId,
    ).map(withWorn);
    for (const p of rows) this.sendTo(rows.filter((r) => r.uid !== p.uid).map((r) => r.uid), { t: 'person', person: p });
  }

  // Notification d'un nouveau message (sauf conversations en silencieux, sauf si on est mentionné)
  notifyMessage(uid, c, members, text, last, media) {
    const sender = this.one('SELECT username FROM users WHERE uid = ?', uid)?.username || '?';
    const preview = media && text ? `${last} · ${cut(text, 80)}` : last;
    const others = members.filter((u) => u !== uid);
    if (!others.length) return;
    // @pseudo (ou @tous) dans un groupe
    const mentioned = new Set();
    if (c.is_group && text.includes('@')) {
      const names = [...text.matchAll(/@([A-Za-z0-9_.]{3,20})/g)].map((m) => m[1].toLowerCase().replace(/\.+$/, ''));
      const all = /@(tous|all|everyone)\b/i.test(text);
      for (const u of this.all(`SELECT uid, username_lower FROM users WHERE uid IN (${others.map(() => '?').join(',')})`, ...others)) {
        if (all || names.includes(u.username_lower)) mentioned.add(u.uid);
      }
    }
    const normal = others.filter((u) => !mentioned.has(u) && !this.mutedOf(u).includes(c.id));
    if (normal.length) {
      this.notify(normal, c.is_group
        ? { title: c.title || 'Groupe', body: `${sender} : ${preview}`, chatId: c.id, tag: c.id }
        : { title: sender, body: preview, chatId: c.id, tag: c.id });
    }
    if (mentioned.size) {
      this.notify([...mentioned], { title: `${sender} t'a mentionné dans ${c.title || 'un groupe'}`, body: preview, chatId: c.id, tag: c.id });
    }
  }

  // ---------- Bloquer / silencieux / fonds perso ----------
  isBlocked(a, b) {
    return !!this.one('SELECT 1 AS x FROM blocks WHERE (uid = ? AND other = ?) OR (uid = ? AND other = ?)', a, b, b, a);
  }
  blocksOf(uid) { return this.all('SELECT other FROM blocks WHERE uid = ?', uid).map((r) => r.other); }
  jsonList(uid, col) {
    const row = this.one(`SELECT ${col} AS v FROM users WHERE uid = ?`, uid);
    try { const p = JSON.parse(row?.v || '[]'); return Array.isArray(p) ? p : []; } catch { return []; }
  }
  mutedOf(uid) { return this.jsonList(uid, 'muted'); }
  wallsOf(uid) {
    const row = this.one('SELECT walls FROM users WHERE uid = ?', uid);
    try { const w = JSON.parse(row?.walls || '{}'); return w && typeof w === 'object' && !Array.isArray(w) ? w : {}; } catch { return {}; }
  }
  setChatWall(uid, chatId, ver) {
    if (!this.isMember(chatId, uid)) return { error: 'refused' };
    const walls = this.wallsOf(uid);
    for (const id of Object.keys(walls)) if (!this.isMember(id, uid)) delete walls[id];
    if (ver) walls[chatId] = ver; else delete walls[chatId];
    must(Object.keys(walls).length <= 50, 'too-many');
    this.sql.exec('UPDATE users SET walls = ? WHERE uid = ?', JSON.stringify(walls), uid);
    this.sendTo([uid], { t: 'walls', walls });
    return { walls };
  }
  canSetWall(uid, chatId) { return this.isMember(chatId, uid); }

  // ---------- Stickers ----------
  addSticker(uid, { type, w, h }) {
    if (!['image/png', 'image/webp', 'image/gif', 'image/jpeg'].includes(type)) return { error: 'invalid' };
    if (!Number.isInteger(w) || !Number.isInteger(h) || w < 1 || h < 1 || w > 1024 || h > 1024) return { error: 'invalid' };
    const n = this.one('SELECT COUNT(*) AS n FROM stickers WHERE uid = ? AND removed = 0', uid).n;
    if (n >= 60) return { error: 'too-many-stickers' };
    if (!this.hit(`sticker:${uid}`, 100, DAY)) return { error: 'too-many' };
    const id = randomId(24);
    this.sql.exec('INSERT INTO stickers (id, uid, type, w, h, at) VALUES (?, ?, ?, ?, ?, ?)', id, uid, type, w, h, Date.now());
    const stickers = this.stickersOf(uid);
    this.sendTo([uid], { t: 'stickers', stickers });
    return { id, stickers };
  }
  stickersOf(uid) {
    return this.all('SELECT id, w, h FROM stickers WHERE uid = ? AND removed = 0 ORDER BY at DESC', uid);
  }

  // ---------- Points et boutique (prix et règles : public/boutique.js) ----------
  // À appeler quand un message vient d'être enregistré : 1 point tous les 3 messages, et un bonus tous
  // les 50 messages envoyés à un même ami. Seul dans un groupe, rien ne compte. Le spam non plus.
  // row : le message (avec msgSelect)
  earnPoints(uid, chatId, row) {
    const others = this.memberUids(chatId).filter((o) => o !== uid);
    if (!others.length) return;
    const before = this.all(this.msgSelect('m.chat_id = ? AND m.seq < ? AND m.at > ? ORDER BY m.seq DESC LIMIT 100'), chatId, row.seq, row.at - SPAM.within)
      .filter((m) => m.from_uid === uid && !m.deleted).slice(0, SPAM.among);
    const spam = spamKind(row, before);
    if (spam) { this.sendTo([uid], { t: 'spam', kind: spam, chatId }); return; }
    const { sent } = this.one('UPDATE users SET sent = sent + 1 WHERE uid = ? RETURNING sent', uid);
    this.countReferral(uid);
    let gain = sent % POINTS.every === 0 ? 1 : 0;
    if (!this.chatRow(chatId).is_group) {
      const { n } = this.one('INSERT INTO talk (uid, other, n) VALUES (?, ?, 1) ON CONFLICT (uid, other) DO UPDATE SET n = n + 1 RETURNING n', uid, others[0]);
      if (n % POINTS.bonusEvery === 0) gain += POINTS.bonus;
    }
    if (!gain) return;
    this.sql.exec('UPDATE users SET points = points + ? WHERE uid = ?', gain, uid);
    this.sendTo([uid], { t: 'points', points: this.pointsOf(uid), gain, chatId });
  }

  // ---------- Inviter quelqu'un sur Papote (règles : INVITE dans public/boutique.js) ----------
  inviter(code) {
    if (!INVITE_RE.test(String(code))) return null;
    return this.one('SELECT uid, username FROM users WHERE invite_code = ? AND banned_at IS NULL', code);
  }
  // Le lien est ouvert : qui invite ? (celui qui a le lien ne voit que le pseudo)
  inviteInfo({ code }) {
    const by = this.inviter(code);
    return by ? { username: by.username } : { error: 'not-found' };
  }
  // Un nouveau compte vient d'être créé avec le lien de « by » : ses points, et la demande d'ami déjà prête.
  // Donne true si la demande d'ami est partie.
  welcomeInvited(uid, by) {
    this.sql.exec('INSERT INTO referrals (uid, by_uid, at) VALUES (?, ?, ?)', uid, by.uid, Date.now());
    this.sql.exec('UPDATE users SET points = points + ? WHERE uid = ?', INVITE.welcome, uid);
    try { OPS.request.call(this, by.uid, { to: uid }); return true; } catch (err) {
      if (err instanceof Refuse) return false; // celui qui invite a été signalé, ou a fait trop de demandes
      throw err;
    }
  }
  // Un message qui compte vient d'être envoyé : si c'est un invité, on avance. Quand il a assez discuté,
  // celui qui l'a invité gagne ses points, une seule fois.
  // Les jours sont ceux de Paris pour tout le monde : changer l'heure de son appareil ne sert à rien.
  countReferral(uid) {
    const r = this.one('SELECT by_uid, n, days, last_day FROM referrals WHERE uid = ? AND done_at IS NULL', uid);
    if (!r) return;
    const now = Date.now();
    const today = dayOf(HOME_TZ, now);
    const n = r.n + 1;
    const days = r.days + (r.last_day === today ? 0 : 1);
    this.sql.exec('UPDATE referrals SET n = ?, days = ?, last_day = ? WHERE uid = ?', n, days, today, uid);
    if (n < INVITE.messages || days < INVITE.days) return;
    const ok = this.paidThisMonth(r.by_uid, now) < INVITE.perMonth
      && !!this.one('SELECT 1 AS x FROM users WHERE uid = ? AND banned_at IS NULL', r.by_uid);
    this.sql.exec('UPDATE referrals SET done_at = ?, paid = ? WHERE uid = ?', now, ok ? INVITE.points : 0, uid);
    if (!ok) return;
    this.sql.exec('UPDATE users SET points = points + ? WHERE uid = ?', INVITE.points, r.by_uid);
    try {
      this.sendTo([r.by_uid], { t: 'points', points: this.pointsOf(r.by_uid), gain: INVITE.points, chatId: '' }); // '' : pas gagnés dans une conversation
      this.teamSay(r.by_uid, invitedText(this.one('SELECT username FROM users WHERE uid = ?', uid).username));
    } catch (err) { console.error('invitation', err); } // le message de l'invité, lui, doit partir
  }
  paidThisMonth(uid, now) {
    return this.one('SELECT COUNT(*) AS n FROM referrals WHERE by_uid = ? AND paid > 0 AND done_at >= ?', uid, monthStart(HOME_TZ, now)).n;
  }

  pointsOf(uid) { return this.one('SELECT points FROM users WHERE uid = ?', uid)?.points || 0; }
  owns(uid, item) { return !!this.one('SELECT 1 AS x FROM purchases WHERE uid = ? AND item = ?', uid, item); }
  shopOf(uid) {
    return {
      points: this.pointsOf(uid),
      owned: this.all('SELECT item FROM purchases WHERE uid = ? ORDER BY at', uid).map((r) => r.item),
      worn: readWorn(this.one('SELECT worn FROM users WHERE uid = ?', uid)?.worn),
      wheel: this.wheelOf(uid),
    };
  }
  // La roue : combien de tickets je peux encore acheter aujourd'hui, et mes tours gratuits
  wheelOf(uid) {
    const u = this.one('SELECT wheel_day, wheel_n, wheel_free FROM users WHERE uid = ?', uid);
    const n = u?.wheel_day === dayOf(HOME_TZ, Date.now()) ? u.wheel_n : 0;
    return { left: Math.max(0, WHEEL.perDay - n), free: u?.wheel_free || 0 };
  }

  // ---------- Messages enregistrés (⭐) ----------
  starsOf(uid) {
    return this.all('SELECT msg_id FROM stars WHERE uid = ? ORDER BY at DESC LIMIT 500', uid).map((r) => r.msg_id);
  }
  unstarEverywhere(msgId) {
    const who = this.all('SELECT uid FROM stars WHERE msg_id = ?', msgId).map((r) => r.uid);
    if (!who.length) return;
    this.sql.exec('DELETE FROM stars WHERE msg_id = ?', msgId);
    for (const u of who) this.sendTo([u], { t: 'stars', stars: this.starsOf(u) });
  }

  // ---------- Message épinglé en haut d'une conversation ----------
  unpinIf(chatId, msgId) {
    const c = this.chatRow(chatId);
    if (!c?.pinned_msg) return false;
    try { if (JSON.parse(c.pinned_msg).id !== msgId) return false; } catch {}
    this.sql.exec('UPDATE chats SET pinned_msg = NULL WHERE id = ?', chatId);
    return true;
  }
  // Petit résumé d'un message ("📷 Photo · coucou")
  snippetOf(r) {
    const label = this.labelOf(r);
    const raw = label ? label + (r.text && !r.once ? ' · ' + r.text : '') : r.text;
    return cut(raw.replace(/\s+/g, ' ').trim(), 120);
  }

  // ---------- Surnoms (seulement pour moi) et conversations archivées ----------
  nicksOf(uid) {
    const row = this.one('SELECT nicks FROM users WHERE uid = ?', uid);
    try { const n = JSON.parse(row?.nicks || '{}'); return n && typeof n === 'object' && !Array.isArray(n) ? n : {}; } catch { return {}; }
  }
  archivedOf(uid) { return this.jsonList(uid, 'archived'); }

  // Avant de montrer une photo/un fichier : faut être dans la conversation.
  // Photo "à voir une fois" : chaque personne ne peut l'ouvrir qu'une fois (pas celui qui l'a envoyée).
  blobAccess(uid, chatId, blobId, sid) {
    if (!this.sessionOk(uid, sid)) return { ok: false, out: true };
    if (!this.isMember(chatId, uid)) return { ok: false };
    const m = this.one('SELECT id, from_uid, once FROM messages WHERE blob_id = ? AND chat_id = ?', blobId, chatId);
    // Effacée (même si elle est gardée comme preuve) : plus personne ne peut la voir
    if (!m || !m.once) return { ok: !!this.one('SELECT 1 AS x FROM blobs WHERE id = ? AND chat_id = ?', blobId, chatId) };
    if (m.from_uid === uid) return { ok: false, gone: true };
    if (this.one('SELECT 1 AS x FROM views WHERE msg_id = ? AND uid = ?', m.id, uid)) return { ok: false, gone: true };
    this.sql.exec('INSERT INTO views (msg_id, uid) VALUES (?, ?)', m.id, uid);
    this.sendUpdates(chatId, m.id);
    // Tout le monde l'a vue : on l'efface pour de bon
    const others = this.memberUids(chatId).filter((u) => u !== m.from_uid);
    const seen = this.all('SELECT uid FROM views WHERE msg_id = ?', m.id).map((r) => r.uid);
    const last = others.every((u) => seen.includes(u));
    // Tout le monde l'a vue : plus personne ne peut la revoir, mais on la garde encore 7 jours
    // (cachée) au cas où quelqu'un la signale (chantage, photo intime…)
    if (last) {
      this.sql.exec('DELETE FROM blobs WHERE id = ?', blobId);
      this.sql.exec('INSERT OR IGNORE INTO once_purge (blob_id, chat_id, at) VALUES (?, ?, ?)', blobId, chatId, Date.now());
      this.scheduleExpiry();
    }
    return { ok: true, once: true };
  }

  // ---------- Messages éphémères : on efface ceux qui ont expiré ----------
  // (le même réveil sert aussi aux messages programmés)
  scheduleExpiry() {
    const a = this.one('SELECT MIN(expires_at) AS t FROM messages WHERE expires_at IS NOT NULL')?.t;
    const b = this.one('SELECT MIN(at) AS t FROM scheduled')?.t;
    const o = this.one('SELECT MIN(at) AS t FROM once_purge')?.t;
    const w = this.wishes(Date.now()).map((x) => x.at);
    const next = [a, b, o != null ? o + KEEP_ONCE : null, ...w]
      .filter(Boolean).reduce((x, y) => Math.min(x, y), Date.now() + DAY); // au moins un réveil par jour, pour le ménage
    this.ctx.storage.getAlarm().then((cur) => {
      if (!cur || cur > next) return this.ctx.storage.setAlarm(Math.max(next, Date.now() + 1000));
    }).catch((err) => console.error('alarm', err));
  }
  async alarm() {
    const now = Date.now();
    const rows = this.all('SELECT id, chat_id, blob_id FROM messages WHERE expires_at IS NOT NULL AND expires_at <= ? LIMIT 500', now);
    const chats = new Set();
    for (const r of rows) {
      this.wipeMessage(r);
      chats.add(r.chat_id);
      this.sendTo(this.memberUids(r.chat_id), { t: 'msgGone', chatId: r.chat_id, id: r.id });
    }
    for (const id of chats) { this.refreshLast(id); this.pushChat(id); }
    // Les messages programmés d'abord ; s'il y en avait, les vœux partent au réveil suivant, 1 seconde après
    // (sinon toutes ces notifications d'un coup dépasseraient la limite de Cloudflare)
    if (!this.sendScheduled(now)) this.sendWishes(now);
    this.purgeOld(now);
    this.scheduleExpiry();
  }

  // ---------- Messages programmés : c'est l'heure, on les envoie ----------
  sendScheduled(now) {
    const due = this.all('SELECT * FROM scheduled WHERE at <= ? ORDER BY at LIMIT 100', now);
    const owners = new Set();
    for (const s of due) {
      this.sql.exec('DELETE FROM scheduled WHERE id = ?', s.id);
      owners.add(s.uid);
      try {
        OPS.send.call(this, s.uid, { chatId: s.chat_id, mid: randomId(20), text: s.text });
      } catch (err) {
        // Plus ami, bloqué, groupe quitté... : le message n'est pas envoyé
        if (!(err instanceof Refuse)) console.error('scheduled', err);
      }
    }
    for (const uid of owners) this.sendTo([uid], { t: 'scheduled', list: this.scheduledOf(uid) });
    return due.length;
  }
  scheduledOf(uid) {
    return this.all('SELECT id, chat_id AS chatId, text, at FROM scheduled WHERE uid = ? ORDER BY at', uid);
  }

  // ---------- Team Papote : le compte officiel (equipe.js) ----------
  isTeamChat(c) { return c?.requested_by === TEAM.uid; }
  // Le fuseau horaire de quelqu'un, pour lui écrire à minuit chez lui.
  // sure : son appareil l'a dit. Sinon on le devine avec sa connexion internet, seulement si on ne sait rien.
  setTz(uid, tz, sure = false) {
    if (!goodTz(tz)) return;
    const had = this.one('SELECT tz FROM users WHERE uid = ?', uid)?.tz;
    if (had === tz || (had && !sure)) return;
    this.sql.exec('UPDATE users SET tz = ? WHERE uid = ?', tz, uid);
    this.scheduleExpiry();
  }
  // Les fuseaux où quelqu'un attend encore ses vœux : [{ tz, year, at }]
  wishes(now) {
    return this.all(
      'SELECT COALESCE(tz, ?) AS tz, MIN(wished) AS wished FROM users WHERE uid != ? AND banned_at IS NULL GROUP BY 1', HOME_TZ, TEAM.uid,
    ).map((r) => ({ ...r, ...newYear(r.tz, now) })).filter((r) => r.wished < r.year);
  }
  // C'est minuit quelque part : bonne année à chacun, avec quelques points offerts, une seule fois
  sendWishes(now) {
    let pushes = 0;
    for (const w of this.wishes(now)) {
      if (w.at > now) continue;
      const waiting = this.all(
        `SELECT uid, (SELECT COUNT(*) FROM push_subs p WHERE p.uid = users.uid) AS devices FROM users
         WHERE uid != ? AND banned_at IS NULL AND wished < ? AND COALESCE(tz, ?) = ?`, TEAM.uid, w.year, HOME_TZ, w.tz,
      );
      for (const { uid, devices } of waiting) {
        if (pushes && pushes + devices > PUSH_BATCH) return; // la suite dans 1 seconde (scheduleExpiry)
        pushes += devices;
        // D'abord, et d'un seul coup : jamais deux fois les vœux, ni les points
        this.sql.exec('UPDATE users SET wished = ?, points = points + ? WHERE uid = ?', w.year, POINTS.newYear, uid);
        try {
          this.sendTo([uid], { t: 'points', points: this.pointsOf(uid), gain: POINTS.newYear, chatId: '' }); // '' : pas gagnés dans une conversation
          this.teamSay(uid, wishText(w.year), partyTag(w.year));
        } catch (err) { console.error('voeux', err); }
      }
    }
  }
  // Un message de Team Papote à une personne
  teamSay(uid, text, party = null) {
    const id = [uid, TEAM.uid].sort().join('_');
    if (!this.chatRow(id)) {
      const t = Date.now() - 1;
      this.sql.exec('INSERT INTO chats (id, is_group, requested_by, accepted, created_at, last_at) VALUES (?, 0, ?, 1, ?, ?)', id, TEAM.uid, t, t);
      this.sql.exec('INSERT INTO members (chat_id, uid) VALUES (?, ?), (?, ?)', id, uid, id, TEAM.uid);
      this.introduce(id);
      this.pushChat(id); // vide d'abord : l'appli ne sonne que pour une conversation qu'elle connaît déjà
    }
    const mid = randomId(20);
    const now = Date.now();
    const last = text.split('\n')[0];
    this.sql.exec('INSERT INTO messages (id, chat_id, from_uid, text, at, party) VALUES (?, ?, ?, ?, ?, ?)', mid, id, TEAM.uid, text, now, party);
    this.sql.exec('UPDATE chats SET last_at = ?, last_text = ?, last_from = ? WHERE id = ?', now, last, TEAM.uid, id);
    this.sendTo([uid], { t: 'msg', chatId: id, msg: this.msgById(mid) });
    this.pushChat(id);
    this.notifyMessage(TEAM.uid, this.chatRow(id), [TEAM.uid, uid], text, last, false);
  }

  // Efface vraiment un message (et sa photo)
  wipeMessage(r) {
    this.sql.exec('DELETE FROM reactions WHERE msg_id = ?', r.id);
    this.sql.exec('DELETE FROM votes WHERE msg_id = ?', r.id);
    this.sql.exec('DELETE FROM views WHERE msg_id = ?', r.id);
    this.sql.exec('DELETE FROM hidden WHERE msg_id = ?', r.id);
    this.unstarEverywhere(r.id);
    this.unpinIf(r.chat_id, r.id);
    this.sql.exec('DELETE FROM messages WHERE id = ?', r.id);
    this.sql.exec(`UPDATE messages SET reply_text = '⏱️ Message disparu' WHERE reply_id = ? AND chat_id = ?`, r.id, r.chat_id);
    if (r.blob_id) this.dropBlob(r.chat_id, r.blob_id);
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
    const ban = this.one('SELECT ban_reason FROM users WHERE uid = ? AND banned_at IS NOT NULL', uid);
    if (ban) return { error: 'banned', reason: ban.ban_reason || null };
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

  async signup({ email, username, key, rules, invite, ip }) {
    email = String(email || '').trim().toLowerCase();
    username = String(username || '').trim();
    if (rules !== true) return { error: 'rules' }; // il faut accepter les règles de Papote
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
    if (/^team[._]*papote/i.test(username)) return { error: 'username-taken' }; // personne ne se fait passer pour Team Papote
    const uid = randomId(20);
    this.sql.exec(
      'INSERT INTO users (uid, email, username, username_lower, pw_salt, pw_hash, created_at, rules_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?)',
      uid, email, username, username.toLowerCase(), salt, hash, Date.now(), Date.now(),
    );
    this.sendTo(this.adminUids(), { t: 'person', person: { uid, username, avatar: null } });
    const by = this.inviter(invite); // un lien qui ne marche plus n'empêche pas de s'inscrire
    const asked = !!by && this.welcomeInvited(uid, by);
    this.teamSay(uid, welcomeText(username, by?.username, asked));
    return { uid, username, ...(await this.newSession(uid)) };
  }

  async login({ email, key, ip }) {
    email = String(email || '').trim().toLowerCase();
    if (!KEY_RE.test(String(key))) return { error: 'bad-credentials' };
    const u = this.one('SELECT uid, username, pw_salt, pw_hash FROM users WHERE email = ?', email);
    const hash = await pwHash(u ? u.pw_salt : 'personne', key);
    if (!u || !sameString(hash, u.pw_hash)) return { error: 'bad-credentials' };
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
    const existing = this.one('SELECT uid, username, pw_hash FROM users WHERE email = ?', email);
    if (existing) {
      // Compte recopié de l'ancienne version, sans mot de passe pour l'instant : on lui donne celui-ci
      if (existing.pw_hash === '') {
        this.sql.exec('UPDATE users SET pw_salt = ?, pw_hash = ? WHERE uid = ?', salt, hash, existing.uid);
        return { uid: existing.uid, username: existing.username, ...(await this.newSession(existing.uid)) };
      }
      // Déjà un compte ici avec cet email (et un autre mot de passe) : on ne touche à rien
      return { error: 'bad-credentials' };
    }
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
    this.sendTo(this.adminUids(), { t: 'person', person: { uid, username, avatar: null } });
    this.teamSay(uid, welcomeText(username));
    return { uid, username, ...(await this.newSession(uid)) };
  }

  // Recopie tout ce qu'il y avait dans l'ancienne version (Firebase) : comptes, amis, conversations,
  // messages, réactions, réponses, photos. On peut le relancer : rien n'est copié deux fois.
  // Les comptes recopiés n'ont pas encore de mot de passe : il est repris à la première connexion.
  async importFirebase(data) {
    const users = Array.isArray(data?.users) ? data.users : [];
    const chats = Array.isArray(data?.chats) ? data.chats : [];
    const messages = Array.isArray(data?.messages) ? data.messages : [];
    const stats = { usersNew: 0, usersKept: 0, chats: 0, messages: 0, photos: 0 };
    const num = (v, d) => (Number.isFinite(Number(v)) ? Math.round(Number(v)) : d);

    // 1) Les comptes : retrouvés par leur email, sinon créés
    const uidOf = new Map();
    for (const u of users) {
      const email = String(u.email || '').trim().toLowerCase();
      if (!EMAIL_RE.test(email) || !/^[A-Za-z0-9]{1,128}$/.test(u.fbUid || '')) continue;
      const prefs = u.prefs && typeof u.prefs === 'object' ? JSON.stringify(u.prefs) : null;
      const found = this.one('SELECT uid, prefs FROM users WHERE email = ?', email);
      if (found) {
        uidOf.set(u.fbUid, found.uid);
        if (!found.prefs && prefs) this.sql.exec('UPDATE users SET prefs = ? WHERE uid = ?', prefs, found.uid);
        stats.usersKept++;
        continue;
      }
      const wanted = String(u.username || '');
      let base = USERNAME_RE.test(wanted) ? wanted : email.split('@')[0].replace(/[^A-Za-z0-9_.]/g, '').slice(0, 16);
      if (base.length < 3) base = (base + 'ami').slice(0, 3);
      let username = base;
      for (let i = 2; this.one('SELECT 1 AS x FROM users WHERE username_lower = ?', username.toLowerCase()); i++) {
        username = `${base.slice(0, 19 - String(i).length)}_${i}`;
      }
      const uid = randomId(20);
      this.sql.exec(
        "INSERT INTO users (uid, email, username, username_lower, pw_salt, pw_hash, prefs, created_at) VALUES (?, ?, ?, ?, '', '', ?, ?)",
        uid, email, username, username.toLowerCase(), prefs, num(u.createdAt, Date.now()),
      );
      uidOf.set(u.fbUid, uid);
      stats.usersNew++;
    }

    // 2) Les conversations
    const chatOf = new Map();
    for (const c of chats) {
      const mem = (Array.isArray(c.members) ? c.members : []).map((f) => uidOf.get(f)).filter(Boolean);
      if (mem.length < 2) continue;
      let id;
      if (c.group) {
        const g = String(c.fbId || '').replace(/[^A-Za-z0-9]/g, '').slice(0, 20);
        if (g.length !== 20) continue;
        id = 'g_' + g;
      } else {
        if (mem.length !== 2) continue;
        id = [...mem].sort().join('_');
      }
      if (!CHAT_RE.test(id)) continue;
      chatOf.set(c.fbId, id);
      const createdAt = num(c.createdAt, Date.now());
      if (!this.one('SELECT 1 AS x FROM chats WHERE id = ?', id)) {
        this.sql.exec(
          'INSERT INTO chats (id, is_group, title, created_by, requested_by, accepted, created_at, last_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?)',
          id, c.group ? 1 : 0, c.group ? cut(String(c.title || 'Groupe'), 40) : null,
          c.group ? uidOf.get(c.createdBy) || mem[0] : null,
          c.group ? null : uidOf.get(c.requestedBy) || mem[0],
          c.accepted || c.group ? 1 : 0, createdAt, createdAt,
        );
      } else if (c.accepted) {
        this.sql.exec('UPDATE chats SET accepted = 1, created_at = MIN(created_at, ?) WHERE id = ?', createdAt, id);
      }
      for (const f of c.members) {
        const uid = uidOf.get(f);
        if (!uid) continue;
        const read = num(c.reads?.[f], 0);
        this.sql.exec('INSERT OR IGNORE INTO members (chat_id, uid) VALUES (?, ?)', id, uid);
        this.sql.exec('UPDATE members SET read_at = MAX(read_at, ?) WHERE chat_id = ? AND uid = ?', read, id, uid);
      }
      stats.chats++;
    }

    // 3) Les photos d'abord (elles vont dans le coffre de chaque conversation)
    const photos = [];
    for (const m of messages) {
      const chatId = chatOf.get(m.chat);
      if (!chatId || !ID_RE.test(m.id || '') || !m.image?.b64) continue;
      const blobId = 'fb' + m.id;
      if (!ID_RE.test(blobId) || this.one('SELECT 1 AS x FROM blobs WHERE id = ?', blobId)) continue;
      let bytes;
      try { bytes = Uint8Array.from(atob(m.image.b64), (ch) => ch.charCodeAt(0)); } catch { continue; }
      const type = IMAGE_TYPES.includes(m.image.type) ? m.image.type : 'image/jpeg';
      const name = cut(String(m.image.name || 'photo.jpg'), 120);
      await this.env.BLOBS.getByName(chatId).put(blobId, type, name, bytes.buffer);
      photos.push({ blobId, chatId, from: uidOf.get(m.from), type, name, size: bytes.length, w: num(m.image.w, 1), h: num(m.image.h, 1), at: num(m.at, Date.now()) });
    }
    // À partir d'ici, plus d'attente : tout est écrit d'un coup
    for (const p of photos) {
      if (!p.from) continue;
      this.sql.exec(
        'INSERT OR IGNORE INTO blobs (id, chat_id, uploader, kind, type, name, size, w, h, used, at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, 1, ?)',
        p.blobId, p.chatId, p.from, 'image', p.type, p.name, p.size, p.w, p.h, p.at,
      );
      stats.photos++;
    }

    // 4) Les messages, avec leurs réponses et leurs réactions
    const touched = new Set();
    for (const m of messages) {
      const chatId = chatOf.get(m.chat);
      const from = uidOf.get(m.from);
      if (!chatId || !from || !ID_RE.test(m.id || '')) continue;
      if (this.one('SELECT 1 AS x FROM messages WHERE id = ?', m.id)) continue;
      const blobId = m.image?.b64 && this.one('SELECT 1 AS x FROM blobs WHERE id = ?', 'fb' + m.id) ? 'fb' + m.id : null;
      const r = m.replyTo && ID_RE.test(m.replyTo.id || '') ? m.replyTo : null;
      this.sql.exec(
        'INSERT INTO messages (id, chat_id, from_uid, text, at, blob_id, reply_id, reply_from, reply_text) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)',
        m.id, chatId, from, String(m.text || '').slice(0, 4000), num(m.at, Date.now()), blobId,
        r ? r.id : null, r ? uidOf.get(r.from) || null : null, r ? cut(String(r.text || ''), 140) : null,
      );
      this.tallyAdd(num(m.at, Date.now()), blobId ? 'photo' : 'text', this.chatRow(chatId)?.is_group, !!r);
      for (const [f, emoji] of Object.entries(m.reactions || {})) {
        const uid = uidOf.get(f);
        if (uid && typeof emoji === 'string' && emoji.length <= 16) {
          this.sql.exec('INSERT OR REPLACE INTO reactions (msg_id, uid, emoji) VALUES (?, ?, ?)', m.id, uid, emoji);
        }
      }
      touched.add(chatId);
      stats.messages++;
    }

    // 5) Remettre chaque conversation touchée dans l'ordre des dates, et son aperçu à jour
    for (const chatId of touched) {
      const rows = this.sql.exec('SELECT * FROM messages WHERE chat_id = ? ORDER BY at, seq', chatId).toArray();
      this.sql.exec('DELETE FROM messages WHERE chat_id = ?', chatId);
      for (const row of rows) {
        this.sql.exec(
          'INSERT INTO messages (id, chat_id, from_uid, text, at, blob_id, reply_id, reply_from, reply_text, edited_at, deleted, gif) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)',
          row.id, row.chat_id, row.from_uid, row.text, row.at, row.blob_id, row.reply_id, row.reply_from, row.reply_text,
          row.edited_at, row.deleted, row.gif,
        );
      }
      const last = rows[rows.length - 1];
      if (last) this.sql.exec('UPDATE chats SET last_at = MAX(last_at, ?), last_from = ? WHERE id = ?', last.at, last.from_uid, chatId);
      this.refreshLast(chatId);
    }

    // Tout le monde recharge pour voir ce qui vient d'arriver
    for (const ws of this.ctx.getWebSockets()) { try { ws.close(4000, 'reload'); } catch {} }
    return stats;
  }

  logout(sid) {
    this.sql.exec('DELETE FROM sessions WHERE sid = ?', sid);
    this.sql.exec('DELETE FROM push_subs WHERE sid = ?', sid);
    for (const ws of this.ctx.getWebSockets()) {
      if (ws.deserializeAttachment()?.sid === sid) {
        try { ws.close(4001, 'logged-out'); } catch {}
      }
    }
    this.tellPro('signOut', { sid });
    return { ok: true };
  }

  // Avant d'envoyer une photo ou un fichier : on vérifie et on lui donne un id
  registerBlob(uid, chatId, meta) {
    const chat = this.chatRow(chatId);
    if (!chat || !chat.accepted || !this.isMember(chatId, uid) || this.isTeamChat(chat)) return { error: 'refused' };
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
      && this.one('SELECT 1 AS x FROM users WHERE uid = ? AND banned_at IS NULL', uid);
    this.ctx.acceptWebSocket(server, ok ? [uid] : []);
    if (!ok) {
      server.close(4001, 'logged-out'); // session finie (déconnecté ailleurs)
      return new Response(null, { status: 101, webSocket: client });
    }
    this.rememberOrigin(new URL(request.url).origin);
    this.setTz(uid, request.headers.get('X-Papote-Tz'));
    const wasOnline = this.isOnline(uid, server);
    server.serializeAttachment({ uid, sid, away: false, hidden: false });
    server.send(JSON.stringify({ t: 'ready', ...this.stateFor(uid) }));
    if (!wasOnline) this.sendStatus(uid);
    return new Response(null, { status: 101, webSocket: client });
  }

  async webSocketMessage(ws, raw) {
    if (typeof raw !== 'string' || raw.length > 70000) return; // un message de 10 000 caractères grossit une fois en JSON
    let msg;
    try { msg = JSON.parse(raw); } catch { return; }
    const att = ws.deserializeAttachment();
    if (!att?.uid || !msg || typeof msg !== 'object') return;
    const reply = (data) => { try { ws.send(JSON.stringify({ re: msg.id, ...data })); } catch {} };
    const op = Object.hasOwn(OPS, msg.op) ? OPS[msg.op] : null;
    if (!op) return reply({ error: 'unknown' });
    try {
      // Tout se fait d'un coup, sans attente : deux actions ne peuvent pas se mélanger
      // (sauf "transférer une photo", qui doit d'abord la recopier)
      let data = op.call(this, att.uid, msg, ws);
      if (data && typeof data.then === 'function') data = await data;
      reply({ ok: true, data: data ?? null });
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
    // L'onglet fermé était dans un appel de groupe : les autres le voient partir
    if (att?.gcall) this.sendGcall(att.gcall.chatId, {}, ws);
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

  // ---------- Appels de groupe ----------
  // Qui est dans l'appel est noté sur la connexion (l'onglet) de chacun : quand l'onglet
  // se ferme, il quitte l'appel tout seul.
  gcallSockets(chatId, except = null) {
    return this.ctx.getWebSockets().filter((ws) => ws !== except && ws.readyState === 1 && ws.deserializeAttachment()?.gcall?.chatId === chatId);
  }
  gcallInfo(chatId, except = null) {
    const socks = this.gcallSockets(chatId, except);
    if (!socks.length) return null;
    let callId = null, since = Infinity;
    const members = new Map();
    for (const ws of socks) {
      const a = ws.deserializeAttachment();
      if (a.gcall.since < since) { since = a.gcall.since; callId = a.gcall.callId; }
      if (!members.has(a.uid)) members.set(a.uid, { uid: a.uid, video: !!a.gcall.video });
    }
    return { callId, since, members: [...members.values()] };
  }
  // Tous les membres du groupe savent qui est dans l'appel (pour « Rejoindre »)
  sendGcall(chatId, extra = {}, except = null) {
    const info = this.gcallInfo(chatId, except);
    this.sendTo(this.memberUids(chatId), { t: 'gcall', chatId, ...(info || { callId: null, since: 0, members: [] }), ...extra });
  }
  // Les appels de groupe en cours dans mes groupes (à la connexion)
  gcallsFor(uid) {
    const out = {};
    const ids = new Set(this.ctx.getWebSockets().map((ws) => ws.readyState === 1 && ws.deserializeAttachment()?.gcall?.chatId).filter(Boolean));
    for (const id of ids) if (this.isMember(id, uid)) out[id] = this.gcallInfo(id);
    return out;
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
       WHERE m1.uid = ? AND m2.uid != ?
         AND NOT EXISTS (SELECT 1 FROM blocks b WHERE (b.uid = m1.uid AND b.other = m2.uid) OR (b.uid = m2.uid AND b.other = m1.uid))`, uid, uid,
    ).map((r) => r.uid);
  }
  sendStatus(uid) {
    this.sendTo(this.contacts(uid), { t: 'status', uid, ...this.statusOf(uid) });
  }

  // ---------- Conversations ----------
  chatRow(id) { return typeof id === 'string' ? this.one('SELECT * FROM chats WHERE id = ?', id) : null; }
  isMember(chatId, uid) { return !!this.one('SELECT 1 AS x FROM members WHERE chat_id = ? AND uid = ?', chatId, uid); }
  memberUids(chatId) { return this.all('SELECT uid FROM members WHERE chat_id = ?', chatId).map((r) => r.uid); }
  // ---------- Invitations dans les groupes ----------
  invitesFor(uid) {
    return this.all(
      `SELECT i.chat_id, c.title, u.username AS by_name FROM invites i
       JOIN chats c ON c.id = i.chat_id JOIN users u ON u.uid = i.by_uid AND u.banned_at IS NULL
       WHERE i.uid = ? ORDER BY i.at`, uid,
    ).map((r) => ({ chatId: r.chat_id, title: r.title || 'Groupe', by: r.by_name, members: this.chatMembers(r.chat_id).map((m) => m.username) }));
  }
  sendInvites(uid) { this.sendTo([uid], { t: 'invites', list: this.invitesFor(uid) }); }
  invite(uid, chat, uids) {
    for (const m of uids) must(this.hit(`invite:${chat.id}:${m}`, 3, DAY), 'too-many');
    for (const m of uids) {
      this.sql.exec('INSERT OR IGNORE INTO invites (chat_id, uid, by_uid, at) VALUES (?, ?, ?, ?)', chat.id, m, uid, Date.now());
    }
    const by = this.one('SELECT username FROM users WHERE uid = ?', uid)?.username || '?';
    for (const m of uids) this.sendInvites(m);
    this.notify(uids, { title: 'Invitation dans un groupe', body: `${by} t’invite dans « ${chat.title || 'Groupe'} »`, tag: 'requests' });
  }
  // Enlever des invitations, et prévenir les invités et les membres des groupes
  dropInvites(where, ...args) {
    const rows = this.all(`SELECT chat_id, uid FROM invites WHERE ${where}`, ...args);
    if (!rows.length) return;
    this.sql.exec(`DELETE FROM invites WHERE ${where}`, ...args);
    for (const u of new Set(rows.map((r) => r.uid))) this.sendInvites(u);
    for (const id of new Set(rows.map((r) => r.chat_id))) this.pushChat(id);
  }
  // Signalé par plusieurs personnes différentes, et l'admin n'a pas encore regardé
  isLimited(uid) {
    return (this.one(
      `SELECT COUNT(DISTINCT reporter) AS n FROM reports WHERE author = ? AND reporter != 'auto' AND done = 0 AND at > ?`,
      uid, Date.now() - 30 * DAY,
    )?.n || 0) >= LIMIT_REPORTERS;
  }
  areFriends(a, b) {
    if (a === TEAM.uid || b === TEAM.uid) return false;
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
    if (row.ephemeral) c.ephemeral = row.ephemeral;
    if (row.pinned_msg) { try { c.pinned = JSON.parse(row.pinned_msg); } catch {} }
    // Combien de messages pas encore lus, pour chacun (on regarde les 100 derniers)
    if (row.accepted) {
      const recent = this.all('SELECT from_uid, at, deleted FROM messages WHERE chat_id = ? ORDER BY seq DESC LIMIT 100', row.id);
      const unread = {};
      for (const m of members) {
        const n = recent.filter((r) => r.from_uid !== m.uid && !r.deleted && r.at > (m.read_at || 0)).length;
        if (n) unread[m.uid] = n;
      }
      c.unread = unread;
    }
    if (row.is_group) {
      Object.assign(c, { group: true, title: row.title, createdBy: row.created_by });
      const invited = this.all('SELECT i.uid, u.username FROM invites i JOIN users u ON u.uid = i.uid WHERE i.chat_id = ? ORDER BY i.at', row.id);
      if (invited.length) c.invited = invited;
    }
    else {
      c.requestedBy = row.requested_by;
      const [a, b] = c.members;
      if (a && b) {
        const by = this.all('SELECT uid FROM blocks WHERE (uid = ? AND other = ?) OR (uid = ? AND other = ?)', a, b, b, a).map((r) => r.uid);
        if (by.length) c.blockedBy = by;
      }
    }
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
    const u = this.one('SELECT uid, username, email, prefs, avatar, pins, status, rules_at, notif_off FROM users WHERE uid = ?', uid);
    const admin = this.isAdmin(uid);
    let prefs = null;
    try { prefs = u.prefs ? JSON.parse(u.prefs) : null; } catch {}
    const status = {};
    for (const other of this.contacts(uid)) status[other] = this.statusOf(other);
    return {
      now: Date.now(),
      me: { uid: u.uid, username: u.username, prefs, avatar: u.avatar || null, status: u.status || '' },
      pro: this.seesPro(uid), // montrer le bouton « Papote Pro »
      pins: this.pinsOf(uid),
      muted: this.mutedOf(uid),
      blocks: this.blocksOf(uid),
      walls: this.wallsOf(uid),
      stickers: this.stickersOf(uid),
      stars: this.starsOf(uid),
      shop: this.shopOf(uid), // mes points, mes achats, et ce que je porte
      archived: this.archivedOf(uid),
      nicks: this.nicksOf(uid),
      scheduled: this.scheduledOf(uid),
      chats: this.chatsFor(uid),
      invites: this.invitesFor(uid),
      people: this.knownPeople(uid), // seulement ceux que je connais déjà
      status,
      pushKey: this.vapid?.pub || null,
      notifOff: !!u.notif_off, // notifications coupées (pour tout le compte)
      gifs: !!this.env.GIPHY_KEY,
      admin,
      reports: admin ? this.pendingReports() : 0,
      notices: this.noticesOf(uid), // signalements traités, sanctions, réponses de l'admin
      rulesOk: u.rules_at >= RULES_SINCE, // false : il faut d'abord accepter les règles
      email: u.email, // mon email (à moi seul) : pour savoir avec quoi je me connecte
      gcalls: this.gcallsFor(uid), // appels de groupe en cours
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
      else text = this.labelOf(r) || cut(r.text, 80);
    }
    this.sql.exec('UPDATE chats SET last_text = ? WHERE id = ?', text, chatId);
  }
  // "📷 Photo", "GIF", "📊 Sondage"... (rien pour un simple texte)
  labelOf(r) {
    if (r.poll) { try { return '📊 ' + cut(JSON.parse(r.poll).q, 60); } catch { return '📊 Sondage'; } }
    if (r.once) return '📷 Photo (à voir une fois)';
    if (r.game) { try { return GAME_LABELS[JSON.parse(r.game).type] || '🎮 Jeu'; } catch { return '🎮 Jeu'; } }
    if (r.sticker) return 'Sticker';
    if (r.gif) return 'GIF';
    if (r.blob_id) return fileLabel(r.kind, r.type, r.name);
    return '';
  }
  deleteChat(chatId) {
    const uids = this.memberUids(chatId);
    for (const t of ['reactions', 'votes', 'views']) {
      this.sql.exec(`DELETE FROM ${t} WHERE msg_id IN (SELECT id FROM messages WHERE chat_id = ?)`, chatId);
    }
    this.sql.exec('DELETE FROM hidden WHERE chat_id = ?', chatId);
    const starrers = this.all('SELECT DISTINCT uid FROM stars WHERE chat_id = ?', chatId).map((r) => r.uid);
    this.sql.exec('DELETE FROM stars WHERE chat_id = ?', chatId);
    for (const u of starrers) this.sendTo([u], { t: 'stars', stars: this.starsOf(u) });
    const planners = this.all('SELECT DISTINCT uid FROM scheduled WHERE chat_id = ?', chatId).map((r) => r.uid);
    this.sql.exec('DELETE FROM scheduled WHERE chat_id = ?', chatId);
    for (const u of planners) this.sendTo([u], { t: 'scheduled', list: this.scheduledOf(u) });
    this.sql.exec('DELETE FROM messages WHERE chat_id = ?', chatId);
    this.sql.exec('DELETE FROM members WHERE chat_id = ?', chatId);
    this.sql.exec('DELETE FROM chats WHERE id = ?', chatId);
    this.dropInvites('chat_id = ?', chatId);
    const ids = [
      ...this.all('SELECT id FROM blobs WHERE chat_id = ?', chatId).map((r) => r.id),
      ...this.all('SELECT blob_id AS id FROM once_purge WHERE chat_id = ?', chatId).map((r) => r.id),
    ];
    this.sql.exec('DELETE FROM blobs WHERE chat_id = ?', chatId);
    this.sql.exec('DELETE FROM once_purge WHERE chat_id = ?', chatId);
    this.sendTo(uids, { t: 'chatGone', id: chatId });
    // Les photos et fichiers de la conversation sont effacés aussi (sauf les preuves d'un signalement)
    if (ids.length) {
      const store = this.env.BLOBS.getByName(chatId);
      const kept = this.one('SELECT 1 AS x FROM evidence WHERE chat_id = ?', chatId);
      const p = kept
        ? Promise.all(ids.filter((id) => !this.isEvidence(id)).map((id) => store.del(id))).catch((err) => console.error('blobs', err))
        : store.deleteAll().catch((err) => console.error('blobs', err));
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
    // Votes des sondages, et qui a ouvert les photos "à voir une fois"
    const pollIds = rows.filter((r) => r.poll).map((r) => r.id);
    const votes = new Map();
    if (pollIds.length) {
      for (const v of this.all(`SELECT msg_id, uid, opt FROM votes WHERE msg_id IN (${pollIds.map(() => '?').join(',')})`, ...pollIds)) {
        if (!votes.has(v.msg_id)) votes.set(v.msg_id, {});
        votes.get(v.msg_id)[v.uid] = v.opt;
      }
    }
    const onceIds = rows.filter((r) => r.once).map((r) => r.id);
    const views = new Map();
    if (onceIds.length) {
      for (const v of this.all(`SELECT msg_id, uid FROM views WHERE msg_id IN (${onceIds.map(() => '?').join(',')})`, ...onceIds)) {
        if (!views.has(v.msg_id)) views.set(v.msg_id, []);
        views.get(v.msg_id).push(v.uid);
      }
    }
    return rows.map((r) => {
      const m = { id: r.id, from: r.from_uid, text: r.text, at: r.at };
      if (r.expires_at) m.expires = r.expires_at;
      if (r.deleted) { m.deleted = true; return m; }
      if (r.edited_at) m.edited = r.edited_at;
      if (r.fwd) m.fwd = true;
      if (r.gif) { try { m.gif = JSON.parse(r.gif); } catch {} }
      if (r.sticker) { try { const st = JSON.parse(r.sticker); m.sticker = { url: `/api/sticker/${st.id}`, w: st.w, h: st.h, id: st.id }; } catch {} }
      if (r.poll) { try { m.poll = { ...JSON.parse(r.poll), votes: votes.get(r.id) || {} }; } catch {} }
      if (r.party) m.party = r.party;
      if (r.game) { try { m.game = { type: JSON.parse(r.game).type }; } catch { m.game = {}; } }
      if (r.once) {
        m.once = { url: `/api/blob/${r.chat_id}/${r.blob_id}`, views: views.get(r.id) || [] };
      } else if (r.blob_id) {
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
  // Effacer un message pour tout le monde (par son auteur, ou par l'admin après un signalement)
  wipeMsg(r) {
    const chatId = r.chat_id;
    this.sql.exec(
      `UPDATE messages SET deleted = 1, text = '', gif = NULL, blob_id = NULL, edited_at = NULL,
       reply_id = NULL, reply_from = NULL, reply_text = NULL, poll = NULL, sticker = NULL, once = 0, fwd = 0, game = NULL WHERE id = ?`, r.id,
    );
    this.unstarEverywhere(r.id);
    this.unpinIf(chatId, r.id);
    this.sql.exec('DELETE FROM reactions WHERE msg_id = ?', r.id);
    this.sql.exec('DELETE FROM votes WHERE msg_id = ?', r.id);
    this.sql.exec('DELETE FROM views WHERE msg_id = ?', r.id);
    this.sql.exec(`UPDATE messages SET reply_text = '🚫 Message supprimé' WHERE reply_id = ? AND chat_id = ?`, r.id, chatId);
    if (r.blob_id) this.dropBlob(chatId, r.blob_id);
    this.refreshLast(chatId);
    this.sendUpdates(chatId, r.id);
    this.pushChat(chatId);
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
  // L'admin crée un lien "nouveau mot de passe" pour un ami (valable 24 heures)
  async adminResetLink(uid, { username }) {
    must(this.isAdmin(uid));
    username = String(username || '').trim().replace(/^@/, '');
    const token = randomId(32);
    const hash = await sha256(token);
    const u = this.one('SELECT uid, username FROM users WHERE username_lower = ?', username.toLowerCase());
    must(u && u.uid !== TEAM.uid, 'not-found');
    this.sql.exec('DELETE FROM resets WHERE uid = ? OR exp < ?', u.uid, Date.now());
    this.sql.exec('INSERT INTO resets (token_hash, uid, exp) VALUES (?, ?, ?)', hash, u.uid, Date.now() + DAY);
    return { token, username: u.username };
  },
  // Mon appareil dit dans quel fuseau horaire je suis (pour les vœux de Team Papote)
  tz(uid, { tz }) { this.setTz(uid, tz, true); },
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
    const others = this.memberUids(chatId).filter((u) => u !== uid);
    if (!c.is_group && others.some((o) => this.isBlocked(uid, o))) return;
    this.sendTo(others, { t: 'typing', chatId, uid });
  },

  // Recevoir les notifications sur cet appareil (même Papote fermé)
  pushSub(uid, { endpoint, p256dh, auth }, ws) {
    must(pushSubOk({ endpoint, p256dh, auth }), 'invalid');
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
    this.tellPro('setAvatar', uid, null);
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
      this.msgSelect(`m.chat_id = ? AND m.deleted = 0 AND m.text LIKE ? ESCAPE '\\' AND m.id NOT IN (SELECT msg_id FROM hidden WHERE uid = ? AND chat_id = ?) ORDER BY m.seq DESC LIMIT 50`),
      chatId, like, uid, chatId,
    );
    return { msgs: this.msgPayloads(rows) };
  },

  // Modifier un de ses messages
  editMsg(uid, { chatId, msgId, text }) {
    const c = this.chatRow(chatId);
    must(c && c.accepted && this.isMember(chatId, uid));
    const r = this.one('SELECT * FROM messages WHERE id = ? AND chat_id = ?', String(msgId), chatId);
    must(r, 'not-found');
    must(r.from_uid === uid && !r.deleted && !r.poll && !r.sticker && !r.once);
    text = typeof text === 'string' ? text : '';
    must(text.length <= 10000, 'too-long');
    must(r.blob_id || r.gif || text.trim().length > 0, 'empty');
    if (text !== r.text) {
      this.sql.exec('UPDATE messages SET text = ?, edited_at = ? WHERE id = ?', text, Date.now(), r.id);
      // Les réponses à ce message montrent le nouveau texte
      const b = r.blob_id ? this.one('SELECT kind, type, name FROM blobs WHERE id = ?', r.blob_id) : null;
      const label = b ? fileLabel(b.kind, b.type, b.name) : r.gif ? 'GIF' : '';
      const raw = label ? label + (text ? ' · ' + text : '') : text;
      this.sql.exec('UPDATE messages SET reply_text = ? WHERE reply_id = ? AND chat_id = ?', cut(raw.replace(/\s+/g, ' ').trim(), 120), r.id, chatId);
      this.refreshLast(chatId);
      if (c.pinned_msg && c.pinned_msg.includes(`"${r.id}"`)) {
        const pin = { id: r.id, from: r.from_uid, text: cut(raw.replace(/\s+/g, ' ').trim(), 120) };
        this.sql.exec('UPDATE chats SET pinned_msg = ? WHERE id = ?', JSON.stringify(pin), chatId);
      }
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
    this.wipeMsg(r);
  },

  // ---------- Signaler un message (harcèlement, photo intime, menace…) ----------
  report(uid, { chatId, msgId, reason, note }) {
    must(this.chatRow(chatId) && this.isMember(chatId, uid));
    must(REPORT_REASONS.includes(reason), 'invalid');
    const r = this.one(this.msgSelect('m.id = ? AND m.chat_id = ?'), String(msgId), chatId);
    must(r && !r.deleted, 'not-found');
    must(r.from_uid !== uid && r.from_uid !== TEAM.uid);
    must(this.hit(`report:${uid}`, 30, HOUR), 'too-many');
    // Ce que l'admin verra : le texte, mais jamais la photo ou le fichier lui-même
    let snap = r.text || '';
    this.keepEvidence(r);
    if (r.once) snap = `[📷 Photo à voir une fois] ${snap}`;
    else if (r.blob_id) snap = `[${r.kind === 'image' ? '📷 Photo' : r.kind === 'voice' ? '🎤 Message vocal' : '📎 Fichier'}] ${snap}`;
    else if (r.gif) snap = `[GIF] ${snap}`;
    else if (r.sticker) snap = `[Sticker] ${snap}`;
    else if (r.poll) snap = `[Sondage] ${snap}`;
    return this.fileReport({ msgId: r.id, uid, chatId, author: r.from_uid, reason, note, snapshot: snap, context: this.reportContext(chatId, r.seq, uid) });
  },

  // J'accepte les règles de Papote (comptes créés avant les règles)
  acceptRules(uid) {
    this.sql.exec('UPDATE users SET rules_at = ? WHERE uid = ?', Date.now(), uid);
  },

  // L'admin : la liste des messages signalés pas encore traités
  adminReports(uid) {
    must(this.isAdmin(uid));
    // On garde les signalements traités 1 an (preuve en cas de souci), puis on les efface
    this.purgeOld();
    const rows = this.all(
      `SELECT r.*, m.deleted AS gone, m.seq AS seq, COALESCE(a.username, r.author_name) AS author_label, a.banned_at AS author_banned, p.username AS reporter_name,
       (SELECT COUNT(*) FROM evidence e WHERE e.msg_id = r.msg_id OR e.report_id = r.msg_id) AS kept,
       (SELECT 1 FROM users x WHERE x.uid = r.author) AS author_exists
       FROM reports r LEFT JOIN messages m ON m.id = r.msg_id
       LEFT JOIN users a ON a.uid = r.author LEFT JOIN users p ON p.uid = r.reporter
       WHERE r.done = 0 ORDER BY r.at`,
    );
    const byMsg = new Map();
    for (const r of rows) {
      let it = byMsg.get(r.msg_id);
      if (!it) {
        it = {
          msgId: r.msg_id, author: r.author_label || '?', authorUid: r.author_exists ? r.author : null,
          deletedAccount: !r.author_exists, banned: !!r.author_banned, limited: !!r.author_exists && this.isLimited(r.author), kept: r.kept > 0, canDrop: this.hiddenEvidence(r.msg_id).length > 0, context: [],
          text: r.snapshot, gone: r.gone !== 0, at: r.at, reasons: [], notes: [], by: [],
          pro: r.chat_id.startsWith('pro_'), // un message de Papote Pro
        };
        byMsg.set(r.msg_id, it);
        // Pour relire la conversation maintenant (et voir les 10 messages écrits APRÈS)
        it.live = null;
      }
      // Seulement si une vraie personne de la conversation l'a signalé (jamais pour une ancienne alerte du robot)
      if (!it.live && r.seq != null && r.reporter !== 'auto') it.live = { chatId: r.chat_id, seq: r.seq, reporter: r.reporter };
      it.at = Math.max(it.at, r.at);
      if (!it.reasons.includes(r.reason)) it.reasons.push(r.reason);
      // Le contexte le plus long (si plusieurs personnes ont signalé le même message)
      try { const ctx = JSON.parse(r.context || '[]'); if (ctx.length > it.context.length) it.context = ctx; } catch {}
      if (r.note) it.notes.push(r.note);
      it.by.push(r.reporter === 'auto' ? 'l’ancienne détection automatique' : r.reporter_name || '?');
    }
    // La conversation autour : 10 messages avant et 10 après, relue maintenant.
    // On garde aussi ceux qui étaient là au moment du signalement (même s'ils ont été effacés depuis).
    for (const it of byMsg.values()) {
      if (it.live) {
        const now = this.reportContext(it.live.chatId, it.live.seq, it.live.reporter);
        // Les anciens signalements ont pu garder plus de messages : on n'en montre que 10 de chaque côté
        const i = it.context.findIndex((c) => c.id === it.msgId);
        const saved = (i < 0 ? it.context.slice(-10) : it.context.slice(Math.max(0, i - 10), i + 11)).map((c) => ({ ...c, media: false }));
        const all = new Map([...saved, ...now].map((c) => [c.id, c]));
        it.context = [...all.values()].sort((a, b) => (a.at || 0) - (b.at || 0));
      }
      delete it.live;
    }
    // Les alertes graves d'abord, puis les plus récents en haut
    const urgent = (it) => (it.reasons.some((x) => URGENT_REASONS.includes(x)) ? 1 : 0);
    const list = [...byMsg.values()].sort((a, b) => urgent(b) - urgent(a) || b.at - a.at);
    // Messages de Papote Pro : c'est Pro qui sait s'ils existent encore et si un fichier est gardé
    const pro = list.filter((it) => it.pro);
    if (!pro.length) return list;
    return this.pro().reportState(pro.map((it) => it.msgId)).then((st) => { for (const it of pro) Object.assign(it, st[it.msgId]); return list; });
  },

  // L'admin : supprimer le message signalé pour tout le monde, ou classer le signalement
  async adminModerate(uid, { msgId, action, note }) {
    must(this.isAdmin(uid));
    must(action === 'delete' || action === 'ignore', 'invalid');
    msgId = String(msgId);
    const rep = this.one('SELECT chat_id, author FROM reports WHERE msg_id = ? AND done = 0', msgId);
    must(rep, 'not-found');
    const pro = rep.chat_id.startsWith('pro_');
    let r, there;
    if (pro) { // message de Papote Pro : c'est Pro qui l'efface
      const done = action === 'delete' ? await this.pro().adminWipe(msgId) : null;
      there = action === 'delete' ? !!done : !(await this.pro().reportState([msgId]))[msgId].gone;
      r = { from_uid: rep.author, at: done?.at };
    } else {
      r = this.one('SELECT * FROM messages WHERE id = ?', msgId);
      there = !!r && !r.deleted;
    }
    if (action === 'delete' && there) {
      const when = new Date(r.at).toLocaleDateString('fr-FR', { timeZone: 'Europe/Paris', day: 'numeric', month: 'long' });
      note = String(note || '').trim().slice(0, 300).replace(/\.+$/, '');
      this.addNotice(r.from_uid, 'sanction', `L’admin a supprimé ton message ${pro ? 'de Papote Pro ' : ''}du ${when} après un signalement. Raison : ${this.reasonsOf(msgId)}${note ? ` — « ${note} »` : ''}. C’est interdit par les conditions d’utilisation de Papote.`);
      if (!pro) this.wipeMsg(r);
    }
    const said = action === 'delete' || !there
      ? 'Ton signalement a été traité : le message n’est plus visible. Merci !'
      : 'Ton signalement a été lu. L’admin pense que ce message respecte les règles, alors il reste. Tu peux bloquer la personne, ou contester cette décision.';
    for (const x of this.all(`SELECT DISTINCT reporter FROM reports WHERE msg_id = ? AND done = 0 AND reporter != 'auto'`, msgId)) this.addNotice(x.reporter, 'result', said);
    this.sql.exec('UPDATE reports SET done = 1 WHERE msg_id = ?', msgId);
    this.sendReportCount();
  },

  // L'admin : supprimer une photo ou un fichier près d'un message signalé, SANS le voir.
  // Il disparaît pour tout le monde, mais reste caché comme preuve pendant 1 an.
  adminDropMedia(uid, { msgId, mediaId }) {
    must(this.isAdmin(uid));
    const rep = this.one('SELECT r.chat_id, r.reporter, m.seq FROM reports r JOIN messages m ON m.id = r.msg_id WHERE r.msg_id = ? AND r.done = 0 AND r.reporter != \'auto\'', String(msgId));
    must(rep, 'not-found');
    must(this.reportContext(rep.chat_id, rep.seq, rep.reporter).some((c) => c.id === mediaId && c.media), 'not-found');
    const r = this.one('SELECT * FROM messages WHERE id = ?', mediaId);
    this.keepEvidence(r, String(msgId));
    this.addNotice(r.from_uid, 'sanction', 'L’admin a supprimé une photo ou un fichier que tu as envoyé, près d’un message signalé. Raison : contenu qui ne respecte pas les conditions d’utilisation de Papote. Il ne l’a pas regardé.');
    this.wipeMsg(r);
  },
  // L'admin : effacer pour de bon les photos gardées pour un signalement (garder l'image sexuelle d'un mineur est interdit).
  // Seulement celles qui ne sont plus visibles dans la conversation.
  async adminDropEvidence(uid, { msgId }) {
    must(this.isAdmin(uid));
    if (this.one(`SELECT 1 AS x FROM reports WHERE msg_id = ? AND substr(chat_id, 1, 4) = 'pro_'`, String(msgId))) {
      must(await this.pro().dropEvidence(String(msgId)), 'not-found');
      return;
    }
    const rows = this.hiddenEvidence(String(msgId));
    must(rows.length, 'not-found');
    for (const e of rows) {
      await this.env.BLOBS.getByName(e.chat_id).del(e.blob_id);
      this.sql.exec('DELETE FROM evidence WHERE blob_id = ?', e.blob_id);
      this.sql.exec('DELETE FROM once_purge WHERE blob_id = ?', e.blob_id);
    }
  },
  // L'admin : les messages de la page Contact et les contestations
  adminContacts(uid) {
    must(this.isAdmin(uid));
    return this.all(`SELECT c.id, c.kind, c.name, c.text, c.at, c.answer, c.done_at AS doneAt, u.username
      FROM contacts c LEFT JOIN users u ON u.uid = c.uid ORDER BY c.done_at IS NOT NULL, COALESCE(c.done_at, -c.at) DESC LIMIT 200`);
  },
  adminAnswer(uid, { contactId, text }) {
    must(this.isAdmin(uid));
    text = typeof text === 'string' ? text.trim() : '';
    must(text, 'empty');
    must(text.length <= 2000, 'too-long');
    const c = this.one('SELECT uid FROM contacts WHERE id = ? AND done_at IS NULL', String(contactId));
    must(c, 'not-found');
    this.sql.exec('UPDATE contacts SET answer = ?, done_at = ? WHERE id = ?', text, Date.now(), String(contactId));
    if (c.uid) this.addNotice(c.uid, 'answer', `L’admin t’a répondu : « ${text} »`);
    this.sendReportCount();
  },

  // Mes messages de l'équipe : vus / contester une décision (6 mois, gratuit)
  noticesSeen(uid) {
    this.sql.exec('UPDATE notices SET seen = 1 WHERE uid = ?', uid);
    this.sendTo([uid], { t: 'notices', list: this.noticesOf(uid) });
  },
  async contest(uid, { noticeId, text }) {
    text = typeof text === 'string' ? text.trim() : '';
    must(text.length >= 10, 'empty');
    must(text.length <= 1500, 'too-long');
    const n = this.one(`SELECT text FROM notices WHERE id = ? AND uid = ? AND kind IN ('sanction', 'result') AND contested = 0`, String(noticeId), uid);
    must(n, 'not-found');
    this.sql.exec('UPDATE notices SET contested = 1 WHERE id = ?', String(noticeId));
    await this.newContact({ kind: 'contester', name: '', uid, text: `${text}\n\n[Décision contestée : ${n.text}]` });
    this.sendTo([uid], { t: 'notices', list: this.noticesOf(uid) });
  },

  // L'admin : bannir (ou débannir) un compte. Banni = déconnecté partout, ne peut plus se reconnecter,
  // n'apparaît plus quand on cherche son pseudo. Ses messages restent (ils servent de preuve).
  adminBan(uid, { other, username, banned, reason, note }) {
    must(this.isAdmin(uid));
    const u = typeof username === 'string'
      ? this.one('SELECT uid, username, email FROM users WHERE username_lower = ?', username.trim().replace(/^@/, '').toLowerCase())
      : this.one('SELECT uid, username, email FROM users WHERE uid = ?', String(other));
    must(u, 'not-found');
    must(u.uid !== uid && u.uid !== TEAM.uid && !this.adminEmails().includes(u.email), 'refused');
    if (banned) {
      const why = this.decision(reason, note);
      this.sql.exec('UPDATE users SET banned_at = ?, ban_reason = ? WHERE uid = ? AND banned_at IS NULL', Date.now(), why, u.uid);
      this.sendTo([u.uid], { t: 'why', text: why });
      this.sql.exec('DELETE FROM sessions WHERE uid = ?', u.uid);
      this.sql.exec('DELETE FROM push_subs WHERE uid = ?', u.uid);
      this.sql.exec('DELETE FROM scheduled WHERE uid = ?', u.uid);
      for (const ws of this.ctx.getWebSockets(u.uid)) { try { ws.close(4003, 'banned'); } catch {} }
      this.tellPro('signOut', { uid: u.uid, code: 4003 });
      this.sendAll({ t: 'personGone', uid: u.uid });
    } else {
      this.sql.exec('UPDATE users SET banned_at = NULL, ban_reason = NULL WHERE uid = ?', u.uid);
      this.addNotice(u.uid, 'info', 'Ton compte n’est plus suspendu : tu peux de nouveau utiliser Papote.');
    }
    return { username: u.username, banned: !!banned, list: this.bannedList() };
  },
  // L'admin : donner des points de la boutique à quelqu'un, ou à soi-même. La personne est prévenue.
  adminGivePoints(uid, { other, points }) {
    must(this.isAdmin(uid));
    must(Number.isInteger(points) && points >= 1 && points <= POINTS.giftMax, 'invalid');
    const u = this.one('SELECT uid, username, banned_at FROM users WHERE uid = ?', String(other));
    must(u && u.uid !== TEAM.uid, 'not-found');
    must(!u.banned_at, 'banned');
    this.sql.exec('UPDATE users SET points = points + ? WHERE uid = ?', points, u.uid);
    const total = this.pointsOf(u.uid);
    this.sendTo([u.uid], { t: 'points', points: total, gain: points, chatId: '' }); // '' : pas gagnés dans une conversation
    if (u.uid !== uid) this.addNotice(u.uid, 'info', `L’admin t’a donné ${points.toLocaleString('fr-FR')} point${points > 1 ? 's' : ''} 🎁 Tu peux les dépenser dans la boutique.`);
    return { username: u.username, points: total };
  },
  // L'admin : supprimer un compte pour toujours (on ne peut pas revenir en arrière)
  async adminDelete(uid, { other, username, reason, note }) {
    must(this.isAdmin(uid));
    const u = typeof username === 'string'
      ? this.one('SELECT uid, username, email FROM users WHERE username_lower = ?', username.trim().replace(/^@/, '').toLowerCase())
      : this.one('SELECT uid, username, email FROM users WHERE uid = ?', String(other));
    must(u, 'not-found');
    must(u.uid !== uid && u.uid !== TEAM.uid && !this.adminEmails().includes(u.email), 'refused');
    this.sendTo([u.uid], { t: 'why', text: this.decision(reason, note) });
    await this.deleteAccount(u);
    return { username: u.username, list: this.bannedList() };
  },
  // L'admin : le tableau de bord (chiffres + tous les comptes). Jamais les messages ni les emails.
  adminOverview(uid) {
    must(this.isAdmin(uid));
    const now = Date.now();
    const admins = this.adminEmails();
    const users = this.all(
      `SELECT u.uid, u.username, u.email, u.created_at, u.last_seen, u.banned_at, u.points,
       u.wheel_spent + (SELECT COALESCE(SUM(p.price), 0) FROM purchases p WHERE p.uid = u.uid) AS spent,
       (SELECT COUNT(DISTINCT r.msg_id) FROM reports r WHERE r.author = u.uid AND r.reporter != 'auto') AS reported,
       (SELECT COUNT(*) FROM members m WHERE m.uid = u.uid AND NOT EXISTS (SELECT 1 FROM members t WHERE t.chat_id = m.chat_id AND t.uid = ?)) AS chats
       FROM users u WHERE u.uid != ? ORDER BY u.username_lower`, TEAM.uid, TEAM.uid,
    ).map((u) => ({
      uid: u.uid, username: u.username, createdAt: u.created_at, lastSeen: u.last_seen,
      online: !u.banned_at && this.isOnline(u.uid), banned: !!u.banned_at, bannedAt: u.banned_at,
      admin: admins.includes(u.email), me: u.uid === uid, reported: u.reported, chats: u.chats,
      points: u.points, spent: u.spent, // ce qu'il lui reste, et ce qu'il a dépensé dans la boutique et à la roue
    }));
    const count = (sql, ...a) => this.one(sql, ...a)?.n || 0;
    return {
      users,
      stats: {
        users: users.filter((u) => !u.banned).length,
        online: users.filter((u) => u.online).length,
        activeToday: users.filter((u) => !u.banned && (u.online || u.lastSeen > now - DAY)).length,
        newWeek: users.filter((u) => u.createdAt > now - 7 * DAY).length,
        banned: users.filter((u) => u.banned).length,
        // Le compteur (tally) : compte aussi les messages effacés ou éphémères déjà disparus.
        // Il est rangé heure par heure : on prend l'heure en cours + les 23 d'avant (≈ 24 h).
        messagesToday: count('SELECT COALESCE(SUM(n), 0) AS n FROM tally WHERE hour > ?', Math.floor((now - DAY) / HOUR)),
        groups: count('SELECT COUNT(*) AS n FROM chats WHERE is_group = 1'),
        points: users.reduce((n, u) => n + u.points, 0),
        // Le total du tableau de bord, moins ce que l'admin a demandé de ne pas compter
        spent: Math.max(0, users.reduce((n, u) => n + u.spent, 0) - SPENT_IGNORED),
        reports: this.pendingReports(),
        contacts: count('SELECT COUNT(*) AS n FROM contacts WHERE done_at IS NULL'),
        reportsDone: count('SELECT COUNT(DISTINCT msg_id) AS n FROM reports WHERE done = 1'),
      },
    };
  },
  // L'admin : la liste des groupes et de leurs membres (jamais les messages)
  adminGroups(uid) {
    must(this.isAdmin(uid));
    const admins = this.adminEmails();
    const groups = new Map(this.all(
      'SELECT id, title, created_by, created_at FROM chats WHERE is_group = 1 ORDER BY title COLLATE NOCASE, created_at',
    ).map((c) => [c.id, { id: c.id, title: c.title || 'Groupe', createdAt: c.created_at, createdBy: c.created_by, members: [] }]));
    for (const m of this.all(
      `SELECT m.chat_id, u.uid, u.username, u.email, u.banned_at FROM members m
       JOIN chats c ON c.id = m.chat_id AND c.is_group = 1
       JOIN users u ON u.uid = m.uid ORDER BY u.username_lower`,
    )) {
      groups.get(m.chat_id)?.members.push({
        uid: m.uid, username: m.username, banned: !!m.banned_at, admin: admins.includes(m.email), me: m.uid === uid,
      });
    }
    return [...groups.values()];
  },
  // L'admin : retirer quelqu'un d'un groupe (ses messages restent). Le dernier membre retiré = groupe supprimé.
  adminKick(uid, { chatId, other, reason, note }) {
    must(this.isAdmin(uid));
    const c = this.chatRow(chatId);
    must(c && c.is_group && typeof other === 'string' && this.isMember(chatId, other), 'not-found');
    const u = this.one('SELECT username, email FROM users WHERE uid = ?', other);
    must(other === uid || !this.adminEmails().includes(u?.email), 'refused');
    if (other !== uid) this.addNotice(other, 'sanction', `L’admin t’a retiré du groupe « ${c.title || 'Groupe'} ». Raison : ${this.decision(reason, note)}.`);
    const inCall = this.ctx.getWebSockets(other).filter((ws) => ws.deserializeAttachment()?.gcall?.chatId === chatId);
    for (const ws of inCall) ws.serializeAttachment({ ...ws.deserializeAttachment(), gcall: null });
    // Prévenu d'abord : son appli ferme la conversation (et l'appel de groupe s'il est dedans)
    this.sendTo([other], { t: 'chatGone', id: chatId, kicked: c.title || 'Groupe' });
    if (this.memberUids(chatId).length <= 1) { this.deleteChat(chatId); return; }
    this.sql.exec('DELETE FROM members WHERE chat_id = ? AND uid = ?', chatId, other);
    this.dropInvites('chat_id = ? AND by_uid = ?', chatId, other);
    this.pushChat(chatId);
    if (inCall.length) this.sendGcall(chatId, { left: other });
  },
  // L'admin : les statistiques. Seulement des chiffres : jamais le texte des messages,
  // ni les noms des groupes, ni qui écrit à qui.
  // from : début de la période choisie (0 = depuis le début).
  adminStats(uid, { from } = {}) {
    must(this.isAdmin(uid));
    from = Number.isFinite(Number(from)) && Number(from) > 0 ? Math.floor(Number(from)) : 0;
    const fromHour = Math.floor(from / HOUR);
    const count = (sql, ...a) => this.one(sql, ...a)?.n || 0;
    // Messages heure par heure, depuis le début : [heure, nombre] (la page fait les jours, mois, records…)
    const hours = this.all('SELECT hour, SUM(n) AS n FROM tally GROUP BY hour ORDER BY hour').map((r) => [r.hour, r.n]);
    // Les sortes de messages pendant la période
    const kinds = {};
    let replies = 0, fwds = 0, inGroups = 0, inPrivate = 0;
    for (const r of this.all('SELECT kind, grp, SUM(n) AS n, SUM(replies) AS rp, SUM(fwds) AS fw FROM tally WHERE hour >= ? GROUP BY kind, grp', fromHour)) {
      kinds[r.kind] = (kinds[r.kind] || 0) + r.n;
      replies += r.rp; fwds += r.fw;
      if (r.grp) inGroups += r.n; else inPrivate += r.n;
    }
    // Ceux qui écrivent le plus pendant la période (messages encore là)
    const top = this.all(
      `SELECT m.from_uid AS uid, u.username, COUNT(*) AS n FROM messages m JOIN users u ON u.uid = m.from_uid
       WHERE m.at >= ? AND m.from_uid != ? GROUP BY m.from_uid ORDER BY n DESC LIMIT 10`, from, TEAM.uid,
    );
    const groupSizes = this.all(
      `SELECT COUNT(m.uid) AS n FROM chats c JOIN members m ON m.chat_id = c.id WHERE c.is_group = 1 GROUP BY c.id`,
    ).map((r) => r.n);
    const reasons = {};
    for (const r of this.all('SELECT reason, COUNT(DISTINCT msg_id) AS n FROM reports GROUP BY reason')) reasons[r.reason] = r.n;
    return {
      now: Date.now(),
      hours,
      period: {
        kinds, replies, fwds, inGroups, inPrivate, top,
        senders: count('SELECT COUNT(DISTINCT from_uid) AS n FROM messages WHERE at >= ? AND from_uid != ?', from, TEAM.uid),
        chats: count('SELECT COUNT(DISTINCT chat_id) AS n FROM messages WHERE at >= ? AND from_uid != ?', from, TEAM.uid),
        photosSent: count(`SELECT COUNT(*) AS n FROM blobs WHERE at >= ? AND kind = 'image'`, from),
      },
      all: {
        privateChats: count('SELECT COUNT(*) AS n FROM chats WHERE is_group = 0 AND accepted = 1 AND requested_by IS NOT ?', TEAM.uid),
        requests: count('SELECT COUNT(*) AS n FROM chats WHERE is_group = 0 AND accepted = 0'),
        groups: groupSizes.length,
        groupAvg: groupSizes.length ? groupSizes.reduce((a, b) => a + b, 0) / groupSizes.length : 0,
        groupMax: groupSizes.length ? Math.max(...groupSizes) : 0,
        reactions: count('SELECT COUNT(*) AS n FROM reactions'),
        emojis: this.all('SELECT emoji, COUNT(*) AS n FROM reactions GROUP BY emoji ORDER BY n DESC LIMIT 8'),
        votes: count('SELECT COUNT(*) AS n FROM votes'),
        stars: count('SELECT COUNT(*) AS n FROM stars'),
        stickers: count('SELECT COUNT(*) AS n FROM stickers WHERE removed = 0'),
        blocks: count('SELECT COUNT(*) AS n FROM blocks'),
        scheduled: count('SELECT COUNT(*) AS n FROM scheduled'),
        storage: count('SELECT COALESCE(SUM(size), 0) AS n FROM blobs'),
        files: count('SELECT COUNT(*) AS n FROM blobs'),
        stored: count('SELECT COUNT(*) AS n FROM messages WHERE deleted = 0 AND from_uid != ?', TEAM.uid),
        avatars: count('SELECT COUNT(*) AS n FROM users WHERE avatar IS NOT NULL AND banned_at IS NULL'),
        notifOff: count('SELECT COUNT(*) AS n FROM users WHERE notif_off = 1 AND banned_at IS NULL'),
        devices: count('SELECT COUNT(*) AS n FROM push_subs'),
        withStatus: count(`SELECT COUNT(*) AS n FROM users WHERE status IS NOT NULL AND status <> '' AND banned_at IS NULL`),
        reports: count('SELECT COUNT(DISTINCT msg_id) AS n FROM reports'),
        reasons,
      },
    };
  },
  adminBanned(uid) {
    must(this.isAdmin(uid));
    return this.bannedList();
  },

  // Mode nuit, couleur, fond, taille du texte, bulles, police, espacement, animations
  // (les 4 derniers sont facultatifs : une ancienne version de l'appli ne les envoie pas)
  prefs(uid, { prefs: p }) {
    must(p && typeof p === 'object'
      && THEMES.includes(p.theme) && WALLS.includes(p.wallpaper) && SIZES.includes(p.textSize)
      && typeof p.accent === 'string' && /^#[0-9a-f]{6}$/.test(p.accent), 'invalid');
    const pick = (v, list, def) => (list.includes(v) ? v : def);
    const clean = {
      theme: p.theme, accent: p.accent, wallpaper: p.wallpaper, textSize: p.textSize,
      bubble: pick(p.bubble, BUBBLES, 'round'), font: pick(p.font, FONTS, 'system'), density: pick(p.density, DENSITIES, 'normal'), motion: pick(p.motion, MOTIONS, 'on'),
    };
    this.sql.exec('UPDATE users SET prefs = ? WHERE uid = ?', JSON.stringify(clean), uid);
  },

  // Chercher quelqu'un par son pseudo (au moins 2 lettres, 10 résultats au plus) :
  // la liste de tous les inscrits n'est jamais montrée
  // Trouver quelqu'un : seulement avec son pseudo EXACT (un inconnu ne peut pas fouiller dans les inscrits)
  findPeople(uid, { q }) {
    q = typeof q === 'string' ? q.trim().replace(/^@/, '').toLowerCase() : '';
    must(/^[a-z0-9_.]{3,20}$/.test(q), 'invalid');
    must(this.hit(`find:${uid}`, 300, HOUR), 'too-many');
    return this.all(
      `SELECT uid, username, avatar, status, worn FROM users
       WHERE username_lower = ? AND uid != ? AND banned_at IS NULL
         AND NOT EXISTS (SELECT 1 FROM blocks b WHERE b.uid = users.uid AND b.other = ?)`, q, uid, uid,
    ).map(withWorn);
  },

  // Demande d'ami (avec l'uid ou le pseudo)
  request(uid, { to, name }) {
    let other = null;
    if (typeof name === 'string') other = this.one('SELECT uid FROM users WHERE username_lower = ? AND banned_at IS NULL', name.trim().toLowerCase());
    else if (typeof to === 'string') other = this.one('SELECT uid FROM users WHERE uid = ? AND banned_at IS NULL', to);
    must(other && other.uid !== TEAM.uid, 'not-found');
    must(other.uid !== uid, 'self');
    must(!this.one('SELECT 1 AS x FROM blocks WHERE uid = ? AND other = ?', uid, other.uid), 'you-blocked');
    must(!this.one('SELECT 1 AS x FROM blocks WHERE uid = ? AND other = ?', other.uid, uid), 'refused');
    const id = [uid, other.uid].sort().join('_');
    const existing = this.chatRow(id);
    if (existing) {
      must(!existing.accepted, 'already-friends');
      must(existing.requested_by !== uid, 'already-sent');
      // L'autre m'avait déjà demandé : on devient amis
      return OPS.accept.call(this, uid, { chatId: id });
    }
    must(!this.isLimited(uid), 'limited');
    must(this.hit(`request:${uid}`, 100, DAY), 'too-many');
    const now = Date.now();
    this.sql.exec(
      'INSERT INTO chats (id, is_group, requested_by, accepted, created_at, last_at) VALUES (?, 0, ?, 0, ?, ?)',
      id, uid, now, now,
    );
    this.sql.exec('INSERT INTO members (chat_id, uid) VALUES (?, ?), (?, ?)', id, uid, id, other.uid);
    this.introduce(id);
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

  // Les amis en commun avec quelqu'un qui me demande en ami (celui qui demande, lui, ne les voit pas)
  mutual(uid, { chatId }) {
    const c = this.chatRow(chatId);
    must(c && !c.is_group && !c.accepted && c.requested_by !== uid && this.isMember(chatId, uid));
    const friends = (u) => this.all(
      `SELECT m2.uid, x.username FROM members m1 JOIN chats c ON c.id = m1.chat_id AND c.is_group = 0 AND c.accepted = 1
       JOIN members m2 ON m2.chat_id = c.id AND m2.uid != m1.uid JOIN users x ON x.uid = m2.uid AND x.banned_at IS NULL
       WHERE m1.uid = ? AND m2.uid != ?`, u, TEAM.uid,
    );
    const theirs = new Set(friends(c.requested_by).map((f) => f.uid));
    return { names: friends(uid).filter((f) => theirs.has(f.uid)).map((f) => f.username).sort() };
  },

  // Refuser / annuler une demande, retirer un ami, supprimer un groupe
  remove(uid, { chatId }) {
    const c = this.chatRow(chatId);
    must(c && this.isMember(chatId, uid) && !this.isTeamChat(c));
    if (c.is_group) must(c.created_by === uid || this.memberUids(chatId).length === 1);
    this.deleteChat(chatId);
  },

  createGroup(uid, { title, members }) {
    title = typeof title === 'string' ? title.trim().replace(/\s+/g, ' ') : '';
    must(title.length >= 1 && title.length <= 40, 'invalid');
    must(Array.isArray(members) && members.every((m) => typeof m === 'string'), 'invalid');
    // Tout le monde peut créer un groupe, même avec 0 ou 1 ami : on ajoute les autres plus tard
    const list = [...new Set(members)].filter((m) => m !== uid);
    must(list.length + 1 <= GROUP_MAX, 'too-many-members');
    must(list.every((m) => this.areFriends(uid, m)), 'not-friends');
    const id = 'g_' + randomId(20);
    const now = Date.now();
    this.sql.exec(
      'INSERT INTO chats (id, is_group, title, created_by, accepted, created_at, last_at) VALUES (?, 1, ?, ?, 1, ?, ?)',
      id, title, uid, now, now,
    );
    this.sql.exec('INSERT INTO members (chat_id, uid) VALUES (?, ?)', id, uid);
    // Les amis choisis reçoivent une invitation : ils entrent seulement s'ils acceptent
    this.invite(uid, { id, title }, list);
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

  // Inviter des amis dans un groupe (seulement SES amis). Ils entrent quand ils acceptent.
  addMembers(uid, { chatId, uids }) {
    const c = this.chatRow(chatId);
    must(c && c.is_group && this.isMember(chatId, uid));
    must(Array.isArray(uids) && uids.every((m) => typeof m === 'string'), 'invalid');
    const current = new Set([...this.memberUids(chatId), ...this.all('SELECT uid FROM invites WHERE chat_id = ?', chatId).map((r) => r.uid)]);
    const add = [...new Set(uids)].filter((m) => !current.has(m));
    must(add.length > 0, 'invalid');
    must(current.size + add.length <= GROUP_MAX, 'too-many-members');
    must(add.every((m) => this.areFriends(uid, m)), 'not-friends');
    this.invite(uid, c, add);
    this.pushChat(chatId);
  },

  // Répondre à une invitation dans un groupe
  answerInvite(uid, { chatId, yes }) {
    const i = this.one('SELECT by_uid FROM invites WHERE chat_id = ? AND uid = ?', String(chatId), uid);
    must(i && this.chatRow(chatId), 'not-found');
    if (yes === true) {
      must(this.memberUids(chatId).length < GROUP_MAX, 'too-many-members');
      this.sql.exec('INSERT OR IGNORE INTO members (chat_id, uid, read_at) VALUES (?, ?, ?)', chatId, uid, 0);
    }
    this.sql.exec('DELETE FROM invites WHERE chat_id = ? AND uid = ?', chatId, uid);
    this.sendInvites(uid);
    if (yes === true) this.introduce(chatId);
    this.pushChat(chatId);
    return { chatId };
  },

  // Quitter un groupe (le dernier qui part le supprime)
  leave(uid, { chatId }) {
    const c = this.chatRow(chatId);
    must(c && c.is_group && this.isMember(chatId, uid));
    if (this.memberUids(chatId).length <= 1) { this.deleteChat(chatId); return; }
    this.sql.exec('DELETE FROM members WHERE chat_id = ? AND uid = ?', chatId, uid);
    this.dropInvites('chat_id = ? AND by_uid = ?', chatId, uid);
    this.sendTo([uid], { t: 'chatGone', id: chatId });
    this.pushChat(chatId);
  },

  // Les messages d'une conversation : les 50 derniers, ou les 50 d'avant "before"
  // (avec "from" : tous les messages depuis celui-là, pour aller voir un vieux message trouvé par la recherche)
  messages(uid, { chatId, before, from }) {
    must(this.chatRow(chatId) && this.isMember(chatId, uid));
    let rows;
    const mine = (list) => {
      if (!list.length) return list;
      const ids = list.map((r) => r.id);
      const hid = new Set(this.all(
        `SELECT msg_id FROM hidden WHERE uid = ? AND msg_id IN (${ids.map(() => '?').join(',')})`, uid, ...ids,
      ).map((r) => r.msg_id));
      return hid.size ? list.filter((r) => !hid.has(r.id)) : list;
    };
    if (typeof before === 'string' && typeof from === 'string') {
      const b = this.one('SELECT seq FROM messages WHERE id = ? AND chat_id = ?', before, chatId);
      const f = this.one('SELECT seq FROM messages WHERE id = ? AND chat_id = ?', from, chatId);
      must(b && f, 'not-found');
      const count = this.one('SELECT COUNT(*) AS n FROM messages WHERE chat_id = ? AND seq >= ? AND seq < ?', chatId, f.seq, b.seq).n;
      must(count <= 2000, 'too-old');
      rows = this.all(this.msgSelect('m.chat_id = ? AND m.seq >= ? AND m.seq < ? ORDER BY m.seq'), chatId, f.seq, b.seq);
      const more = !!this.one('SELECT 1 AS x FROM messages WHERE chat_id = ? AND seq < ?', chatId, f.seq);
      return { msgs: this.msgPayloads(mine(rows)), more, oldest: rows[0]?.id || null };
    }
    if (typeof before === 'string') {
      const b = this.one('SELECT seq FROM messages WHERE id = ? AND chat_id = ?', before, chatId);
      must(b, 'not-found');
      rows = this.all(this.msgSelect('m.chat_id = ? AND m.seq < ? ORDER BY m.seq DESC LIMIT ?'), chatId, b.seq, PAGE + 1);
    } else {
      rows = this.all(this.msgSelect('m.chat_id = ? ORDER BY m.seq DESC LIMIT ?'), chatId, PAGE + 1);
    }
    const more = rows.length > PAGE;
    const page = rows.slice(0, PAGE).reverse();
    // oldest : pour "voir les messages d'avant", même si le plus ancien est caché pour moi
    return { msgs: this.msgPayloads(mine(page)), more, oldest: page[0]?.id || null };
  },

  // Envoyer un message (texte, photo, fichier, GIF, sticker, sondage ; peut répondre à un autre message)
  send(uid, { chatId, mid, text, replyTo, blob, gif, sticker, poll, once }) {
    const c = this.chatRow(chatId);
    must(c && c.accepted && this.isMember(chatId, uid) && !this.isTeamChat(c));
    must(typeof mid === 'string' && ID_RE.test(mid), 'invalid');
    // Déjà reçu (renvoyé après une coupure de réseau) : on ne le met pas deux fois
    const dup = this.one('SELECT from_uid, chat_id FROM messages WHERE id = ?', mid);
    if (dup) { must(dup.from_uid === uid && dup.chat_id === chatId, 'invalid'); return this.msgById(mid); }
    const members = this.memberUids(chatId);
    if (!c.is_group) must(!members.some((o) => o !== uid && this.isBlocked(uid, o)), 'blocked');

    text = typeof text === 'string' ? text : '';
    must(text.length <= 10000, 'too-long');
    let b = null;
    if (blob != null) {
      b = this.one('SELECT * FROM blobs WHERE id = ? AND chat_id = ? AND uploader = ? AND used = 0', String(blob), chatId, uid);
      must(b, 'invalid');
    }
    // Une photo "à voir une fois"
    const isOnce = !!once && !!b;
    if (isOnce) must(b.kind === 'image', 'invalid');
    // Un GIF (choisi dans la recherche GIPHY)
    let g = null;
    if (gif != null && !b) {
      must(typeof gif === 'object' && typeof gif.url === 'string' && /^https:\/\/(media\d*|i)\.giphy\.com\/[A-Za-z0-9/._=&?-]{1,400}$/.test(gif.url), 'invalid');
      const w = Number(gif.w);
      const h = Number(gif.h);
      must(Number.isInteger(w) && Number.isInteger(h) && w > 0 && h > 0 && w <= 2000 && h <= 2000, 'invalid');
      g = JSON.stringify({ url: gif.url, w, h });
    }
    // Un sticker de ma collection
    let st = null;
    if (sticker != null && !b && !g) {
      const row = this.one('SELECT id, w, h FROM stickers WHERE id = ? AND uid = ? AND removed = 0', String(sticker), uid);
      must(row, 'invalid');
      st = JSON.stringify({ id: row.id, w: row.w, h: row.h });
      text = '';
    }
    // Un sondage : une question et 2 à 10 réponses
    let pl = null;
    if (poll != null && !b && !g && !st) {
      must(typeof poll === 'object' && typeof poll.q === 'string' && Array.isArray(poll.opts), 'invalid');
      const q = poll.q.trim().replace(/\s+/g, ' ');
      const opts = poll.opts.filter((o) => typeof o === 'string').map((o) => o.trim().replace(/\s+/g, ' ')).filter(Boolean);
      must(q.length >= 1 && q.length <= 200, 'invalid');
      must(opts.length >= 2 && opts.length <= 10 && opts.every((o) => o.length <= 80), 'invalid');
      must(new Set(opts.map((o) => o.toLowerCase())).size === opts.length, 'poll-duplicate');
      pl = JSON.stringify({ q, opts });
      text = '';
    }
    const gm = null; // les mini-jeux ont été retirés
    must(b || g || st || pl || gm || text.trim().length > 0, 'empty');
    must(this.hit(`send:${uid}`, 3000, DAY), 'too-many');

    let reply = null;
    if (replyTo != null) {
      const r = this.one(this.msgSelect('m.id = ? AND m.chat_id = ?'), String(replyTo), chatId);
      must(r && !r.deleted, 'not-found');
      const label = this.labelOf(r);
      const raw = label ? label + (r.text && !r.once ? ' · ' + r.text : '') : r.text;
      reply = { id: r.id, from: r.from_uid, text: cut(raw.replace(/\s+/g, ' ').trim(), 120) };
    }

    const now = Date.now();
    const expires = c.ephemeral ? now + c.ephemeral : null;
    this.sql.exec(
      `INSERT INTO messages (id, chat_id, from_uid, text, at, blob_id, reply_id, reply_from, reply_text, gif, sticker, poll, once, expires_at, game)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      mid, chatId, uid, text, now, b?.id ?? null, reply?.id ?? null, reply?.from ?? null, reply?.text ?? null, g, st, pl,
      isOnce ? 1 : 0, expires, gm,
    );
    if (b) this.sql.exec('UPDATE blobs SET used = 1 WHERE id = ?', b.id);
    const row = this.one(this.msgSelect('m.id = ?'), mid);
    this.tallyAdd(now, this.tallyKind(row), c.is_group, !!reply);
    const last = this.labelOf(row) || cut(text, 80);
    this.sql.exec('UPDATE chats SET last_at = ?, last_text = ?, last_from = ? WHERE id = ?', now, last, uid, chatId);
    if (expires) this.scheduleExpiry();

    const msg = this.msgById(mid);
    this.sendTo(members, { t: 'msg', chatId, msg });
    this.pushChat(chatId);
    this.earnPoints(uid, chatId, row);
    this.notifyMessage(uid, c, members, isOnce ? '' : text, last, !!(b || g || st || pl || gm));
    return msg;
  },

  // Transférer un message (ou une photo) vers une autre conversation
  async forward(uid, { chatId, msgId, to, mid }) {
    must(this.chatRow(chatId) && this.isMember(chatId, uid));
    const r = this.one(this.msgSelect('m.id = ? AND m.chat_id = ?'), String(msgId), chatId);
    must(r && !r.deleted, 'not-found');
    must(!r.once, 'no-forward-once');
    must(!r.game, 'no-forward-game');
    const c = this.chatRow(to);
    must(c && c.accepted && this.isMember(to, uid) && !this.isTeamChat(c), 'refused');
    must(typeof mid === 'string' && ID_RE.test(mid), 'invalid');
    if (this.one('SELECT 1 AS x FROM messages WHERE id = ?', mid)) return this.msgById(mid);
    const members = this.memberUids(to);
    if (!c.is_group) must(!members.some((o) => o !== uid && this.isBlocked(uid, o)), 'blocked');
    must(this.hit(`send:${uid}`, 3000, DAY), 'too-many');
    // La photo / le fichier est recopié dans l'autre conversation
    let blobId = null;
    if (r.blob_id) {
      must(r.kind, 'not-found');
      const f = await this.env.BLOBS.getByName(chatId).get(r.blob_id);
      must(f && !f.bad, 'not-found');
      blobId = randomId(24);
      await this.env.BLOBS.getByName(to).put(blobId, f.type, f.name, f.data);
      // (on revérifie : pendant la copie, quelque chose a pu changer)
      must(this.chatRow(to)?.accepted && this.isMember(to, uid), 'refused');
      this.sql.exec(
        'INSERT INTO blobs (id, chat_id, uploader, kind, type, name, size, w, h, used, at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, 1, ?)',
        blobId, to, uid, r.kind, r.type, r.name, r.size, r.w, r.h, Date.now(),
      );
    }
    if (this.one('SELECT 1 AS x FROM messages WHERE id = ?', mid)) return this.msgById(mid);
    const now = Date.now();
    const expires = c.ephemeral ? now + c.ephemeral : null;
    this.sql.exec(
      `INSERT INTO messages (id, chat_id, from_uid, text, at, blob_id, gif, sticker, poll, fwd, expires_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, 1, ?)`,
      mid, to, uid, r.text, now, blobId, r.gif, r.sticker, r.poll, expires,
    );
    const row = this.one(this.msgSelect('m.id = ?'), mid);
    this.tallyAdd(now, this.tallyKind(row), c.is_group, false, true);
    const last = this.labelOf(row) || cut(r.text, 80);
    this.sql.exec('UPDATE chats SET last_at = ?, last_text = ?, last_from = ? WHERE id = ?', now, last, uid, to);
    if (expires) this.scheduleExpiry();
    const msg = this.msgById(mid);
    this.sendTo(members, { t: 'msg', chatId: to, msg });
    this.pushChat(to);
    this.earnPoints(uid, to, row);
    this.notifyMessage(uid, c, members, r.text, '↪️ ' + last, !!(row.blob_id || row.gif || row.sticker || row.poll));
    return msg;
  },

  // Cacher un message seulement pour moi (même ceux des autres)
  hideMsg(uid, { chatId, msgId }) {
    must(this.chatRow(chatId) && this.isMember(chatId, uid));
    const r = this.one('SELECT id FROM messages WHERE id = ? AND chat_id = ?', String(msgId), chatId);
    must(r, 'not-found');
    this.sql.exec('INSERT OR IGNORE INTO hidden (uid, msg_id, chat_id) VALUES (?, ?, ?)', uid, r.id, chatId);
    this.sendTo([uid], { t: 'msgGone', chatId, id: r.id });
  },

  // Voter à un sondage (opt = numéro de la réponse ; null = retirer son vote)
  vote(uid, { chatId, msgId, opt }) {
    const c = this.chatRow(chatId);
    must(c && c.accepted && this.isMember(chatId, uid));
    const r = this.one('SELECT id, poll FROM messages WHERE id = ? AND chat_id = ? AND deleted = 0', String(msgId), chatId);
    must(r && r.poll, 'not-found');
    const p = JSON.parse(r.poll);
    if (opt == null) {
      this.sql.exec('DELETE FROM votes WHERE msg_id = ? AND uid = ?', r.id, uid);
    } else {
      must(Number.isInteger(opt) && opt >= 0 && opt < p.opts.length, 'invalid');
      this.sql.exec('INSERT OR REPLACE INTO votes (msg_id, uid, opt) VALUES (?, ?, ?)', r.id, uid, opt);
    }
    this.sendTo(this.memberUids(chatId), { t: 'msgUpd', chatId, msg: this.msgById(r.id) });
  },

  // Mon humeur sous mon pseudo ("🎮 en game")
  setStatus(uid, { status }) {
    status = typeof status === 'string' ? status.trim().replace(/\s+/g, ' ') : '';
    must([...status].length <= STATUS_MAX, 'too-long');
    this.sql.exec('UPDATE users SET status = ? WHERE uid = ?', status || null, uid);
    this.sendPerson(uid);
    return { status };
  },

  // Mon lien d'invitation (créé la première fois), et où en sont mes invités
  myInvites(uid) {
    let code = this.one('SELECT invite_code FROM users WHERE uid = ?', uid).invite_code;
    if (!code) {
      code = randomId(12);
      this.sql.exec('UPDATE users SET invite_code = ? WHERE uid = ?', code, uid);
    }
    return {
      code,
      paid: this.paidThisMonth(uid, Date.now()),
      // Sans ceux qui m'ont bloqué, ni les comptes supprimés
      list: this.all(
        `SELECT u.username, r.n, r.days, r.done_at IS NOT NULL AS done, r.paid FROM referrals r JOIN users u ON u.uid = r.uid
         WHERE r.by_uid = ? AND u.banned_at IS NULL AND NOT EXISTS (SELECT 1 FROM blocks b WHERE b.uid = r.uid AND b.other = r.by_uid)
         ORDER BY r.at DESC LIMIT 100`, uid,
      ).map((r) => ({ ...r, done: !!r.done })),
    };
  },

  // 🛍️ Acheter un article de la boutique avec mes points (on le porte tout de suite). Avec le Pass, c'est gratuit.
  buy(uid, { item }) {
    const it = itemById(item);
    must(it, 'not-found');
    must(!this.owns(uid, it.id), 'already-bought');
    const hasPass = this.owns(uid, PASS.id);
    const now = Date.now();
    must(onSale(it, hasPass, now), 'season-over');
    const price = priceFor(it, hasPass);
    must(this.pointsOf(uid) >= price, 'not-enough-points');
    this.sql.exec('UPDATE users SET points = points - ? WHERE uid = ?', price, uid);
    this.sql.exec('INSERT INTO purchases (uid, item, price, at) VALUES (?, ?, ?, ?)', uid, it.id, price, now);
    if (it.id !== PASS.id) return OPS.wear.call(this, uid, { item: it.id, on: true });
    const shop = this.shopOf(uid); // le Pass ne se porte pas : mes amis n'ont rien à voir
    this.sendTo([uid], { t: 'shop', shop });
    return shop;
  },
  // 🎡 La roue de la chance : où j'en suis (le jour a pu changer depuis l'ouverture de Papote)
  wheel(uid) { return this.wheelOf(uid); },
  // Un tour de roue : d'abord mes tours gratuits, sinon un ticket. Le lot est tiré ici, l'appli ne fait que tourner.
  spin(uid) {
    const now = Date.now();
    const { left, free } = this.wheelOf(uid);
    if (free) this.sql.exec('UPDATE users SET wheel_free = wheel_free - 1 WHERE uid = ?', uid);
    else {
      must(left > 0, 'wheel-done');
      must(this.pointsOf(uid) >= WHEEL.price, 'not-enough-points');
      this.sql.exec(
        'UPDATE users SET points = points - ?, wheel_spent = wheel_spent + ?, wheel_day = ?, wheel_n = ? WHERE uid = ?',
        WHEEL.price, WHEEL.price, dayOf(HOME_TZ, now), WHEEL.perDay - left + 1, uid,
      );
    }
    const prize = prizeAt(dice(1000));
    let points = prize.points || 0;
    let item = null;
    if (prize.kinds) {
      // Un article en vente que je n'ai pas encore ; avec le Pass, ils sont déjà tous gratuits
      const pool = this.owns(uid, PASS.id) ? []
        : ITEMS.filter((it) => prize.kinds.includes(it.kind) && onSale(it, false, now) && !this.owns(uid, it.id));
      if (pool.length) {
        item = pool[dice(pool.length)].id;
        this.sql.exec('INSERT INTO purchases (uid, item, price, at) VALUES (?, ?, 0, ?)', uid, item, now);
      } else points = prize.instead;
    }
    this.sql.exec('UPDATE users SET points = points + ?, wheel_free = wheel_free + ? WHERE uid = ?', points, prize.free || 0, uid);
    const shop = this.shopOf(uid);
    this.sendTo([uid], { t: 'shop', shop });
    return { prize: prize.id, points, item, shop };
  },
  // Porter un article acheté, ou l'enlever (il reste à moi)
  wear(uid, { item, on }) {
    const it = itemById(item);
    must(it && KINDS.some((k) => k.id === it.kind) && this.owns(uid, it.id), 'not-found');
    const { worn } = this.shopOf(uid);
    if (on) worn[it.kind] = it.id;
    else if (worn[it.kind] === it.id) delete worn[it.kind];
    this.sql.exec('UPDATE users SET worn = ? WHERE uid = ?', JSON.stringify(worn), uid);
    const shop = this.shopOf(uid);
    this.sendTo([uid], { t: 'shop', shop });
    this.sendPerson(uid);
    return shop;
  },

  // Couper / remettre toutes les notifications (sur tous mes appareils)
  notif(uid, { off }) {
    must(typeof off === 'boolean', 'invalid');
    this.sql.exec('UPDATE users SET notif_off = ? WHERE uid = ?', off ? 1 : 0, uid);
    this.sendTo([uid], { t: 'notif', off });
    return { off };
  },

  // Conversation en silencieux (plus de notifications, sauf si on me mentionne)
  mute(uid, { chatId, muted }) {
    must(this.chatRow(chatId) && this.isMember(chatId, uid));
    let list = this.mutedOf(uid).filter((id) => id !== chatId && this.isMember(id, uid));
    if (muted) list = [chatId, ...list].slice(0, 200);
    this.sql.exec('UPDATE users SET muted = ? WHERE uid = ?', JSON.stringify(list), uid);
    this.sendTo([uid], { t: 'muted', muted: list });
    return { muted: list };
  },

  // Bloquer / débloquer quelqu'un
  block(uid, { other, blocked }) {
    must(typeof other === 'string' && other !== uid && other !== TEAM.uid && this.one('SELECT 1 AS x FROM users WHERE uid = ?', other), 'not-found');
    const id = [uid, other].sort().join('_');
    if (blocked) {
      this.sql.exec('INSERT OR IGNORE INTO blocks (uid, other, at) VALUES (?, ?, ?)', uid, other, Date.now());
      // Une demande d'ami en attente entre nous deux disparaît
      const c = this.chatRow(id);
      if (c && !c.accepted) this.deleteChat(id);
      this.dropInvites('(uid = ? AND by_uid = ?) OR (uid = ? AND by_uid = ?)', uid, other, other, uid);
    } else {
      this.sql.exec('DELETE FROM blocks WHERE uid = ? AND other = ?', uid, other);
    }
    const blocks = this.blocksOf(uid);
    this.sendTo([uid], { t: 'blocks', blocks });
    if (this.chatRow(id)) this.pushChat(id);
    // On ne voit plus si l'autre est en ligne (et lui non plus)
    const hide = { online: false, lastSeen: 0 };
    if (blocked) {
      this.sendTo([uid], { t: 'status', uid: other, ...hide });
      this.sendTo([other], { t: 'status', uid, ...hide });
    } else if (this.contacts(uid).includes(other)) {
      this.sendTo([uid], { t: 'status', uid: other, ...this.statusOf(other) });
      this.sendTo([other], { t: 'status', uid, ...this.statusOf(uid) });
    }
    return { blocks };
  },

  // Messages éphémères : ils disparaissent un moment après l'envoi (0 = non)
  setEphemeral(uid, { chatId, ttl }) {
    const c = this.chatRow(chatId);
    must(c && c.accepted && this.isMember(chatId, uid) && !this.isTeamChat(c));
    must([0, HOUR, DAY, 7 * DAY].includes(ttl), 'invalid');
    this.sql.exec('UPDATE chats SET ephemeral = ? WHERE id = ?', ttl, chatId);
    this.pushChat(chatId);
    const who = this.one('SELECT username FROM users WHERE uid = ?', uid)?.username || '?';
    this.sendTo(this.memberUids(chatId), { t: 'notice', chatId, from: uid, text: ttl ? `${who} a activé les messages éphémères` : `${who} a désactivé les messages éphémères` });
  },

  // Fond d'écran perso d'une conversation : retirer
  removeWall(uid, { chatId }) {
    must(typeof chatId === 'string');
    const walls = this.wallsOf(uid);
    delete walls[chatId];
    this.sql.exec('UPDATE users SET walls = ? WHERE uid = ?', JSON.stringify(walls), uid);
    this.sendTo([uid], { t: 'walls', walls });
    const p = this.env.BLOBS.getByName('walls').del(`${uid}_${chatId}`).catch(() => {});
    this.ctx.waitUntil?.(p);
    return { walls };
  },

  // Retirer un sticker de ma collection (il reste visible dans les messages déjà envoyés)
  delSticker(uid, { stickerId }) {
    this.sql.exec('UPDATE stickers SET removed = 1 WHERE id = ? AND uid = ?', String(stickerId), uid);
    const stickers = this.stickersOf(uid);
    this.sendTo([uid], { t: 'stickers', stickers });
    return { stickers };
  },

  // Appels audio / vidéo : le serveur fait juste passer les messages entre les deux appareils
  // (le son et l'image vont directement de l'un à l'autre)
  call(uid, { chatId, kind, data, callId }) {
    const c = this.chatRow(chatId);
    must(c && c.accepted && !c.is_group && this.isMember(chatId, uid) && !this.isTeamChat(c), 'refused');
    must(['ring', 'offer', 'answer', 'ice', 'hangup', 'reject', 'busy', 'accept', 'screen', 'sound'].includes(kind), 'invalid');
    if (kind === 'sound') data = soundInfo(data);
    must(typeof callId === 'string' && ID_RE.test(callId), 'invalid');
    const other = this.memberUids(chatId).find((u) => u !== uid);
    must(other && !this.isBlocked(uid, other), 'blocked');
    const again = kind === 'ring' && !!data?.again; // ça sonne encore (même appel)
    if (kind === 'ring' && !again) must(this.hit(`call:${uid}`, 200, DAY), 'too-many');
    this.sendTo([other], { t: 'call', chatId, from: uid, kind, data: data ?? null, callId });
    // Pour faire sonner quelqu'un qui n'a pas Papote ouvert (une seule notification par appel)
    if (kind === 'ring' && !again) {
      const me = this.one('SELECT username FROM users WHERE uid = ?', uid)?.username || '?';
      this.notify([other], {
        title: `📞 ${me} t'appelle`, body: data?.video ? 'Appel vidéo' : 'Appel audio', chatId, tag: `call-${chatId}`,
      });
    }
    // L'autre décroche sur un appareil : les autres arrêtent de sonner
    if (kind === 'accept' || kind === 'reject') this.sendTo([uid], { t: 'call', chatId, from: uid, kind: 'answered-elsewhere', callId });
  },

  // Appels de groupe : chacun se connecte directement à chacun des autres. Le serveur note
  // qui est dans l'appel et fait passer les messages d'un appareil à un autre (to = à qui).
  gcall(uid, { chatId, kind, callId, to, data }, ws) {
    const c = this.chatRow(chatId);
    must(c && c.is_group && this.isMember(chatId, uid), 'refused');
    must(['join', 'leave', 'decline', 'offer', 'answer', 'ice', 'screen', 'media', 'sound'].includes(kind), 'invalid');
    if (kind === 'sound') data = soundInfo(data);
    must(typeof callId === 'string' && ID_RE.test(callId), 'invalid');
    const att = ws.deserializeAttachment();
    const here = att.gcall?.chatId === chatId && att.gcall.callId === callId;
    if (kind === 'join') {
      // Déjà dans un autre appel de groupe sur cet onglet : on le quitte
      if (att.gcall && att.gcall.chatId !== chatId) {
        const prev = att.gcall.chatId;
        ws.serializeAttachment({ ...att, gcall: null });
        this.sendGcall(prev);
      }
      const info = this.gcallInfo(chatId, ws);
      if (info && !info.members.some((m) => m.uid === uid)) must(info.members.length < GCALL_MAX, 'call-full');
      const rejoin = !!data?.rejoin; // connexion revenue pendant l'appel : on ne refait pas sonner
      if (!info && !rejoin) must(this.hit(`call:${uid}`, 200, DAY), 'too-many');
      const id = info ? info.callId : callId;
      // Le même compte était dans l'appel sur un autre appareil : c'est celui-ci qui le remplace
      for (const other of this.ctx.getWebSockets(uid)) {
        const a = other.deserializeAttachment();
        if (other === ws || a?.gcall?.chatId !== chatId) continue;
        other.serializeAttachment({ ...a, gcall: null });
        try { other.send(JSON.stringify({ t: 'call', group: true, chatId, from: uid, kind: 'replaced', callId: a.gcall.callId })); } catch {}
      }
      ws.serializeAttachment({ ...ws.deserializeAttachment(), gcall: { chatId, callId: id, since: here ? att.gcall.since : Date.now(), video: !!data?.video } });
      const ring = info || rejoin ? null : { from: uid, video: !!data?.video };
      this.sendGcall(chatId, ring ? { ring } : {});
      // Mes autres appareils arrêtent de sonner
      this.sendTo([uid], { t: 'call', group: true, chatId, from: uid, kind: 'answered-elsewhere', callId: id });
      if (ring) {
        const me = this.one('SELECT username FROM users WHERE uid = ?', uid)?.username || '?';
        const others = this.memberUids(chatId).filter((u) => u !== uid && !this.mutedOf(u).includes(chatId));
        this.notify(others, {
          title: `📞 ${me} lance un appel de groupe`, body: `${c.title || 'Groupe'} · ${data?.video ? 'Appel vidéo' : 'Appel audio'}`,
          chatId, tag: `call-${chatId}`,
        });
      }
      return this.gcallInfo(chatId);
    }
    if (kind === 'decline') {
      this.sendTo([uid], { t: 'call', group: true, chatId, from: uid, kind: 'answered-elsewhere', callId });
      return null;
    }
    if (kind === 'leave') {
      if (here) { ws.serializeAttachment({ ...att, gcall: null }); this.sendGcall(chatId, { left: uid }); }
      return null;
    }
    must(here, 'refused');
    must(typeof to === 'string' && to !== uid, 'invalid');
    if (kind === 'media') ws.serializeAttachment({ ...att, gcall: { ...att.gcall, video: !!data?.cam } });
    const str = JSON.stringify({ t: 'call', group: true, chatId, from: uid, kind, data: data ?? null, callId });
    for (const t of this.gcallSockets(chatId)) {
      const a = t.deserializeAttachment();
      if (a.uid === to && a.gcall.callId === callId) { try { t.send(str); } catch {} }
    }
    return null;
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

  // ⭐ Enregistrer un message pour le retrouver plus tard (seulement pour moi)
  star(uid, { chatId, msgId, starred }) {
    must(this.chatRow(chatId) && this.isMember(chatId, uid));
    const r = this.one('SELECT id FROM messages WHERE id = ? AND chat_id = ? AND deleted = 0', String(msgId), chatId);
    must(r, 'not-found');
    if (starred) {
      const n = this.one('SELECT COUNT(*) AS n FROM stars WHERE uid = ?', uid).n;
      must(n < 500, 'too-many-stars');
      this.sql.exec('INSERT OR IGNORE INTO stars (uid, msg_id, chat_id, at) VALUES (?, ?, ?, ?)', uid, r.id, chatId, Date.now());
    } else {
      this.sql.exec('DELETE FROM stars WHERE uid = ? AND msg_id = ?', uid, r.id);
    }
    const stars = this.starsOf(uid);
    this.sendTo([uid], { t: 'stars', stars });
    return { stars };
  },
  // La liste de mes messages enregistrés (de toutes les conversations)
  starred(uid) {
    const rows = this.all(
      this.msgSelect(`m.id IN (SELECT s.msg_id FROM stars s JOIN members mb ON mb.chat_id = s.chat_id AND mb.uid = s.uid
        WHERE s.uid = ?) AND m.deleted = 0 ORDER BY m.at DESC LIMIT 200`), uid,
    );
    const msgs = this.msgPayloads(rows);
    rows.forEach((r, i) => { msgs[i].chatId = r.chat_id; });
    return { msgs };
  },

  // 📌 Épingler un message en haut de la conversation (pour tout le monde) ; msgId null = détacher
  pinMsg(uid, { chatId, msgId }) {
    const c = this.chatRow(chatId);
    must(c && c.accepted && this.isMember(chatId, uid));
    const who = this.one('SELECT username FROM users WHERE uid = ?', uid)?.username || '?';
    if (msgId == null) {
      if (!c.pinned_msg) return;
      this.sql.exec('UPDATE chats SET pinned_msg = NULL WHERE id = ?', chatId);
      this.pushChat(chatId);
      this.sendTo(this.memberUids(chatId), { t: 'notice', chatId, from: uid, text: `${who} a détaché le message épinglé` });
      return;
    }
    const r = this.one(this.msgSelect('m.id = ? AND m.chat_id = ? AND m.deleted = 0'), String(msgId), chatId);
    must(r, 'not-found');
    must(!r.once && !r.expires_at, 'no-pin');
    const pin = { id: r.id, from: r.from_uid, text: this.snippetOf(r), by: uid };
    this.sql.exec('UPDATE chats SET pinned_msg = ? WHERE id = ?', JSON.stringify(pin), chatId);
    this.pushChat(chatId);
    this.sendTo(this.memberUids(chatId), { t: 'notice', chatId, from: uid, text: `📌 ${who} a épinglé un message` });
  },

  // 🗄️ Archiver une conversation (elle sort de la liste, sans être supprimée)
  archive(uid, { chatId, archived }) {
    must(this.chatRow(chatId) && this.isMember(chatId, uid));
    let list = this.archivedOf(uid).filter((id) => id !== chatId && this.isMember(id, uid));
    if (archived) list = [chatId, ...list].slice(0, 300);
    this.sql.exec('UPDATE users SET archived = ? WHERE uid = ?', JSON.stringify(list), uid);
    // Une conversation archivée n'est plus épinglée
    if (archived && this.pinsOf(uid).includes(chatId)) OPS.pin.call(this, uid, { chatId, pinned: false });
    this.sendTo([uid], { t: 'archived', archived: list });
    return { archived: list };
  },

  // ✏️ Donner un surnom à quelqu'un (seulement moi le vois) ; '' = retirer
  nick(uid, { other, nick }) {
    must(typeof other === 'string' && other !== uid && this.one('SELECT 1 AS x FROM users WHERE uid = ?', other), 'not-found');
    nick = typeof nick === 'string' ? nick.trim().replace(/\s+/g, ' ') : '';
    must([...nick].length <= 30, 'too-long');
    const nicks = this.nicksOf(uid);
    if (nick) nicks[other] = nick; else delete nicks[other];
    must(Object.keys(nicks).length <= 300, 'too-many');
    this.sql.exec('UPDATE users SET nicks = ? WHERE uid = ?', JSON.stringify(nicks), uid);
    this.sendTo([uid], { t: 'nicks', nicks });
    return { nicks };
  },

  // ⏰ Programmer un message (envoyé tout seul à l'heure choisie, même Papote fermé)
  schedule(uid, { chatId, text, at }) {
    const c = this.chatRow(chatId);
    must(c && c.accepted && this.isMember(chatId, uid) && !this.isTeamChat(c));
    text = typeof text === 'string' ? text : '';
    must(text.trim().length > 0, 'empty');
    must(text.length <= 10000, 'too-long');
    const now = Date.now();
    must(Number.isInteger(at) && at >= now + 30 * 1000 && at <= now + 60 * DAY, 'bad-time');
    must(this.one('SELECT COUNT(*) AS n FROM scheduled WHERE uid = ?', uid).n < 30, 'too-many-scheduled');
    must(this.hit(`schedule:${uid}`, 200, DAY), 'too-many');
    const id = randomId(20);
    this.sql.exec('INSERT INTO scheduled (id, uid, chat_id, text, at, created_at) VALUES (?, ?, ?, ?, ?, ?)', id, uid, chatId, text, at, now);
    this.scheduleExpiry();
    const list = this.scheduledOf(uid);
    this.sendTo([uid], { t: 'scheduled', list });
    return { id, list };
  },
  unschedule(uid, { schedId }) {
    this.sql.exec('DELETE FROM scheduled WHERE id = ? AND uid = ?', String(schedId), uid);
    const list = this.scheduledOf(uid);
    this.sendTo([uid], { t: 'scheduled', list });
    return { list };
  },
  // Envoyer tout de suite un message programmé
  sendNow(uid, { schedId }) {
    const s = this.one('SELECT * FROM scheduled WHERE id = ? AND uid = ?', String(schedId), uid);
    must(s, 'not-found');
    this.sql.exec('DELETE FROM scheduled WHERE id = ?', s.id);
    const list = this.scheduledOf(uid);
    this.sendTo([uid], { t: 'scheduled', list });
    return OPS.send.call(this, uid, { chatId: s.chat_id, mid: randomId(20), text: s.text });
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
// Comme readSession, mais demande aussi au serveur si la session existe encore
// (déconnecté, nouveau mot de passe ou compte banni = le cookie ne marche plus)
async function liveSession(request, env) {
  const s = await readSession(request, env);
  if (!s) return null;
  return (await env.PAPOTE.getByName('main').sessionOk(s.uid, s.sid)) ? s : null;
}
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

// Serveurs STUN/TURN pour les appels. Avec TURN_KEY_ID et TURN_KEY_API_TOKEN (clé TURN créée
// dans le tableau de bord Cloudflare, rubrique Realtime > TURN Server), on donne aussi le relais TURN.
// Les identifiants valent 24 h ; on les garde 12 h pour ne pas en redemander à chaque appel.
const STUN_ONLY = [{ urls: ['stun:stun.cloudflare.com:3478', 'stun:stun.l.google.com:19302'] }];
let turnCache = null; // { at, servers }
async function turnServers(env) {
  if (!env.TURN_KEY_ID || !env.TURN_KEY_API_TOKEN) return STUN_ONLY;
  if (turnCache && Date.now() - turnCache.at < 12 * HOUR) return turnCache.servers;
  try {
    const r = await fetch(`https://rtc.live.cloudflare.com/v1/turn/keys/${env.TURN_KEY_ID}/credentials/generate-ice-servers`, {
      method: 'POST',
      headers: { Authorization: `Bearer ${env.TURN_KEY_API_TOKEN}`, 'Content-Type': 'application/json' },
      body: JSON.stringify({ ttl: 86400 }),
    });
    if (!r.ok) throw new Error(`turn ${r.status} ${await r.text()}`);
    const d = await r.json();
    // Le port 53 est bloqué par les navigateurs : on l'enlève pour ne pas attendre pour rien
    const servers = (d.iceServers || []).map((s) => ({
      ...s, urls: [].concat(s.urls).filter((u) => !/:53(\?|$)/.test(u)),
    })).filter((s) => s.urls.length);
    if (!servers.length) throw new Error('turn: empty');
    turnCache = { at: Date.now(), servers };
    return servers;
  } catch (err) {
    console.error(err);
    return STUN_ONLY;
  }
}

function json(data, status = 200, headers = {}) {
  return new Response(JSON.stringify(data), {
    status,
    headers: { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store', 'X-Content-Type-Options': 'nosniff', ...headers },
  });
}
function cookieHeader(url, token, maxAge) {
  return `${COOKIE}=${token}; Path=/; HttpOnly; SameSite=Lax; Max-Age=${maxAge}${url.protocol === 'https:' ? '; Secure' : ''}`;
}
async function readJson(request) {
  try { return await request.json(); } catch { return {}; }
}

// Envoie une photo ou un fichier au navigateur (ou seulement un morceau, pour les vidéos qu'on avance).
// once : photo "à voir une fois", jamais gardée en cache. L'accès doit déjà être vérifié !
async function sendBlob(request, env, storeName, id, once = false) {
  if (!once && request.headers.get('If-None-Match') === `"${id}"`) return new Response(null, { status: 304 });

  let start = null;
  let end = null;
  const range = (request.headers.get('Range') || '').match(/^bytes=(\d*)-(\d*)$/);
  if (range && (range[1] || range[2])) {
    if (range[1]) { start = Number(range[1]); end = range[2] ? Number(range[2]) : null; }
    else { start = -Number(range[2]); } // les N derniers octets
  }
  const store = env.BLOBS.getByName(storeName);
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
  if (once) {
    headers['Cache-Control'] = 'no-store';
    delete headers.ETag;
  }
  return new Response(request.method === 'HEAD' ? null : f.data, { status: partial ? 206 : 200, headers });
}

async function route(request, env, url) {
  const path = url.pathname;
  const method = request.method;
  const main = env.PAPOTE.getByName('main');
  const ip = request.headers.get('CF-Connecting-IP') || 'local';

  // Un autre site n'a pas le droit d'agir à ta place
  const origin = request.headers.get('Origin');
  if (method !== 'GET' || path === '/api/ws' || path === '/api/pro/ws') {
    if (origin && origin !== url.origin) return json({ error: 'refused' }, 403);
  }

  if (path === '/api/me' && method === 'GET') {
    const s = await liveSession(request, env);
    return json({ uid: s ? s.uid : null }); // null = pas connecté
  }

  if ((path === '/api/signup' || path === '/api/login') && method === 'POST') {
    const body = await readJson(request);
    const r = path === '/api/signup'
      ? await main.signup({ email: body.email, username: body.username, key: body.key, rules: body.rules, invite: body.invite, ip })
      : await main.login({ email: body.email, key: body.key, ip });
    if (r.error) return json({ error: r.error, reason: r.reason }, r.error === 'too-many' ? 429 : 400);
    return json({ uid: r.uid, username: r.username }, 200, { 'Set-Cookie': cookieHeader(url, r.token, r.maxAge) });
  }

  // Un lien d'invitation est ouvert : qui invite ?
  if (path === '/api/invite-info' && method === 'POST') {
    const body = await readJson(request);
    const r = await main.inviteInfo({ code: body.code });
    return json(r, r.error ? 404 : 200);
  }

  // Se connecter avec un compte de l'ancienne version (Firebase)
  // Recopier l'ancienne version : seulement avec la clé secrète ADMIN_KEY (wrangler secret put ADMIN_KEY)
  if (path === '/api/admin/import' && method === 'POST') {
    const key = env.ADMIN_KEY;
    const given = (request.headers.get('Authorization') || '').replace(/^Bearer /, '');
    if (!key || key.length < 24 || !sameString(given, key)) return json({ error: 'forbidden' }, 403);
    const stats = await main.importFirebase(await readJson(request));
    return json(stats);
  }
  if (path === '/api/migrate' && method === 'POST') {
    const body = await readJson(request);
    const r = await main.migrate({ idToken: body.idToken, email: body.email, key: body.key, ip, origin: url.origin });
    if (r.error) return json({ error: r.error, reason: r.reason }, r.error === 'too-many' ? 429 : 400);
    return json({ uid: r.uid, username: r.username }, 200, { 'Set-Cookie': cookieHeader(url, r.token, r.maxAge) });
  }

  // Mot de passe oublié : envoie un lien par email
  if (path === '/api/forgot' && method === 'POST') {
    const body = await readJson(request);
    const r = await main.forgot({ email: body.email, ip, origin: url.origin });
    if (r.error) return json({ error: r.error }, r.error === 'too-many' ? 429 : 400);
    return json({ ok: true, askAdmin: r.askAdmin || null });
  }
  // Le lien pour changer de mot de passe : à quel compte est-il ?
  if (path === '/api/reset-info' && method === 'POST') {
    const body = await readJson(request);
    const r = await main.resetInfo({ token: body.token });
    if (r.error) return json({ error: r.error }, 400);
    return json(r);
  }
  // Nouveau mot de passe (avec le lien reçu par email)
  if (path === '/api/reset' && method === 'POST') {
    const body = await readJson(request);
    const r = await main.resetPassword({ token: body.token, email: body.email, key: body.key });
    if (r.error) return json({ error: r.error }, 400);
    return json({ uid: r.uid, username: r.username }, 200, { 'Set-Cookie': cookieHeader(url, r.token, r.maxAge) });
  }
  // Papote Pro (la partie travail) : tout est dans pro.js
  if (path.startsWith('/api/pro/')) return proRoute(request, env, url, { json, liveSession, sendBlob });

  // Photo de profil : POST /api/avatar (une image JPEG déjà réduite par le navigateur)
  if (path === '/api/avatar' && method === 'POST') {
    const s = await liveSession(request, env);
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

  // Ajouter un sticker à ma collection : POST /api/sticker?w=...&h=... (image déjà réduite par le navigateur)
  if (path === '/api/sticker' && method === 'POST') {
    const s = await liveSession(request, env);
    if (!s) return json({ error: 'logged-out' }, 401);
    const data = await request.arrayBuffer();
    const type = (request.headers.get('Content-Type') || '').toLowerCase();
    if (!data.byteLength || data.byteLength > AVATAR_MAX) return json({ error: 'too-big' }, 413);
    const r = await main.addSticker(s.uid, { type, w: Number(url.searchParams.get('w')), h: Number(url.searchParams.get('h')) });
    if (r.error) return json({ error: r.error }, 400);
    await env.BLOBS.getByName('stickers').put(r.id, type, 'sticker', data);
    return json(r);
  }
  const sm = path.match(/^\/api\/sticker\/([A-Za-z0-9]{24})$/);
  if (sm && method === 'GET') {
    const s = await readSession(request, env);
    if (!s) return new Response('Connecte-toi.', { status: 401 });
    if (request.headers.get('If-None-Match') === `"${sm[1]}"`) return new Response(null, { status: 304 });
    const f = await env.BLOBS.getByName('stickers').get(sm[1]);
    if (!f || f.bad) return new Response('Introuvable', { status: 404 });
    return new Response(f.data, {
      headers: {
        'Content-Type': f.type, 'Cache-Control': 'private, max-age=31536000, immutable', ETag: `"${sm[1]}"`,
        'X-Content-Type-Options': 'nosniff',
      },
    });
  }

  // Mon fond d'écran perso pour une conversation : POST /api/wall?chat=... / GET /api/wall/{chat}?v=...
  if (path === '/api/wall' && method === 'POST') {
    const s = await liveSession(request, env);
    if (!s) return json({ error: 'logged-out' }, 401);
    const chatId = url.searchParams.get('chat') || '';
    if (!CHAT_RE.test(chatId)) return json({ error: 'invalid' }, 400);
    const data = await request.arrayBuffer();
    const type = (request.headers.get('Content-Type') || '').toLowerCase();
    if (!data.byteLength || data.byteLength > 2 * AVATAR_MAX) return json({ error: 'too-big' }, 413);
    if (!['image/jpeg', 'image/webp', 'image/png'].includes(type)) return json({ error: 'invalid' }, 400);
    if (!(await main.canSetWall(s.uid, chatId))) return json({ error: 'refused' }, 403);
    await env.BLOBS.getByName('walls').put(`${s.uid}_${chatId}`, type, 'wall', data);
    try {
      return json(await main.setChatWall(s.uid, chatId, randomId(8)));
    } catch (err) {
      return json({ error: err?.code || 'refused' }, 400);
    }
  }
  const wm = path.match(/^\/api\/wall\/([A-Za-z0-9_]+)$/);
  if (wm && method === 'GET') {
    const s = await readSession(request, env);
    if (!s) return new Response('Connecte-toi.', { status: 401 });
    if (!CHAT_RE.test(wm[1])) return new Response('Introuvable', { status: 404 });
    const v = url.searchParams.get('v') || '';
    if (v && request.headers.get('If-None-Match') === `"${v}"`) return new Response(null, { status: 304 });
    const f = await env.BLOBS.getByName('walls').get(`${s.uid}_${wm[1]}`);
    if (!f || f.bad) return new Response('Introuvable', { status: 404 });
    return new Response(f.data, {
      headers: {
        'Content-Type': f.type, 'Cache-Control': v ? 'private, max-age=31536000, immutable' : 'private, no-cache',
        ETag: `"${v}"`, 'X-Content-Type-Options': 'nosniff',
      },
    });
  }

  // Chercher des GIF (avec GIPHY, si une clé est configurée) : GET /api/gif?q=...
  if (path === '/api/gif' && method === 'GET') {
    const s = await liveSession(request, env);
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

  // Serveurs pour les appels : GET /api/turn
  // Le relais TURN de Cloudflare fait passer le son et l'image quand les deux appareils
  // ne peuvent pas se parler directement (4G, box, réseau d'école…).
  if (path === '/api/turn' && method === 'GET') {
    const s = await liveSession(request, env);
    if (!s) return json({ error: 'logged-out' }, 401);
    return json({ iceServers: await turnServers(env) }, 200, { 'Cache-Control': 'private, no-store' });
  }

  // Page Contact (sans compte) : envoyer un message, puis lire la réponse avec son code
  if ((path === '/api/contact' || path === '/api/contact-answer') && method === 'POST') {
    const body = await readJson(request);
    const r = path === '/api/contact'
      ? await main.contact({ kind: body.kind, name: body.name, text: body.text, ip })
      : await main.contactAnswer({ code: body.code, ip });
    return json(r, r.error === 'too-many' ? 429 : r.error ? 400 : 200);
  }

  // Télécharger mes données (RGPD) : un fichier JSON
  if (path === '/api/my-data' && method === 'GET') {
    const s = await liveSession(request, env);
    if (!s) return json({ error: 'logged-out' }, 401);
    const data = await main.myData(s.uid);
    if (data.error) return json({ error: data.error }, data.error === 'too-many' ? 429 : 401);
    const mine = [];
    for (let after = 0; ;) {
      const page = await main.myMessages(s.uid, after);
      mine.push(...page.map((x) => x.o));
      if (page.length < 2000) break;
      after = page.at(-1).seq;
    }
    // Et ce qui vient de Papote Pro (s'il s'en sert)
    const pro = env.PRO.getByName('main');
    const proData = await pro.myData(s.uid);
    if (proData) {
      proData.messages_que_j_ai_ecrits = [];
      for (let after = 0; ;) {
        const page = await pro.myMessages(s.uid, after);
        proData.messages_que_j_ai_ecrits.push(...page.map((x) => x.o));
        if (page.length < 2000) break;
        after = page.at(-1).seq;
      }
    }
    const out = {
      a_lire: 'Tout ce que Papote garde sur toi. Les messages écrits par les autres n’y sont pas (ce sont leurs données), ni les signalements encore en cours d’examen (pour protéger la personne qui a signalé). '
        + `Pour ouvrir une photo ou un fichier, ajoute ${url.origin} devant son adresse, dans un navigateur où tu es connecté.`,
      cree_le: new Date().toISOString(), ...data, messages_que_j_ai_ecrits: mine, ...(proData && { papote_pro: proData }),
    };
    return new Response(JSON.stringify(out, null, 2), {
      headers: { 'Content-Type': 'application/json; charset=utf-8', 'Content-Disposition': 'attachment; filename="papote-mes-donnees.json"', 'Cache-Control': 'no-store', 'X-Content-Type-Options': 'nosniff' },
    });
  }

  // Corriger mon email (avec mon mot de passe)
  if (path === '/api/change-email' && method === 'POST') {
    const s = await liveSession(request, env);
    if (!s) return json({ error: 'logged-out' }, 401);
    const body = await readJson(request);
    const r = await main.changeEmail(s.uid, s.sid, { email: body.email, key: body.key, newEmail: body.newEmail, newKey: body.newKey });
    return json(r, r.error === 'too-many' ? 429 : r.error ? 400 : 200);
  }

  // Supprimer mon compte pour toujours (avec mon email et mon mot de passe)
  if (path === '/api/delete-account' && method === 'POST') {
    const s = await liveSession(request, env);
    if (!s) return json({ error: 'logged-out' }, 401);
    const body = await readJson(request);
    const r = await main.deleteSelf(s.uid, { email: body.email, key: body.key });
    if (r.error) return json({ error: r.error }, r.error === 'too-many' ? 429 : r.error === 'logged-out' ? 401 : 400);
    return json({ ok: true }, 200, { 'Set-Cookie': cookieHeader(url, '', 0) });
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
    headers.set('X-Papote-Tz', request.cf?.timezone || '');
    return main.fetch(new Request(url.toString(), { headers }));
  }

  // Envoyer une photo ou un fichier : POST /api/upload?chat=...&kind=image|file&name=...&type=...&w=...&h=...
  if (path === '/api/upload' && method === 'POST') {
    const s = await liveSession(request, env);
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
    // Seulement les membres de la conversation ; photo "à voir une fois" : une seule fois
    const access = await main.blobAccess(s.uid, chatId, id, s.sid);
    if (access.out) return new Response('Connecte-toi pour voir ce fichier.', { status: 401 });
    if (!access.ok) return new Response(access.gone ? 'Photo déjà vue' : 'Introuvable', { status: access.gone ? 410 : 404 });
    return sendBlob(request, env, chatId, id, access.once);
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
