// Papote Pro — le serveur de la partie travail (le site est dans public/pro/).
//
// - Le compte est le MÊME que Papote (même email, même mot de passe, même cookie) : c'est index.js
//   qui vérifie la session. Ici, on ajoute seulement le profil pro (nom complet, poste, horaires…).
// - Tout le reste est à part : les messages d'amis restent dans Papote, les messages de travail
//   restent ici. Rien ne passe de l'un à l'autre.
//
// Les mots du code :
//   espace (space) = une équipe ou une entreprise ; canal (channel) = un sujet de discussion dans l'espace
//   (public, privé, ou message direct « dm ») ; fil (thread) = les réponses sous un message.
import { DurableObject } from 'cloudflare:workers';
import {
  MIN, HOUR, DAY, ID_RE, MAX_UPLOAD, IMAGE_TYPES,
  randomId, cut, Refuse, must, pushSubOk, newVapid, readVapid, sendPush,
  goodTz, tzOffset,
} from './outils.js';

const PAGE = 50;                 // messages chargés à la fois
const TEXT_MAX = 10000;
const ANSWER_MAX = 500; // une réponse écrite dans un sondage
const ANSWERS_EACH = 10; // par personne, quand le sondage en accepte plusieurs
const NOTE_MAX = 60000;
const FILES_MAX = 10;            // fichiers par message
const SPACES_MAX = 20;           // espaces par personne
const MEMBERS_MAX = 200;         // personnes par espace
const CHANNELS_MAX = 300;        // canaux par espace (sans compter les messages directs)
const MEET_SOON = 10 * MIN;      // on prévient avant une réunion prévue
const LOGO_MAX = 300 * 1024;     // logo d'un espace (déjà réduit par le navigateur)
const STEPS_MAX = 30;            // étapes dans une tâche
const SHARE_MAX = 100;           // tâches réparties d'un coup
const HUDDLE_MAX = 8;            // réunion : chacun envoie son image à chacun, au-delà ça rame
const KEEP_EVIDENCE = 365 * DAY; // fichier d'un message signalé (pareil que Papote)
const RANK = { member: 0, admin: 1, owner: 2 };
const COLORS = ['sapin', 'brique', 'ocre', 'marine', 'prune', 'olive', 'ardoise', 'framboise'];
const REASONS = ['enfant', 'harcelement', 'intime', 'menace', 'haine', 'autre'];

// Le nom d'un canal : « Projet Été » → « projet-été »
function channelName(s) {
  return String(s || '').normalize('NFC').trim().toLowerCase().replace(/^#+/, '').replace(/\s+/g, '-')
    .replace(/[^\p{L}\p{N}_-]/gu, '').replace(/-{2,}/g, '-').replace(/^-+|-+$/g, '').slice(0, 40);
}
// Pour chercher sans s'occuper des accents ni des majuscules
function plain(s) {
  return String(s || '').normalize('NFD').replace(/\p{M}/gu, '').toLowerCase();
}
function line(v, n) { return typeof v === 'string' ? v.replace(/\s+/g, ' ').trim().slice(0, n) : ''; }
// Quel jour (1 = lundi … 7 = dimanche) et quelle minute de la journée est-il chez cette personne ?
function localTime(tz, at = Date.now()) {
  const p = Object.fromEntries(new Intl.DateTimeFormat('en-GB', {
    timeZone: tz || 'Europe/Paris', weekday: 'short', hour: '2-digit', minute: '2-digit', hour12: false,
  }).formatToParts(at).map((x) => [x.type, x.value]));
  return { day: ['Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat', 'Sun'].indexOf(p.weekday) + 1, min: (Number(p.hour) % 24) * 60 + Number(p.minute) };
}
// La prochaine fois, à la même heure là-bas (même si on passe à l'heure d'été entre-temps)
function nextTime(at, repeat, tz) {
  const add = (t, days) => { const x = t + days * DAY; return x + tzOffset(tz, t) - tzOffset(tz, x); };
  if (repeat === 'week') return add(at, 7);
  let t = add(at, 1);
  while (localTime(tz, t).day > 5) t = add(t, 1); // « du lundi au vendredi »
  return t;
}
function atWork(u, at = Date.now()) {
  const t = localTime(u.tz, at);
  if (!String(u.work_days).includes(String(t.day))) return false;
  return u.work_start <= u.work_end ? t.min >= u.work_start && t.min < u.work_end : t.min >= u.work_start || t.min < u.work_end;
}

export class Pro extends DurableObject {
  constructor(ctx, env) {
    super(ctx, env);
    this.sql = ctx.storage.sql;
    this.vapid = null;
    this.origin = null;
    ctx.blockConcurrencyWhile(async () => { this.migrate(); await this.loadVapid(); this.plan(); });
    ctx.setWebSocketAutoResponse(new WebSocketRequestResponsePair('ping', 'pong'));
  }
  all(q, ...args) { return this.sql.exec(q, ...args).toArray(); }
  one(q, ...args) { return this.all(q, ...args)[0] || null; }
  run(q, ...args) { this.sql.exec(q, ...args); }

  migrate() {
    const s = this.sql;
    s.exec(`CREATE TABLE IF NOT EXISTS meta (key TEXT PRIMARY KEY, value TEXT NOT NULL)`);
    s.exec(`CREATE TABLE IF NOT EXISTS limits (key TEXT PRIMARY KEY, count INTEGER NOT NULL, reset_at INTEGER NOT NULL)`);
    // Le profil pro. Le pseudo et la photo viennent de Papote (recopiés à chaque connexion).
    s.exec(`CREATE TABLE IF NOT EXISTS people (
      uid TEXT PRIMARY KEY, username TEXT NOT NULL, avatar TEXT,
      name TEXT NOT NULL DEFAULT '', title TEXT NOT NULL DEFAULT '', company TEXT NOT NULL DEFAULT '',
      phone TEXT NOT NULL DEFAULT '', bio TEXT NOT NULL DEFAULT '', tz TEXT NOT NULL DEFAULT 'Europe/Paris',
      work_start INTEGER NOT NULL DEFAULT 540, work_end INTEGER NOT NULL DEFAULT 1080, work_days TEXT NOT NULL DEFAULT '12345',
      quiet INTEGER NOT NULL DEFAULT 0, notif_off INTEGER NOT NULL DEFAULT 0, dnd_until INTEGER NOT NULL DEFAULT 0,
      emoji TEXT NOT NULL DEFAULT '', status TEXT NOT NULL DEFAULT '', status_until INTEGER,
      created_at INTEGER NOT NULL, last_seen INTEGER NOT NULL DEFAULT 0
    )`);
    s.exec(`CREATE TABLE IF NOT EXISTS push_subs (
      endpoint TEXT PRIMARY KEY, uid TEXT NOT NULL, sid TEXT NOT NULL, p256dh TEXT NOT NULL, auth TEXT NOT NULL, created_at INTEGER NOT NULL
    )`);
    s.exec(`CREATE INDEX IF NOT EXISTS push_uid ON push_subs(uid)`);
    s.exec(`CREATE TABLE IF NOT EXISTS spaces (
      id TEXT PRIMARY KEY, name TEXT NOT NULL, about TEXT NOT NULL DEFAULT '', color TEXT NOT NULL,
      code TEXT NOT NULL UNIQUE, invite TEXT NOT NULL DEFAULT 'all', created_by TEXT NOT NULL, created_at INTEGER NOT NULL
    )`);
    s.exec(`CREATE TABLE IF NOT EXISTS space_members (
      space_id TEXT NOT NULL, uid TEXT NOT NULL, role TEXT NOT NULL, joined_at INTEGER NOT NULL, PRIMARY KEY (space_id, uid)
    )`);
    s.exec(`CREATE INDEX IF NOT EXISTS sm_uid ON space_members(uid)`);
    // Le poste et l'entreprise dans cet espace-là (vide : ceux du profil)
    for (const col of ['title', 'company']) this.addColumn('space_members', col, `TEXT NOT NULL DEFAULT ''`);
    this.addColumn('spaces', 'logo', 'TEXT'); // la version du logo (l'image est dans BLOBS)
    // Une invitation pour une seule personne (un ami de Papote) : son lien ne marche que pour elle
    s.exec(`CREATE TABLE IF NOT EXISTS invites (
      code TEXT PRIMARY KEY, space_id TEXT NOT NULL, uid TEXT NOT NULL, by_uid TEXT NOT NULL, at INTEGER NOT NULL, UNIQUE (space_id, uid)
    )`);
    s.exec(`CREATE INDEX IF NOT EXISTS invites_uid ON invites(uid)`);
    s.exec(`CREATE TABLE IF NOT EXISTS channels (
      id TEXT PRIMARY KEY, space_id TEXT NOT NULL, kind TEXT NOT NULL, name TEXT NOT NULL DEFAULT '', topic TEXT NOT NULL DEFAULT '',
      auto INTEGER NOT NULL DEFAULT 0 /* 1 : les nouveaux y entrent tout seuls ; 2 : pareil, et on ne peut pas le quitter */, dm_key TEXT UNIQUE, created_by TEXT, created_at INTEGER NOT NULL, archived_at INTEGER,
      last_at INTEGER NOT NULL DEFAULT 0, note TEXT NOT NULL DEFAULT '', note_rev INTEGER NOT NULL DEFAULT 0, note_by TEXT, note_at INTEGER
    )`);
    s.exec(`CREATE INDEX IF NOT EXISTS channels_space ON channels(space_id)`);
    s.exec(`CREATE TABLE IF NOT EXISTS channel_members (
      channel_id TEXT NOT NULL, uid TEXT NOT NULL, read_seq INTEGER NOT NULL DEFAULT 0,
      notif TEXT NOT NULL DEFAULT 'all', starred INTEGER NOT NULL DEFAULT 0, PRIMARY KEY (channel_id, uid)
    )`);
    s.exec(`CREATE INDEX IF NOT EXISTS cm_uid ON channel_members(uid)`);
    s.exec(`CREATE TABLE IF NOT EXISTS messages (
      seq INTEGER PRIMARY KEY AUTOINCREMENT, id TEXT NOT NULL UNIQUE, channel_id TEXT NOT NULL, uid TEXT NOT NULL,
      kind TEXT NOT NULL DEFAULT 'text', text TEXT NOT NULL, norm TEXT NOT NULL DEFAULT '', data TEXT, mentions TEXT,
      parent_id TEXT, replies INTEGER NOT NULL DEFAULT 0, last_reply INTEGER, at INTEGER NOT NULL, edited_at INTEGER,
      deleted INTEGER NOT NULL DEFAULT 0, pinned_by TEXT, pinned_at INTEGER
    )`);
    s.exec(`CREATE INDEX IF NOT EXISTS msg_channel ON messages(channel_id, parent_id, seq)`);
    s.exec(`CREATE INDEX IF NOT EXISTS msg_parent ON messages(parent_id, seq)`);
    s.exec(`CREATE INDEX IF NOT EXISTS msg_uid ON messages(uid, seq)`);
    s.exec(`CREATE TABLE IF NOT EXISTS follows (msg_id TEXT NOT NULL, uid TEXT NOT NULL, read_seq INTEGER NOT NULL DEFAULT 0, PRIMARY KEY (msg_id, uid))`);
    s.exec(`CREATE INDEX IF NOT EXISTS follows_uid ON follows(uid)`);
    s.exec(`CREATE TABLE IF NOT EXISTS reactions (msg_id TEXT NOT NULL, uid TEXT NOT NULL, emoji TEXT NOT NULL, at INTEGER NOT NULL, PRIMARY KEY (msg_id, uid, emoji))`);
    s.exec(`CREATE TABLE IF NOT EXISTS votes (msg_id TEXT NOT NULL, uid TEXT NOT NULL, opt INTEGER NOT NULL, PRIMARY KEY (msg_id, uid, opt))`);
    // Sondage à réponse libre : ce que chacun a écrit
    const answersTable = '(id TEXT PRIMARY KEY, msg_id TEXT NOT NULL, uid TEXT NOT NULL, text TEXT NOT NULL, at INTEGER NOT NULL)';
    s.exec(`CREATE TABLE IF NOT EXISTS poll_answers ${answersTable}`);
    // La première version n'acceptait qu'une réponse par personne : on recopie dans une table sans cette limite
    if (this.one(`SELECT 1 AS x FROM sqlite_master WHERE type = 'table' AND name = 'poll_answers' AND sql LIKE '%UNIQUE%'`)) {
      s.exec('ALTER TABLE poll_answers RENAME TO poll_answers_old');
      s.exec(`CREATE TABLE poll_answers ${answersTable}`);
      s.exec('INSERT INTO poll_answers (id, msg_id, uid, text, at) SELECT id, msg_id, uid, text, at FROM poll_answers_old ORDER BY at, rowid');
      s.exec('DROP TABLE poll_answers_old');
    }
    s.exec(`CREATE INDEX IF NOT EXISTS poll_answers_uid ON poll_answers(uid)`);
    s.exec(`CREATE INDEX IF NOT EXISTS poll_answers_msg ON poll_answers(msg_id)`);
    s.exec(`CREATE TABLE IF NOT EXISTS files (
      id TEXT PRIMARY KEY, channel_id TEXT NOT NULL, uid TEXT NOT NULL, msg_id TEXT, name TEXT NOT NULL, type TEXT NOT NULL,
      size INTEGER NOT NULL, w INTEGER, h INTEGER, at INTEGER NOT NULL
    )`);
    s.exec(`CREATE INDEX IF NOT EXISTS files_msg ON files(msg_id)`);
    s.exec(`CREATE INDEX IF NOT EXISTS files_channel ON files(channel_id, at)`);
    s.exec(`CREATE TABLE IF NOT EXISTS evidence (file_id TEXT PRIMARY KEY, channel_id TEXT NOT NULL, msg_id TEXT NOT NULL, at INTEGER NOT NULL)`);
    // Activité : on m'a mentionné, répondu, confié une tâche, mis une réaction…
    s.exec(`CREATE TABLE IF NOT EXISTS activity (
      id INTEGER PRIMARY KEY AUTOINCREMENT, uid TEXT NOT NULL, space_id TEXT NOT NULL, kind TEXT NOT NULL, actor TEXT NOT NULL,
      channel_id TEXT, msg_id TEXT, msg_seq INTEGER, task_id TEXT, text TEXT NOT NULL DEFAULT '', at INTEGER NOT NULL, seen INTEGER NOT NULL DEFAULT 0
    )`);
    s.exec(`CREATE INDEX IF NOT EXISTS activity_uid ON activity(uid, space_id, id)`);
    s.exec(`CREATE INDEX IF NOT EXISTS activity_msg ON activity(msg_id)`);
    s.exec(`CREATE TABLE IF NOT EXISTS saved (uid TEXT NOT NULL, msg_id TEXT NOT NULL, at INTEGER NOT NULL, PRIMARY KEY (uid, msg_id))`);
    s.exec(`CREATE TABLE IF NOT EXISTS reminders (
      id TEXT PRIMARY KEY, uid TEXT NOT NULL, space_id TEXT NOT NULL, channel_id TEXT, msg_id TEXT, text TEXT NOT NULL,
      at INTEGER NOT NULL, fired INTEGER NOT NULL DEFAULT 0
    )`);
    s.exec(`CREATE TABLE IF NOT EXISTS scheduled (
      id TEXT PRIMARY KEY, uid TEXT NOT NULL, channel_id TEXT NOT NULL, text TEXT NOT NULL, at INTEGER NOT NULL, created_at INTEGER NOT NULL
    )`);
    s.exec(`CREATE TABLE IF NOT EXISTS tasks (
      id TEXT PRIMARY KEY, space_id TEXT NOT NULL, channel_id TEXT, msg_id TEXT, title TEXT NOT NULL, details TEXT NOT NULL DEFAULT '',
      state TEXT NOT NULL DEFAULT 'todo', priority INTEGER NOT NULL DEFAULT 1, assignee TEXT, due TEXT,
      created_by TEXT, created_at INTEGER NOT NULL, done_at INTEGER, pos REAL NOT NULL
    )`);
    s.exec(`CREATE INDEX IF NOT EXISTS tasks_space ON tasks(space_id)`);
    this.addColumn('tasks', 'steps', `TEXT NOT NULL DEFAULT '[]'`); // les étapes : [{ id, t, ok }]
    // Réunions prévues. Celle qui se répète avance toute seule à la fois suivante (at = la prochaine).
    s.exec(`CREATE TABLE IF NOT EXISTS meets (
      id TEXT PRIMARY KEY, space_id TEXT NOT NULL, channel_id TEXT NOT NULL, msg_id TEXT, title TEXT NOT NULL, details TEXT NOT NULL DEFAULT '',
      at INTEGER NOT NULL, mins INTEGER NOT NULL, repeat TEXT NOT NULL DEFAULT '', tz TEXT NOT NULL, told INTEGER NOT NULL DEFAULT 0,
      created_by TEXT, created_at INTEGER NOT NULL
    )`);
    s.exec(`CREATE INDEX IF NOT EXISTS meets_channel ON meets(channel_id, at)`);
    s.exec(`CREATE TABLE IF NOT EXISTS meet_answers (meet_id TEXT NOT NULL, uid TEXT NOT NULL, yes INTEGER NOT NULL, PRIMARY KEY (meet_id, uid))`);
  }
  addColumn(table, col, def) {
    if (!this.one('SELECT 1 AS x FROM pragma_table_info(?) WHERE name = ?', table, col)) this.sql.exec(`ALTER TABLE ${table} ADD COLUMN ${col} ${def}`);
  }

  async loadVapid() {
    let row = this.one(`SELECT value FROM meta WHERE key = 'vapid'`);
    if (!row) {
      row = { value: await newVapid() };
      this.run(`INSERT INTO meta (key, value) VALUES ('vapid', ?)`, row.value);
    }
    this.vapid = await readVapid(row.value);
    this.origin = this.one(`SELECT value FROM meta WHERE key = 'origin'`)?.value || null;
  }

  // Compte les essais. false = trop d'essais.
  hit(key, max, windowMs) {
    const now = Date.now();
    const row = this.one('SELECT count, reset_at FROM limits WHERE key = ?', key);
    if (!row || row.reset_at < now) { this.run('INSERT OR REPLACE INTO limits (key, count, reset_at) VALUES (?, 1, ?)', key, now + windowMs); return true; }
    if (row.count >= max) return false;
    this.run('UPDATE limits SET count = count + 1 WHERE key = ?', key);
    return true;
  }

  // ---------- Connexion en direct (WebSocket) ----------
  // index.js a déjà vérifié la session : il nous dit qui c'est.
  async fetch(request) {
    if (request.headers.get('Upgrade') !== 'websocket') return new Response('WebSocket attendue', { status: 426 });
    const h = (k) => request.headers.get(`X-Papote-${k}`) || '';
    const uid = h('Uid');
    const [client, server] = Object.values(new WebSocketPair());
    this.run(
      `INSERT INTO people (uid, username, avatar, created_at) VALUES (?, ?, ?, ?)
       ON CONFLICT (uid) DO UPDATE SET username = excluded.username, avatar = excluded.avatar`,
      uid, h('Username'), h('Avatar') || null, Date.now(),
    );
    const origin = new URL(request.url).origin;
    if (origin !== this.origin) { this.origin = origin; this.run(`INSERT OR REPLACE INTO meta (key, value) VALUES ('origin', ?)`, origin); }
    this.ctx.acceptWebSocket(server, [uid]);
    const was = this.isOnline(uid, server);
    server.serializeAttachment({ uid, sid: h('Sid'), away: false, hidden: false });
    server.send(JSON.stringify({ t: 'ready', ...this.stateFor(uid), rulesOk: h('Rules') === '1' }));
    if (!was) this.sendOnline(uid);
    return new Response(null, { status: 101, webSocket: client });
  }

  async webSocketMessage(ws, raw) {
    if (typeof raw !== 'string' || raw.length > 300000) return;
    let msg;
    try { msg = JSON.parse(raw); } catch { return; }
    const att = ws.deserializeAttachment();
    if (!att?.uid || !msg || typeof msg !== 'object') return;
    const reply = (data) => { try { ws.send(JSON.stringify({ re: msg.id, ...data })); } catch {} };
    const op = Object.hasOwn(OPS, msg.op) ? OPS[msg.op] : null;
    if (!op) return reply({ error: 'unknown' });
    try {
      let data = op.call(this, att.uid, msg, ws);
      if (data && typeof data.then === 'function') data = await data;
      reply({ ok: true, data: data ?? null });
    } catch (err) {
      if (err instanceof Refuse) reply({ error: err.code });
      else { console.error('pro', msg.op, err); reply({ error: 'server' }); }
    }
  }
  async webSocketClose(ws) { this.gone(ws); }
  async webSocketError(ws) { this.gone(ws); }
  gone(ws) {
    const att = ws.deserializeAttachment();
    try { ws.close(1000, 'bye'); } catch {}
    if (att?.huddle) this.sendHuddle(att.huddle.channelId, ws);
    if (att?.uid && !att.away && !this.isOnline(att.uid, ws)) this.sendOnline(att.uid, ws);
  }

  sendTo(uids, obj) {
    const str = JSON.stringify(obj);
    for (const uid of new Set(uids)) for (const ws of this.ctx.getWebSockets(uid)) { try { ws.send(str); } catch {} }
  }
  isOnline(uid, except = null) {
    return this.ctx.getWebSockets(uid).some((ws) => ws !== except && ws.readyState === 1 && !ws.deserializeAttachment()?.away);
  }
  hasVisibleTab(uid) {
    return this.ctx.getWebSockets(uid).some((ws) => ws.readyState === 1 && !ws.deserializeAttachment()?.hidden);
  }
  sendOnline(uid, except = null) {
    const online = this.isOnline(uid, except);
    if (!online) this.run('UPDATE people SET last_seen = ? WHERE uid = ?', Date.now(), uid);
    this.sendTo(this.colleagues(uid), { t: 'online', uid, online, lastSeen: Date.now() });
  }

  // ---------- Ce que Papote (index.js) nous demande ----------
  // Déconnecté, nouveau mot de passe ou compte suspendu dans Papote : pareil ici
  signOut({ uid = null, sid = null, keepSid = null, code = 4001 }) {
    for (const ws of uid ? this.ctx.getWebSockets(uid) : this.ctx.getWebSockets()) {
      const a = ws.deserializeAttachment();
      if ((sid && a?.sid !== sid) || (keepSid && a?.sid === keepSid)) continue;
      try { ws.close(code, 'logged-out'); } catch {}
    }
    if (sid) this.run('DELETE FROM push_subs WHERE sid = ?', sid);
    else if (uid) this.run('DELETE FROM push_subs WHERE uid = ? AND sid != ?', uid, keepSid || '');
    if (code === 4003) this.run('DELETE FROM scheduled WHERE uid = ?', uid);
  }
  setAvatar(uid, avatar) {
    this.run('UPDATE people SET avatar = ? WHERE uid = ?', avatar, uid);
    this.sendPerson(uid);
  }
  // Compte supprimé dans Papote : son profil, ses messages et ses fichiers disparaissent aussi ici.
  // Les espaces continuent sans lui (le plus ancien admin ou membre devient propriétaire).
  forget(uid) {
    const mates = this.colleagues(uid).filter((u) => u !== uid);
    for (const ws of this.ctx.getWebSockets(uid)) { try { ws.close(4004, 'deleted'); } catch {} }
    for (const m of this.all('SELECT space_id, role FROM space_members WHERE uid = ?', uid)) this.removeFromSpace(m.space_id, uid);
    // Aussi ses messages dans les espaces qu'il avait déjà quittés
    for (const r of this.all('SELECT * FROM messages WHERE uid = ? AND deleted = 0', uid)) this.wipe(r);
    for (const f of this.all('SELECT * FROM files WHERE uid = ?', uid)) this.dropFile(f);
    const answered = this.all('SELECT DISTINCT m.id, m.channel_id FROM poll_answers a JOIN messages m ON m.id = a.msg_id WHERE a.uid = ?', uid);
    for (const t of ['push_subs', 'follows', 'reactions', 'votes', 'poll_answers', 'activity', 'saved', 'reminders', 'scheduled', 'channel_members', 'meet_answers']) {
      this.run(`DELETE FROM ${t} WHERE uid = ?`, uid);
    }
    for (const r of answered) this.sendUpdate(r);
    this.dropActivity('actor = ?', uid);
    this.dropInvites('uid = ? OR by_uid = ?', uid, uid);
    this.run('UPDATE tasks SET created_by = NULL WHERE created_by = ?', uid);
    this.run('UPDATE channels SET note_by = NULL WHERE note_by = ?', uid);
    this.run('UPDATE meets SET created_by = NULL WHERE created_by = ?', uid);
    this.run('DELETE FROM people WHERE uid = ?', uid);
    this.sendTo(mates, { t: 'personGone', uid });
  }
  // Mes données (RGPD)
  myData(uid) {
    const u = this.one('SELECT * FROM people WHERE uid = ?', uid);
    if (!u) return null;
    const D = (t) => (t ? new Date(t).toISOString() : null);
    const chan = (id) => { const c = this.one('SELECT kind, name FROM channels WHERE id = ?', id); return c ? (c.kind === 'dm' ? 'message direct' : `#${c.name}`) : null; };
    return {
      profil: {
        nom: u.name, poste: u.title, entreprise: u.company, telephone: u.phone, bio: u.bio, fuseau_horaire: u.tz,
        statut: `${u.emoji} ${u.status}`.trim(), jours_travailles: u.work_days, debut_minutes: u.work_start, fin_minutes: u.work_end,
        notifications_seulement_pendant_mes_horaires: !!u.quiet, inscription: D(u.created_at), derniere_visite: D(u.last_seen),
      },
      espaces: this.all('SELECT s.name, m.role, m.title, m.company, m.joined_at FROM space_members m JOIN spaces s ON s.id = m.space_id WHERE m.uid = ?', uid)
        .map((s) => ({ nom: s.name, role: s.role, poste: s.title || u.title, entreprise: s.company || u.company, depuis: D(s.joined_at) })),
      invitations_recues: this.invitesFor(uid).map((i) => ({ espace: i.name, par: i.by, le: D(i.at) })),
      canaux: this.all('SELECT channel_id, notif, starred FROM channel_members WHERE uid = ?', uid).map((c) => ({ canal: chan(c.channel_id), notifications: c.notif, favori: !!c.starred })),
      taches: this.all('SELECT * FROM tasks WHERE created_by = ? OR assignee = ?', uid, uid).map((t) => ({
        titre: t.title, details: t.details, etapes: JSON.parse(t.steps).map((x) => ({ texte: x.t, fait: x.ok })), etat: t.state, echeance: t.due, creee_par_moi: t.created_by === uid, pour_moi: t.assignee === uid, le: D(t.created_at),
      })),
      reunions_prevues: this.all('SELECT m.*, a.yes FROM meets m LEFT JOIN meet_answers a ON a.meet_id = m.id AND a.uid = ? WHERE m.created_by = ? OR a.uid IS NOT NULL', uid, uid).map((m) => ({
        titre: m.title, details: m.details, le: D(m.at), minutes: m.mins, canal: chan(m.channel_id), creee_par_moi: m.created_by === uid, ma_reponse: m.yes == null ? null : m.yes ? 'je viens' : 'je ne viens pas',
      })),
      reactions: this.all('SELECT msg_id AS message, emoji FROM reactions WHERE uid = ?', uid),
      votes: this.all('SELECT msg_id AS message, opt AS reponse FROM votes WHERE uid = ?', uid),
      reponses_ecrites_aux_sondages: this.all('SELECT a.text, a.at, m.text AS q, m.channel_id FROM poll_answers a JOIN messages m ON m.id = a.msg_id WHERE a.uid = ?', uid).map((a) => ({ question: a.q, canal: chan(a.channel_id), ma_reponse: a.text, le: D(a.at) })),
      messages_gardes: this.all('SELECT msg_id AS message FROM saved WHERE uid = ?', uid).map((x) => x.message),
      rappels: this.all('SELECT text, at FROM reminders WHERE uid = ?', uid).map((r) => ({ texte: r.text, pour_le: D(r.at) })),
      messages_programmes: this.all('SELECT text, at, channel_id FROM scheduled WHERE uid = ?', uid).map((r) => ({ canal: chan(r.channel_id), texte: r.text, pour_le: D(r.at) })),
      appareils_avec_notifications: this.all('SELECT endpoint, created_at FROM push_subs WHERE uid = ?', uid).map((x) => ({ service: new URL(x.endpoint).hostname, depuis: D(x.created_at) })),
    };
  }
  myMessages(uid, after) {
    return this.all(
      `SELECT m.seq, m.id, m.text, m.at, m.edited_at, m.data, m.kind AS what, m.parent_id, m.channel_id, c.kind, c.name, s.name AS space FROM messages m
       JOIN channels c ON c.id = m.channel_id JOIN spaces s ON s.id = c.space_id
       WHERE m.uid = ? AND m.deleted = 0 AND m.kind != 'system' AND m.seq > ? ORDER BY m.seq LIMIT 2000`, uid, after,
    ).map((m) => ({
      seq: m.seq,
      o: {
        id: m.id, espace: m.space, canal: m.kind === 'dm' ? 'message direct' : `#${m.name}`, le: new Date(m.at).toISOString(), texte: m.text,
        ...(m.edited_at ? { modifie_le: new Date(m.edited_at).toISOString() } : {}), ...(m.parent_id ? { reponse_a: m.parent_id } : {}),
        ...(m.what === 'poll' ? { sondage: JSON.parse(m.data) } : m.what === 'meet' ? { reunion_prevue: true } : {}),
        fichiers: this.all('SELECT id, name, type, size FROM files WHERE msg_id = ?', m.id).map((f) => ({ adresse: `/api/pro/file/${m.channel_id}/${f.id}`, nom: f.name, type: f.type, taille: f.size })),
      },
    }));
  }

  // Un message Pro signalé : ce que le tableau de bord admin de Papote a besoin de savoir
  reportState(ids) {
    const out = {};
    for (const id of ids) {
      const m = this.one('SELECT deleted FROM messages WHERE id = ?', id) || this.one('SELECT 0 AS deleted FROM poll_answers WHERE id = ?', id);
      const kept = this.all('SELECT e.file_id, f.id FROM evidence e LEFT JOIN files f ON f.id = e.file_id WHERE e.msg_id = ?', id);
      out[id] = { gone: !m || !!m.deleted, kept: kept.length > 0, canDrop: kept.some((k) => !k.id) };
    }
    return out;
  }
  adminWipe(id) {
    const a = this.one('SELECT * FROM poll_answers WHERE id = ?', id);
    if (a) { this.wipeAnswer(a); return { from: a.uid, at: a.at }; }
    const r = this.one('SELECT * FROM messages WHERE id = ? AND deleted = 0', id);
    if (!r) return null;
    this.wipe(r);
    return { from: r.uid, at: r.at };
  }
  async dropEvidence(id) {
    const rows = this.all('SELECT * FROM evidence WHERE msg_id = ? AND file_id NOT IN (SELECT id FROM files)', id);
    for (const e of rows) {
      await this.store(e.channel_id).del(e.file_id);
      this.run('DELETE FROM evidence WHERE file_id = ?', e.file_id);
    }
    return rows.length;
  }

  // ---------- Fichiers ----------
  store(channelId) { return this.env.BLOBS.getByName(`pro_${channelId}`); }
  registerFile(uid, channelId, meta) {
    try { this.chan(uid, channelId, true); } catch { return { error: 'refused' }; }
    if (!this.hit(`upload:${uid}`, 500, DAY)) return { error: 'too-many' };
    let type = String(meta.type || '').toLowerCase();
    if (!/^[a-z0-9.+-]+\/[a-z0-9.+-]+$/.test(type) || type.length > 100) type = 'application/octet-stream';
    if (!Number.isInteger(meta.size) || meta.size <= 0 || meta.size > MAX_UPLOAD) return { error: 'too-big' };
    const dim = (n) => (IMAGE_TYPES.includes(type) && Number.isInteger(n) && n > 0 && n < 20000 ? n : null);
    const name = line(meta.name, 200) || 'fichier';
    const id = randomId(24);
    this.run('INSERT INTO files (id, channel_id, uid, name, type, size, w, h, at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)',
      id, channelId, uid, name, type, meta.size, dim(meta.w), dim(meta.h), Date.now());
    return { id, name, type };
  }
  fileAccess(uid, channelId, id) {
    try { this.chan(uid, channelId); } catch { return false; }
    const f = this.one('SELECT uid, msg_id FROM files WHERE id = ? AND channel_id = ?', id, channelId);
    return !!f && (!!f.msg_id || f.uid === uid);
  }
  dropFile(f) {
    this.run('DELETE FROM files WHERE id = ?', f.id);
    if (this.one('SELECT 1 AS x FROM evidence WHERE file_id = ?', f.id)) return; // preuve d'un signalement : gardée, cachée
    this.store(f.channel_id).del(f.id).catch((err) => console.error('blob', err));
  }

  // ---------- Notifications ----------
  notify(uids, data) {
    for (const uid of new Set(uids)) {
      const u = this.one('SELECT * FROM people WHERE uid = ?', uid);
      if (!u || u.notif_off || u.dnd_until > Date.now() || (u.quiet && !atWork(u)) || this.hasVisibleTab(uid)) continue;
      for (const s of this.all('SELECT * FROM push_subs WHERE uid = ?', uid)) {
        const contact = this.env.MAIL_FROM ? `mailto:${this.env.MAIL_FROM}` : (this.origin || 'https://papote.workers.dev');
        sendPush(this.vapid, contact, s, data)
          .then((ok) => { if (!ok) this.run('DELETE FROM push_subs WHERE endpoint = ?', s.endpoint); })
          .catch((err) => console.error('push', err));
      }
    }
  }
  addActivity(uid, a) {
    this.run('INSERT INTO activity (uid, space_id, kind, actor, channel_id, msg_id, msg_seq, task_id, text, at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)',
      uid, a.spaceId, a.kind, a.actor, a.channelId || null, a.msgId || null, a.msgSeq || null, a.taskId || null, cut(a.text || '', 200), Date.now());
    this.sendActivity(uid, a.spaceId);
  }
  unseen(uid, spaceId) { return this.one('SELECT COUNT(*) AS n FROM activity WHERE uid = ? AND space_id = ? AND seen = 0', uid, spaceId).n; }
  sendActivity(uid, spaceId) { this.sendTo([uid], { t: 'activity', spaceId, n: this.unseen(uid, spaceId) }); }
  // Ce n'est plus d'actualité (réaction retirée, tâche supprimée…) : le compteur de ceux qui ne l'avaient pas vu redescend
  dropActivity(where, ...args) {
    const told = this.all(`SELECT DISTINCT uid, space_id FROM activity WHERE seen = 0 AND ${where}`, ...args);
    this.run(`DELETE FROM activity WHERE ${where}`, ...args);
    for (const t of told) this.sendActivity(t.uid, t.space_id);
  }

  // ---------- Réveils : messages programmés, rappels, statuts qui s'effacent, ménage ----------
  plan() {
    const next = [
      this.one('SELECT MIN(at) AS t FROM scheduled')?.t, this.one('SELECT MIN(at) AS t FROM reminders WHERE fired = 0')?.t,
      this.one('SELECT MIN(status_until) AS t FROM people WHERE status_until IS NOT NULL')?.t,
      this.one('SELECT MIN(at) - ? AS t FROM meets WHERE told = 0', MEET_SOON)?.t,
      this.one(`SELECT MIN(at + mins * 60000) AS t FROM meets WHERE repeat != ''`)?.t,
    ].filter(Boolean).reduce((x, y) => Math.min(x, y), Date.now() + DAY);
    this.ctx.storage.getAlarm().then((cur) => {
      if (!cur || cur > next) return this.ctx.storage.setAlarm(Math.max(next, Date.now() + 500));
    }).catch((err) => console.error('alarm', err));
  }
  async alarm() {
    const now = Date.now();
    for (const r of this.all('SELECT * FROM scheduled WHERE at <= ? ORDER BY at LIMIT 200', now)) {
      this.run('DELETE FROM scheduled WHERE id = ?', r.id);
      try { this.post(r.uid, { channelId: r.channel_id, mid: r.id, text: r.text }, { far: true }); } catch (err) {
        if (!(err instanceof Refuse)) console.error('scheduled', err);
        // Canal archivé ou quitté entre-temps : on le dit, au lieu de perdre le message en silence
        const c = this.one('SELECT space_id, name FROM channels WHERE id = ?', r.channel_id);
        if (c && this.role(c.space_id, r.uid)) {
          this.run('INSERT INTO reminders (id, uid, space_id, text, at) VALUES (?, ?, ?, ?, ?)', randomId(20), r.uid, c.space_id,
            cut(`Ton message programmé${c.name ? ` pour #${c.name}` : ''} n’a pas pu partir : ${r.text}`, 300), now);
        }
      }
      this.sendTo([r.uid], { t: 'scheduled', list: this.scheduledOf(r.uid) });
    }
    for (const r of this.all('SELECT * FROM reminders WHERE fired = 0 AND at <= ? LIMIT 200', now)) {
      this.run('UPDATE reminders SET fired = 1 WHERE id = ?', r.id);
      this.sendTo([r.uid], { t: 'reminder', reminder: this.reminderOut({ ...r, fired: 1 }) });
      this.notify([r.uid], { title: '⏰ Rappel', body: cut(r.text, 150), tag: `rappel-${r.id}`, go: `s=${r.space_id}&v=later` });
    }
    this.meetsAlarm(now);
    for (const u of this.all('SELECT uid FROM people WHERE status_until IS NOT NULL AND status_until <= ?', now)) {
      this.run(`UPDATE people SET emoji = '', status = '', status_until = NULL WHERE uid = ?`, u.uid);
      this.sendPerson(u.uid);
    }
    // Ménage : fichiers jamais envoyés, preuves de plus d'un an, vieille activité
    for (const f of this.all('SELECT * FROM files WHERE msg_id IS NULL AND at < ? LIMIT 200', now - DAY)) this.dropFile(f);
    for (const e of this.all('SELECT * FROM evidence WHERE at < ? LIMIT 200', now - KEEP_EVIDENCE)) {
      this.run('DELETE FROM evidence WHERE file_id = ?', e.file_id);
      if (!this.one('SELECT 1 AS x FROM files WHERE id = ?', e.file_id)) this.store(e.channel_id).del(e.file_id).catch(() => {});
    }
    this.run('DELETE FROM activity WHERE at < ?', now - 90 * DAY);
    this.run('DELETE FROM limits WHERE reset_at < ?', now);
    this.plan();
  }

  // ---------- Personnes ----------
  colleagues(uid) { // les gens de mes espaces, moi compris
    return [...new Set([uid, ...this.all('SELECT DISTINCT b.uid FROM space_members a JOIN space_members b ON b.space_id = a.space_id WHERE a.uid = ?', uid).map((r) => r.uid)])];
  }
  personOut(u) {
    return {
      uid: u.uid, username: u.username, avatar: u.avatar || null, name: u.name || u.username, title: u.title, company: u.company,
      phone: u.phone, bio: u.bio, tz: u.tz, workStart: u.work_start, workEnd: u.work_end, workDays: u.work_days,
      emoji: u.emoji, status: u.status, statusUntil: u.status_until, dndUntil: u.dnd_until, online: this.isOnline(u.uid), lastSeen: u.last_seen,
    };
  }
  person(uid) { const u = this.one('SELECT * FROM people WHERE uid = ?', uid); return u ? this.personOut(u) : null; }
  sendPerson(uid) { const p = this.person(uid); if (p) this.sendTo(this.colleagues(uid), { t: 'person', person: p }); }
  nameOf(uid) { const u = this.one('SELECT name, username FROM people WHERE uid = ?', uid); return u ? u.name || u.username : 'Quelqu’un'; }
  // Les auteurs qui ont quitté l'espace : juste leur nom et leur photo
  strangers(uid, msgs) {
    const known = new Set(this.colleagues(uid));
    const out = {};
    for (const m of msgs.flatMap((x) => [x, ...(x.poll?.answers || [])])) {
      if (known.has(m.uid) || out[m.uid]) continue;
      const u = this.one('SELECT uid, username, name, avatar FROM people WHERE uid = ?', m.uid);
      if (u) out[u.uid] = { uid: u.uid, username: u.username, name: u.name || u.username, avatar: u.avatar, left: true };
    }
    return out;
  }
  meOut(uid) {
    const u = this.one('SELECT * FROM people WHERE uid = ?', uid);
    return { ...this.personOut(u), quiet: !!u.quiet, notifOff: !!u.notif_off, needsProfile: !u.name };
  }

  stateFor(uid) {
    const people = {};
    for (const id of this.colleagues(uid)) people[id] = this.person(id);
    const spaces = this.all('SELECT space_id FROM space_members WHERE uid = ? ORDER BY joined_at', uid).map((r) => this.spaceOut(r.space_id, uid));
    // Un message direct avec quelqu'un qui a quitté l'espace garde son nom
    Object.assign(people, this.strangers(uid, spaces.flatMap((s) => s.channels.flatMap((c) => (c.with || []).map((u) => ({ uid: u }))))));
    const huddles = {};
    for (const ws of this.ctx.getWebSockets()) {
      const id = ws.readyState === 1 && ws.deserializeAttachment()?.huddle?.channelId;
      if (id && !huddles[id] && this.one('SELECT 1 AS x FROM channel_members WHERE channel_id = ? AND uid = ?', id, uid)) huddles[id] = this.huddleInfo(id);
    }
    return {
      now: Date.now(), me: this.meOut(uid), people, spaces, huddles, pushKey: this.vapid?.pub || null,
      saved: this.all('SELECT msg_id FROM saved WHERE uid = ?', uid).map((r) => r.msg_id),
      reminders: this.all('SELECT * FROM reminders WHERE uid = ? ORDER BY at', uid).map((r) => this.reminderOut(r)),
      scheduled: this.scheduledOf(uid), invites: this.invitesFor(uid),
    };
  }

  // ---------- Invitations d'un ami ----------
  invitesFor(uid) {
    return this.all('SELECT i.code, i.by_uid, i.at, s.id, s.name, s.about, s.color, s.logo FROM invites i JOIN spaces s ON s.id = i.space_id WHERE i.uid = ? ORDER BY i.at DESC', uid)
      .map((i) => ({ code: i.code, by: this.nameOf(i.by_uid), at: i.at, spaceId: i.id, name: i.name, about: i.about, color: i.color, logo: i.logo, count: this.spaceUids(i.id).length }));
  }
  sendInvites(uids) { for (const u of new Set(uids)) this.sendTo([u], { t: 'invites', invites: this.invitesFor(u) }); }
  dropInvites(where, ...args) {
    const rows = this.all(`SELECT uid FROM invites WHERE ${where}`, ...args);
    if (!rows.length) return;
    this.run(`DELETE FROM invites WHERE ${where}`, ...args);
    this.sendInvites(rows.map((r) => r.uid));
  }
  // L'espace derrière un lien : celui de l'équipe, ou une invitation faite pour moi
  byCode(uid, code) {
    code = String(code);
    return this.one(`SELECT * FROM spaces WHERE code = ? AND invite != 'off'`, code)
      || this.one('SELECT s.* FROM invites i JOIN spaces s ON s.id = i.space_id WHERE i.code = ? AND i.uid = ?', code, uid);
  }
  mayInvite(uid, spaceId) {
    const s = this.space(uid, spaceId);
    must(s.invite === 'all' || (s.invite === 'admins' && RANK[s.role] >= 1), 'refused');
    return s;
  }

  // ---------- Espaces ----------
  role(spaceId, uid) { return this.one('SELECT role FROM space_members WHERE space_id = ? AND uid = ?', String(spaceId), uid)?.role || null; }
  // L'espace, si j'en fais partie (et si mon rôle suffit)
  space(uid, spaceId, need = 'member') {
    const s = this.one('SELECT * FROM spaces WHERE id = ?', String(spaceId));
    const role = s && this.role(s.id, uid);
    must(role, 'not-found');
    must(RANK[role] >= RANK[need], 'refused');
    return { ...s, role };
  }
  spaceUids(spaceId) { return this.all('SELECT uid FROM space_members WHERE space_id = ? ORDER BY joined_at', spaceId).map((r) => r.uid); }
  spaceOut(spaceId, uid) {
    const s = this.one('SELECT * FROM spaces WHERE id = ?', spaceId);
    const role = this.role(spaceId, uid);
    const canInvite = s.invite === 'all' || (s.invite === 'admins' && RANK[role] >= 1);
    return {
      id: s.id, name: s.name, about: s.about, color: s.color, logo: s.logo, invite: s.invite, code: canInvite ? s.code : null, role, createdAt: s.created_at,
      members: this.all('SELECT uid, role, title, company FROM space_members WHERE space_id = ? ORDER BY joined_at', spaceId),
      channels: this.all(
        `SELECT c.id FROM channels c LEFT JOIN channel_members m ON m.channel_id = c.id AND m.uid = ?
         WHERE c.space_id = ? AND (c.kind = 'public' OR m.uid IS NOT NULL)`, uid, spaceId,
      ).map((r) => this.chanOut(r.id, uid)),
      activity: this.unseen(uid, spaceId), threads: this.threadsUnread(uid, spaceId),
    };
  }
  pushSpace(spaceId) { for (const u of this.spaceUids(spaceId)) this.sendTo([u], { t: 'space', space: this.spaceOut(spaceId, u) }); }
  addToSpace(spaceId, uid, role) {
    this.run('INSERT OR IGNORE INTO space_members (space_id, uid, role, joined_at) VALUES (?, ?, ?, ?)', spaceId, uid, role, Date.now());
    for (const c of this.all('SELECT id FROM channels WHERE space_id = ? AND auto > 0 AND archived_at IS NULL', spaceId)) this.addToChan(c.id, uid);
  }
  removeFromSpace(spaceId, uid) {
    const role = this.role(spaceId, uid);
    const others = this.spaceUids(spaceId).filter((u) => u !== uid);
    if (!others.length) { this.deleteSpace(spaceId); return; }
    const chans = this.all('SELECT c.id, c.kind FROM channels c JOIN channel_members m ON m.channel_id = c.id WHERE c.space_id = ? AND m.uid = ?', spaceId, uid);
    this.leaveHuddles(uid, new Set(chans.map((c) => c.id)));
    for (const c of chans) {
      this.run('DELETE FROM channel_members WHERE channel_id = ? AND uid = ?', c.id, uid);
      this.dropAnswers(c.id, uid);
      // Un canal privé ou un message direct sans personne dedans ne sert plus à rien
      if (c.kind !== 'public' && !this.chanUids(c.id).length) this.deleteChan(c.id);
    }
    this.run('DELETE FROM space_members WHERE space_id = ? AND uid = ?', spaceId, uid);
    this.dropInvites('space_id = ? AND (uid = ? OR by_uid = ?)', spaceId, uid, uid);
    if (role === 'owner' && !this.one(`SELECT 1 AS x FROM space_members WHERE space_id = ? AND role = 'owner'`, spaceId)) {
      const heir = this.one(`SELECT uid FROM space_members WHERE space_id = ? ORDER BY role = 'admin' DESC, joined_at LIMIT 1`, spaceId);
      this.run(`UPDATE space_members SET role = 'owner' WHERE space_id = ? AND uid = ?`, spaceId, heir.uid);
    }
    this.run('UPDATE tasks SET assignee = NULL WHERE space_id = ? AND assignee = ?', spaceId, uid);
    this.run('DELETE FROM activity WHERE space_id = ? AND uid = ?', spaceId, uid);
    this.run('DELETE FROM reminders WHERE space_id = ? AND uid = ?', spaceId, uid);
    this.run('DELETE FROM scheduled WHERE uid = ? AND channel_id IN (SELECT id FROM channels WHERE space_id = ?)', uid, spaceId);
    this.sendTo([uid], { t: 'spaceGone', spaceId });
    this.pushSpace(spaceId);
  }
  deleteSpace(spaceId) {
    const uids = this.spaceUids(spaceId);
    this.dropInvites('space_id = ?', spaceId);
    for (const c of this.all('SELECT id FROM channels WHERE space_id = ?', spaceId)) this.deleteChan(c.id);
    for (const t of ['space_members', 'tasks', 'activity', 'reminders']) this.run(`DELETE FROM ${t} WHERE space_id = ?`, spaceId);
    this.run('DELETE FROM spaces WHERE id = ?', spaceId);
    this.env.BLOBS.getByName('pro_logos').del(spaceId).catch((err) => console.error('logo', err));
    this.sendTo(uids, { t: 'spaceGone', spaceId });
  }

  // Le logo : l'image arrive par /api/pro/logo, ici on garde juste sa version
  mayLogo(uid, spaceId) { return RANK[this.role(spaceId, uid)] >= 1 && this.hit(`logo:${uid}`, 30, DAY); }
  setLogo(spaceId, ver) {
    this.run('UPDATE spaces SET logo = ? WHERE id = ?', ver, spaceId);
    this.pushSpace(spaceId);
    this.sendInvites(this.all('SELECT uid FROM invites WHERE space_id = ?', spaceId).map((r) => r.uid));
  }
  seesLogo(uid, spaceId) { return !!this.role(spaceId, uid) || !!this.one('SELECT 1 AS x FROM invites WHERE space_id = ? AND uid = ?', spaceId, uid); }

  // ---------- Canaux ----------
  chanUids(id) { return this.all('SELECT uid FROM channel_members WHERE channel_id = ?', id).map((r) => r.uid); }
  // Le canal, si j'ai le droit de le voir. joined : il faut en être membre (pour écrire).
  chan(uid, channelId, joined = false) {
    const c = this.one('SELECT * FROM channels WHERE id = ?', String(channelId));
    const role = c && this.role(c.space_id, uid);
    must(role, 'not-found');
    const mine = this.one('SELECT * FROM channel_members WHERE channel_id = ? AND uid = ?', c.id, uid);
    must(mine || c.kind === 'public', 'not-found');
    if (joined) must(mine, 'not-joined');
    return { ...c, role, mine, boss: RANK[role] >= 1 };
  }
  chanOut(id, uid) {
    const c = this.one('SELECT * FROM channels WHERE id = ?', id);
    const m = this.one('SELECT * FROM channel_members WHERE channel_id = ? AND uid = ?', id, uid);
    const o = {
      id: c.id, spaceId: c.space_id, kind: c.kind, name: c.name, topic: c.topic, home: c.auto === 2, archived: !!c.archived_at, joined: !!m,
      members: this.chanUids(id), createdBy: c.created_by, createdAt: c.created_at, lastAt: c.last_at, noteAt: c.note_at,
      unread: 0, mentions: 0, notif: m?.notif || 'all', starred: !!m?.starred, readSeq: m?.read_seq || 0,
    };
    if (c.kind === 'dm') o.with = c.dm_key.split(':')[1].split('_'); // tous ceux du message direct (même partis)
    o.meets = m && !c.archived_at ? this.all('SELECT * FROM meets WHERE channel_id = ? AND at > ? ORDER BY at LIMIT 300', id, Date.now() - 365 * DAY).map((x) => this.meetOut(x)) : [];
    if (m) Object.assign(o, this.unread(c.id, uid, m.read_seq));
    return o;
  }
  unread(channelId, uid, readSeq) {
    return {
      unread: this.one(`SELECT COUNT(*) AS n FROM messages WHERE channel_id = ? AND parent_id IS NULL AND seq > ? AND uid != ? AND deleted = 0 AND kind != 'system'`, channelId, readSeq, uid).n,
      mentions: this.one(`SELECT COUNT(*) AS n FROM activity WHERE uid = ? AND channel_id = ? AND kind = 'mention' AND msg_seq > ?`, uid, channelId, readSeq).n,
    };
  }
  audience(c) { return c.kind === 'public' ? this.spaceUids(c.space_id) : this.chanUids(c.id); }
  pushChan(id) {
    const c = this.one('SELECT * FROM channels WHERE id = ?', id);
    if (c) for (const u of this.audience(c)) this.sendTo([u], { t: 'chan', chan: this.chanOut(id, u) });
  }
  lastSeq(channelId) { return this.one('SELECT MAX(seq) AS s FROM messages WHERE channel_id = ?', channelId)?.s || 0; }
  addToChan(id, uid) {
    // Les anciens messages ne comptent pas comme « non lus »
    this.run('INSERT OR IGNORE INTO channel_members (channel_id, uid, read_seq) VALUES (?, ?, ?)', id, uid, this.lastSeq(id));
  }
  newChan(spaceId, kind, name, topic, by, auto = 0, dmKey = null) {
    const id = randomId(20);
    this.run('INSERT INTO channels (id, space_id, kind, name, topic, auto, dm_key, created_by, created_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)',
      id, spaceId, kind, name, topic, auto, dmKey, by, Date.now());
    return id;
  }
  freeName(spaceId, name, except = '') {
    must(!this.one(`SELECT 1 AS x FROM channels WHERE space_id = ? AND name = ? AND kind != 'dm' AND id != ?`, spaceId, name, except), 'name-taken');
  }
  deleteChan(id) {
    for (const f of this.all('SELECT * FROM files WHERE channel_id = ?', id)) this.dropFile(f);
    for (const t of ['follows', 'reactions', 'votes', 'poll_answers', 'saved']) this.run(`DELETE FROM ${t} WHERE msg_id IN (SELECT id FROM messages WHERE channel_id = ?)`, id);
    for (const t of ['messages', 'channel_members', 'activity', 'scheduled']) this.run(`DELETE FROM ${t} WHERE channel_id = ?`, id);
    this.run('DELETE FROM meet_answers WHERE meet_id IN (SELECT id FROM meets WHERE channel_id = ?)', id);
    this.run('DELETE FROM meets WHERE channel_id = ?', id);
    this.run('UPDATE tasks SET channel_id = NULL, msg_id = NULL WHERE channel_id = ?', id);
    this.run('DELETE FROM channels WHERE id = ?', id);
  }
  // Une ligne automatique dans le canal : « Léa a rejoint le canal »
  system(channelId, uid, text) {
    const id = randomId(20);
    this.run(`INSERT INTO messages (id, channel_id, uid, kind, text, at) VALUES (?, ?, ?, 'system', ?, ?)`, id, channelId, uid, text, Date.now());
    this.sendTo(this.chanUids(channelId), { t: 'msg', msg: this.msgOut(id) });
  }

  // ---------- Messages ----------
  msgsOut(rows) {
    const ids = JSON.stringify(rows.map((r) => r.id));
    const group = (q) => { const m = new Map(); for (const r of this.all(q, ids)) { if (!m.has(r.msg_id)) m.set(r.msg_id, []); m.get(r.msg_id).push(r); } return m; };
    const IN = 'IN (SELECT value FROM json_each(?))';
    const reacts = group(`SELECT msg_id, uid, emoji FROM reactions WHERE msg_id ${IN} ORDER BY at`);
    const votes = group(`SELECT msg_id, uid, opt FROM votes WHERE msg_id ${IN}`);
    const answers = group(`SELECT id, msg_id, uid, text, at FROM poll_answers WHERE msg_id ${IN} ORDER BY at, rowid`);
    const files = group(`SELECT * FROM files WHERE msg_id ${IN} ORDER BY at`);
    const repliers = group(`SELECT parent_id AS msg_id, uid, MAX(seq) AS s FROM messages WHERE parent_id ${IN} AND deleted = 0 GROUP BY parent_id, uid ORDER BY s`);
    return rows.map((r) => {
      const o = {
        id: r.id, seq: r.seq, channelId: r.channel_id, uid: r.uid, kind: r.kind, text: r.deleted ? '' : r.text, at: r.at, editedAt: r.edited_at,
        deleted: !!r.deleted, parentId: r.parent_id, replies: r.replies, lastReply: r.last_reply, repliers: (repliers.get(r.id) || []).map((x) => x.uid).slice(-5),
        pinned: !!r.pinned_at, mentions: r.mentions ? JSON.parse(r.mentions) : [], reactions: {},
        files: (files.get(r.id) || []).map((f) => this.fileOut(f)),
      };
      for (const x of reacts.get(r.id) || []) (o.reactions[x.emoji] ||= []).push(x.uid);
      if (r.kind === 'poll' && !r.deleted) {
        const d = JSON.parse(r.data);
        o.poll = { ...d, votes: d.options.map((_, i) => (votes.get(r.id) || []).filter((v) => v.opt === i).map((v) => v.uid)) };
        if (d.open) o.poll.answers = (answers.get(r.id) || []).map((a) => ({ id: a.id, uid: a.uid, text: a.text, at: a.at }));
      }
      if (r.kind === 'meet' && !r.deleted) {
        const m = this.one('SELECT * FROM meets WHERE id = ?', JSON.parse(r.data).id);
        o.meet = m ? this.meetOut(m) : { gone: true };
      }
      return o;
    });
  }
  msgOut(id) { const r = this.one('SELECT * FROM messages WHERE id = ?', id); return r ? this.msgsOut([r])[0] : null; }
  fileOut(f) { return { id: f.id, channelId: f.channel_id, msgId: f.msg_id, uid: f.uid, name: f.name, type: f.type, size: f.size, w: f.w, h: f.h, at: f.at }; }
  // Le message et son canal, si j'ai le droit de le voir
  msg(uid, msgId, joined = false) {
    const r = this.one('SELECT * FROM messages WHERE id = ?', String(msgId));
    must(r && !r.deleted, 'not-found');
    return { r, c: this.chan(uid, r.channel_id, joined) };
  }
  sendUpdate(r) { this.sendTo(this.chanUids(r.channel_id), { t: 'msgUpd', msg: this.msgOut(r.id) }); }

  // Qui est mentionné ? @pseudo, @canal (tout le monde) ou @ici (ceux qui sont en ligne)
  findMentions(text, uid, members) {
    const out = new Set();
    for (const [, name] of text.matchAll(/(?:^|[^\p{L}\p{N}_@.])@([\p{L}\p{N}_.]{3,20})/gu)) {
      const low = name.toLowerCase().replace(/\.+$/, '');
      if (low === 'canal') members.forEach((m) => out.add(m));
      else if (low === 'ici') members.filter((m) => this.isOnline(m)).forEach((m) => out.add(m));
      else {
        const p = this.one('SELECT uid FROM people WHERE lower(username) IN (?, ?)', name.toLowerCase(), low);
        if (p && members.includes(p.uid)) out.add(p.uid);
      }
    }
    out.delete(uid);
    return [...out];
  }

  // Écrire un message (tout de suite, ou à l'heure prévue pour un message programmé).
  // meet : la réunion prévue qu'il annonce. far : écrit sans regarder le canal, donc ça ne veut pas dire « j'ai tout lu ».
  post(uid, { channelId, mid, text, parentId, files, poll }, { meet = null, far = !!meet } = {}) {
    const c = this.chan(uid, channelId, true);
    must(!c.archived_at, 'archived');
    must(typeof mid === 'string' && ID_RE.test(mid), 'invalid');
    // Déjà reçu (renvoyé après une coupure de réseau) : on ne le met pas deux fois
    const dup = this.one('SELECT uid, channel_id FROM messages WHERE id = ?', mid);
    if (dup) { must(dup.uid === uid && dup.channel_id === c.id, 'invalid'); return this.msgOut(mid); }
    must(this.hit(`send:${uid}`, 90, MIN), 'too-many');
    text = typeof text === 'string' ? text.trim() : '';
    must(text.length <= TEXT_MAX, 'too-long');
    const attached = [];
    for (const id of new Set(Array.isArray(files) ? files.slice(0, FILES_MAX) : [])) {
      const f = this.one('SELECT * FROM files WHERE id = ? AND channel_id = ? AND uid = ? AND msg_id IS NULL', String(id), c.id, uid);
      must(f, 'invalid');
      attached.push(f);
    }
    let data = null;
    if (poll) {
      const open = poll.open === true; // chacun écrit sa réponse, au lieu d'en choisir une
      const options = open ? [] : (Array.isArray(poll.options) ? poll.options : []).map((o) => line(o, 100)).filter(Boolean).slice(0, 10);
      text = line(poll.q, 300);
      must(text && (open || options.length >= 2), 'invalid');
      data = JSON.stringify({ ...(open ? { open } : {}), options, multi: !!poll.multi });
    }
    if (meet) data = JSON.stringify({ id: meet.id });
    must(text || attached.length, 'empty');
    let root = null;
    if (parentId != null) {
      root = this.one('SELECT * FROM messages WHERE id = ? AND channel_id = ?', String(parentId), c.id);
      must(root && root.kind !== 'system', 'not-found');
      if (root.parent_id) root = this.one('SELECT * FROM messages WHERE id = ?', root.parent_id);
    }
    const members = this.chanUids(c.id);
    const mentions = this.findMentions(text, uid, members);
    const now = Date.now();
    this.run('INSERT INTO messages (id, channel_id, uid, kind, text, norm, data, mentions, parent_id, at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)',
      mid, c.id, uid, meet ? 'meet' : data ? 'poll' : 'text', text, plain(text), data, mentions.length ? JSON.stringify(mentions) : null, root?.id || null, now);
    const { seq } = this.one('SELECT seq FROM messages WHERE id = ?', mid);
    for (const f of attached) this.run('UPDATE files SET msg_id = ? WHERE id = ?', mid, f.id);
    this.run('UPDATE channels SET last_at = ? WHERE id = ?', now, c.id);

    const snippet = text ? cut(text, 150) : `📎 ${attached.map((f) => f.name).join(', ')}`;
    const base = { spaceId: c.space_id, actor: uid, channelId: c.id, msgId: mid, text: snippet };
    let followers = [];
    if (root) {
      this.run('UPDATE messages SET replies = replies + 1, last_reply = ? WHERE id = ?', now, root.id);
      for (const u of [root.uid, uid, ...mentions]) if (members.includes(u)) this.run('INSERT OR IGNORE INTO follows (msg_id, uid) VALUES (?, ?)', root.id, u);
      this.run('UPDATE follows SET read_seq = ? WHERE msg_id = ? AND uid = ?', seq, root.id, uid);
      followers = this.all('SELECT uid FROM follows WHERE msg_id = ? AND uid != ?', root.id, uid).map((r) => r.uid).filter((u) => members.includes(u));
    } else if (!far) {
      this.run('UPDATE channel_members SET read_seq = ? WHERE channel_id = ? AND uid = ?', seq, c.id, uid);
    }
    const out = this.msgOut(mid);
    this.sendTo(members, { t: 'msg', msg: out });
    if (root) this.sendUpdate(root);
    for (const u of mentions) this.addActivity(u, { ...base, kind: 'mention', msgSeq: root ? null : seq });
    for (const u of followers) {
      if (!mentions.includes(u)) this.addActivity(u, { ...base, kind: 'reply' });
      this.sendTo([u], { t: 'threads', spaceId: c.space_id, n: this.threadsUnread(u, c.space_id) });
    }

    // Qui reçoit une notification ? Mentions, réponses et réunions prévues toujours, sauf canal coupé ; le reste selon le réglage du canal.
    const level = new Map(this.all('SELECT uid, notif FROM channel_members WHERE channel_id = ?', c.id).map((r) => [r.uid, r.notif]));
    const target = members.filter((u) => u !== uid && level.get(u) !== 'none'
      && (meet || mentions.includes(u) || followers.includes(u) || (!root && (level.get(u) === 'all' || c.kind === 'dm'))));
    if (meet) { this.notifyMeet(target, c, meet, `${this.nameOf(uid)} a prévu une réunion`); return out; }
    const space = this.one('SELECT name FROM spaces WHERE id = ?', c.space_id).name;
    this.notify(target, {
      title: c.kind === 'dm' ? `${this.nameOf(uid)} (${space})` : `#${c.name} · ${space}`,
      body: c.kind === 'dm' ? snippet : `${this.nameOf(uid)} : ${snippet}`,
      tag: `c-${c.id}`, go: `s=${c.space_id}&c=${c.id}${root ? `&f=${root.id}` : ''}`,
    });
    return out;
  }
  // « Activité » de celui qui pose la question : une ligne par personne, avec sa dernière réponse
  syncAnswer(r, uid) {
    const last = this.one('SELECT text FROM poll_answers WHERE msg_id = ? AND uid = ? ORDER BY at DESC, rowid DESC LIMIT 1', r.id, uid);
    if (last) this.run(`UPDATE activity SET text = ? WHERE msg_id = ? AND actor = ? AND kind = 'answer'`, cut(last.text, 200), r.id, uid);
    else this.run(`DELETE FROM activity WHERE msg_id = ? AND actor = ? AND kind = 'answer'`, r.id, uid);
  }
  // Retirer une réponse écrite dans un sondage
  wipeAnswer(a) {
    this.run('DELETE FROM poll_answers WHERE id = ?', a.id);
    const r = this.one('SELECT * FROM messages WHERE id = ?', a.msg_id);
    if (!r) return;
    this.syncAnswer(r, a.uid);
    this.sendUpdate(r);
    const c = this.one('SELECT space_id FROM channels WHERE id = ?', r.channel_id);
    if (c) this.sendActivity(r.uid, c.space_id);
  }
  // Effacer un message : le texte et les fichiers partent, les réponses du fil restent
  wipe(r) {
    if (r.deleted) return;
    for (const f of this.all('SELECT * FROM files WHERE msg_id = ?', r.id)) this.dropFile(f);
    const told = this.all('SELECT DISTINCT uid, space_id FROM activity WHERE msg_id = ? AND seen = 0', r.id);
    for (const t of ['reactions', 'votes', 'poll_answers', 'saved', 'activity']) this.run(`DELETE FROM ${t} WHERE msg_id = ?`, r.id);
    this.run(`UPDATE messages SET deleted = 1, text = '', norm = '', data = NULL, mentions = NULL, pinned_at = NULL, pinned_by = NULL WHERE id = ?`, r.id);
    if (r.parent_id) {
      this.run('UPDATE messages SET replies = MAX(0, replies - 1) WHERE id = ?', r.parent_id);
      this.sendUpdate({ id: r.parent_id, channel_id: r.channel_id });
    }
    this.sendUpdate(r);
    // Les pastilles de ceux qui ne l'avaient pas encore lu baissent tout de suite
    const c = this.one('SELECT id, space_id FROM channels WHERE id = ?', r.channel_id);
    for (const m of this.all('SELECT uid, read_seq FROM channel_members WHERE channel_id = ? AND uid != ? AND read_seq < ?', r.channel_id, r.uid, r.seq)) {
      if (!this.ctx.getWebSockets(m.uid).length) continue;
      if (r.parent_id) this.sendTo([m.uid], { t: 'threads', spaceId: c.space_id, n: this.threadsUnread(m.uid, c.space_id) });
      else this.sendTo([m.uid], { t: 'read', spaceId: c.space_id, channelId: c.id, readSeq: m.read_seq, ...this.unread(c.id, m.uid, m.read_seq) });
    }
    for (const t of told) this.sendActivity(t.uid, t.space_id);
  }
  threadsUnread(uid, spaceId) {
    return this.one(
      `SELECT COUNT(*) AS n FROM follows f JOIN messages r ON r.id = f.msg_id JOIN channels c ON c.id = r.channel_id
       JOIN channel_members cm ON cm.channel_id = c.id AND cm.uid = f.uid
       WHERE f.uid = ? AND c.space_id = ? AND EXISTS
         (SELECT 1 FROM messages x WHERE x.parent_id = f.msg_id AND x.seq > f.read_seq AND x.uid != f.uid AND x.deleted = 0)`, uid, spaceId,
    ).n;
  }

  reminderOut(r) { return { id: r.id, spaceId: r.space_id, channelId: r.channel_id, msgId: r.msg_id, text: r.text, at: r.at, fired: !!r.fired }; }
  scheduledOf(uid) {
    return this.all('SELECT * FROM scheduled WHERE uid = ? ORDER BY at', uid).map((r) => ({ id: r.id, channelId: r.channel_id, text: r.text, at: r.at }));
  }

  // ---------- Tâches ----------
  taskOut(t) {
    return {
      id: t.id, spaceId: t.space_id, channelId: t.channel_id, msgId: t.msg_id, title: t.title, details: t.details, steps: JSON.parse(t.steps), state: t.state,
      priority: t.priority, assignee: t.assignee, due: t.due, createdBy: t.created_by, createdAt: t.created_at, doneAt: t.done_at, pos: t.pos,
    };
  }
  task(uid, taskId) {
    const t = this.one('SELECT * FROM tasks WHERE id = ?', String(taskId));
    must(t, 'not-found');
    if (t.channel_id) this.chan(uid, t.channel_id); else this.space(uid, t.space_id);
    return t;
  }
  taskAudience(t) {
    const c = t.channel_id && this.one('SELECT * FROM channels WHERE id = ?', t.channel_id);
    return c ? this.audience(c) : this.spaceUids(t.space_id);
  }
  // Ce qu'on a le droit de changer dans une tâche, vérifié
  taskFields(p, spaceId, channelId) {
    const o = {};
    if ('title' in p) { o.title = line(p.title, 200); must(o.title, 'empty'); }
    if ('details' in p) o.details = String(p.details || '').slice(0, 4000);
    if ('steps' in p) {
      must(Array.isArray(p.steps) && p.steps.length <= STEPS_MAX, 'invalid');
      o.steps = JSON.stringify(p.steps.map((x) => ({ id: typeof x?.id === 'string' && /^[a-z0-9]{1,20}$/i.test(x.id) ? x.id : randomId(8), t: line(x?.t, 200), ok: !!x?.ok })).filter((x) => x.t));
    }
    if ('state' in p) { must(['todo', 'doing', 'done'].includes(p.state), 'invalid'); o.state = p.state; }
    if ('priority' in p) { must([0, 1, 2].includes(p.priority), 'invalid'); o.priority = p.priority; }
    if ('due' in p) { must(p.due === null || /^\d{4}-\d{2}-\d{2}$/.test(p.due), 'invalid'); o.due = p.due; }
    if ('pos' in p) { must(Number.isFinite(p.pos), 'invalid'); o.pos = p.pos; }
    if ('assignee' in p) {
      const c = channelId && this.one('SELECT * FROM channels WHERE id = ?', channelId);
      must(p.assignee === null || (c ? this.audience(c) : this.spaceUids(spaceId)).includes(p.assignee), 'invalid');
      o.assignee = p.assignee;
    }
    return o;
  }
  // Ranger une nouvelle tâche (champs déjà vérifiés par taskFields), en haut de sa colonne
  newTask(uid, spaceId, c, f, msgId = null) {
    const id = randomId(20);
    const state = f.state || 'todo';
    const pos = (this.one('SELECT MIN(pos) AS p FROM tasks WHERE space_id = ?', spaceId)?.p ?? 0) - 1;
    this.run('INSERT INTO tasks (id, space_id, channel_id, msg_id, title, details, steps, state, priority, assignee, due, created_by, created_at, done_at, pos) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)',
      id, spaceId, c?.id || null, msgId, f.title, f.details || '', f.steps || '[]', state, f.priority ?? 1, f.assignee || null, f.due || null, uid, Date.now(), state === 'done' ? Date.now() : null, pos);
    return this.sendTask(id);
  }
  // Montrer une tâche, telle qu'elle est maintenant, à ceux qui peuvent la voir
  sendTask(id) {
    const t = this.one('SELECT * FROM tasks WHERE id = ?', id);
    this.sendTo(this.taskAudience(t), { t: 'task', task: this.taskOut(t) });
    return t;
  }
  // Prévenir la personne à qui on confie une ou plusieurs tâches : une seule notification pour toutes
  tellAssignee(uid, ...tasks) {
    const [t] = tasks;
    if (!t.assignee || t.assignee === uid) return;
    for (const x of tasks) this.addActivity(x.assignee, { spaceId: x.space_id, kind: 'task', actor: uid, taskId: x.id, channelId: x.channel_id, text: x.title });
    this.notify([t.assignee], { title: `${this.nameOf(uid)} t’a confié ${tasks.length > 1 ? `${tasks.length} tâches` : 'une tâche'}`, body: cut(tasks.map((x) => x.title).join(', '), 200), tag: `t-${t.id}`, go: `s=${t.space_id}&v=tasks` });
  }

  // ---------- Réunions prévues (elles s'annoncent dans leur canal, et ses membres les voient dans leur calendrier) ----------
  meetOut(m) {
    const a = this.all('SELECT uid, yes FROM meet_answers WHERE meet_id = ?', m.id);
    return {
      id: m.id, spaceId: m.space_id, channelId: m.channel_id, title: m.title, details: m.details, at: m.at, mins: m.mins, repeat: m.repeat, createdBy: m.created_by,
      yes: a.filter((x) => x.yes).map((x) => x.uid), no: a.filter((x) => !x.yes).map((x) => x.uid),
    };
  }
  // La réunion et son canal, si j'en fais partie. boss : je peux la changer ou l'annuler.
  meet(uid, meetId, boss = false) {
    const m = this.one('SELECT * FROM meets WHERE id = ?', String(meetId));
    must(m, 'not-found');
    const c = this.chan(uid, m.channel_id, true);
    if (boss) must(m.created_by === uid || c.boss || c.kind === 'dm', 'refused');
    return { m, c };
  }
  meetFields(p) {
    const o = {};
    if ('title' in p) { o.title = line(p.title, 120); must(o.title, 'empty'); }
    if ('details' in p) o.details = String(p.details || '').trim().slice(0, 2000);
    if ('at' in p) { must(Number.isFinite(p.at) && p.at > Date.now() && p.at < Date.now() + 730 * DAY, 'bad-time'); o.at = Math.floor(p.at / MIN) * MIN; }
    if ('mins' in p) { must(Number.isInteger(p.mins) && p.mins >= 5 && p.mins <= 720, 'invalid'); o.mins = p.mins; }
    if ('repeat' in p) { must(['', 'day', 'week'].includes(p.repeat), 'invalid'); o.repeat = p.repeat; }
    return o;
  }
  // La réunion a changé : le calendrier de chacun, et le message qui l'annonce
  sendMeet(id) {
    const m = this.one('SELECT * FROM meets WHERE id = ?', id);
    if (!m) return;
    this.sendTo(this.chanUids(m.channel_id), { t: 'meet', meet: this.meetOut(m) });
    const r = m.msg_id && this.one('SELECT * FROM messages WHERE id = ? AND deleted = 0', m.msg_id);
    if (r) this.sendUpdate(r);
  }
  // Ceux qu'on prévient : le canal, sauf ceux qui l'ont coupé ou qui ont dit non
  meetTargets(m, except = null) {
    return this.all(`SELECT uid FROM channel_members WHERE channel_id = ? AND notif != 'none' AND uid NOT IN (SELECT uid FROM meet_answers WHERE meet_id = ? AND yes = 0)`, m.channel_id, m.id)
      .map((r) => r.uid).filter((u) => u !== except);
  }
  notifyMeet(uids, c, m, title) {
    for (const u of uids) { // à chacun son fuseau horaire
      const at = new Intl.DateTimeFormat('fr-FR', { timeZone: this.one('SELECT tz FROM people WHERE uid = ?', u)?.tz || 'Europe/Paris', weekday: 'long', day: 'numeric', month: 'long', hour: '2-digit', minute: '2-digit' }).format(m.at);
      this.notify([u], { title, body: `${m.title}, ${at}${c.kind === 'dm' ? '' : ` (#${c.name})`}`, tag: `m-${m.id}`, go: `s=${m.space_id}&c=${m.channel_id}` });
    }
  }
  dropAnswers(channelId, uid) { this.run('DELETE FROM meet_answers WHERE uid = ? AND meet_id IN (SELECT id FROM meets WHERE channel_id = ?)', uid, channelId); }
  meetsAlarm(now) {
    for (const m of this.all('SELECT * FROM meets WHERE told = 0 AND at <= ? LIMIT 200', now + MEET_SOON)) {
      this.run('UPDATE meets SET told = 1 WHERE id = ?', m.id);
      const c = this.one('SELECT * FROM channels WHERE id = ? AND archived_at IS NULL', m.channel_id);
      if (!c || m.at < now - 5 * MIN) continue; // canal archivé, ou réveil bien trop tard
      const left = Math.round((m.at - now) / MIN);
      const uids = this.meetTargets(m);
      this.sendTo(uids, { t: 'meetSoon', id: m.id, channelId: c.id });
      this.notify(uids, { title: left > 0 ? `Réunion dans ${left} min` : 'La réunion commence', body: `${m.title}${c.kind === 'dm' ? '' : ` (#${c.name})`}`, tag: `m-${m.id}`, go: `s=${m.space_id}&c=${c.id}` });
    }
    for (const m of this.all(`SELECT * FROM meets WHERE repeat != '' AND at + mins * 60000 <= ? LIMIT 200`, now)) {
      let at = m.at;
      while (at + m.mins * MIN <= now) at = nextTime(at, m.repeat, m.tz);
      this.run('UPDATE meets SET at = ?, told = 0 WHERE id = ?', at, m.id);
      this.run('DELETE FROM meet_answers WHERE meet_id = ?', m.id); // on redemande à chaque fois qui vient
      this.sendMeet(m.id);
    }
  }

  // ---------- Réunions (audio, caméra, partage d'écran) ----------
  // Qui est dans la réunion est noté sur sa connexion : quand l'onglet se ferme, il sort tout seul.
  huddleSockets(channelId, except = null) {
    return this.ctx.getWebSockets().filter((ws) => ws !== except && ws.readyState === 1 && ws.deserializeAttachment()?.huddle?.channelId === channelId);
  }
  huddleInfo(channelId, except = null) {
    const members = new Map();
    let since = Infinity;
    for (const ws of this.huddleSockets(channelId, except)) {
      const a = ws.deserializeAttachment();
      since = Math.min(since, a.huddle.since);
      members.set(a.uid, { uid: a.uid, muted: !!a.huddle.muted, cam: !!a.huddle.cam, screen: !!a.huddle.screen });
    }
    return members.size ? { since, members: [...members.values()] } : null;
  }
  sendHuddle(channelId, except = null) {
    this.sendTo(this.chanUids(channelId), { t: 'huddle', channelId, huddle: this.huddleInfo(channelId, except) });
  }
  leaveHuddles(uid, only = null) {
    for (const ws of this.ctx.getWebSockets(uid)) {
      const a = ws.deserializeAttachment();
      if (!a?.huddle || (only && !only.has(a.huddle.channelId))) continue;
      ws.serializeAttachment({ ...a, huddle: null });
      try { ws.send(JSON.stringify({ t: 'huddleOut', channelId: a.huddle.channelId })); } catch {}
      this.sendHuddle(a.huddle.channelId);
    }
  }
}

// Tout ce que le navigateur peut demander par la WebSocket. Chaque action vérifie qu'on a le droit.
const OPS = {
  // ----- Présence -----
  away(uid, _m, ws) {
    const a = ws.deserializeAttachment();
    if (a.away) return;
    ws.serializeAttachment({ ...a, away: true });
    if (!this.isOnline(uid)) this.sendOnline(uid);
  },
  back(uid, _m, ws) {
    const a = ws.deserializeAttachment();
    if (!a.away) return;
    const was = this.isOnline(uid);
    ws.serializeAttachment({ ...a, away: false });
    if (!was) this.sendOnline(uid);
  },
  vis(uid, { hidden }, ws) { ws.serializeAttachment({ ...ws.deserializeAttachment(), hidden: !!hidden }); },
  typing(uid, { channelId, parentId }) {
    this.chan(uid, channelId, true);
    this.sendTo(this.chanUids(channelId).filter((u) => u !== uid), { t: 'typing', channelId, uid, parentId: parentId ? String(parentId).slice(0, 40) : null });
  },

  // ----- Mon profil pro -----
  // jobs : le poste et l'entreprise espace par espace [{ spaceId, title, company }]
  saveProfile(uid, { profile: p, jobs }) {
    must(p && typeof p === 'object', 'invalid');
    const name = line(p.name, 60);
    must(name.length >= 2, 'name');
    must(goodTz(p.tz), 'invalid');
    const min = (v) => { must(Number.isInteger(v) && v >= 0 && v <= 1439, 'invalid'); return v; };
    const days = [...new Set(String(p.workDays || '').replace(/[^1-7]/g, ''))].sort().join('');
    const phone = line(p.phone, 30);
    must(!phone || /^[+0-9 ().-]{4,30}$/.test(phone), 'phone');
    this.run('UPDATE people SET name = ?, title = ?, company = ?, phone = ?, bio = ?, tz = ?, work_start = ?, work_end = ?, work_days = ?, quiet = ? WHERE uid = ?',
      name, line(p.title, 80), line(p.company, 80), phone, String(p.bio || '').trim().slice(0, 500), p.tz, min(p.workStart), min(p.workEnd), days, p.quiet ? 1 : 0, uid);
    this.sendPerson(uid);
    this.sendTo([uid], { t: 'me', me: this.meOut(uid) });
    for (const j of Array.isArray(jobs) ? jobs.slice(0, SPACES_MAX) : []) {
      const was = this.one('SELECT space_id, title, company FROM space_members WHERE space_id = ? AND uid = ?', String(j?.spaceId), uid);
      if (!was) continue; // il n'est plus dans cet espace
      const title = line(j.title, 80), company = line(j.company, 80);
      if (title === was.title && company === was.company) continue;
      this.run('UPDATE space_members SET title = ?, company = ? WHERE space_id = ? AND uid = ?', title, company, was.space_id, uid);
      // Seuls les membres de cet espace l'apprennent
      this.sendTo(this.spaceUids(was.space_id), { t: 'member', spaceId: was.space_id, uid, title, company });
    }
  },
  async acceptRules(uid) { await this.env.PAPOTE.getByName('main').proAcceptRules(uid); },
  setStatus(uid, { emoji, status, until }) {
    status = line(status, 80);
    emoji = line(emoji, 16);
    until = Number.isFinite(until) && until > Date.now() && (emoji || status) ? until : null;
    this.run('UPDATE people SET emoji = ?, status = ?, status_until = ? WHERE uid = ?', emoji, status, until, uid);
    this.sendPerson(uid);
    this.plan();
  },
  setNotif(uid, { off, dndUntil }) {
    if (off !== undefined) this.run('UPDATE people SET notif_off = ? WHERE uid = ?', off ? 1 : 0, uid);
    if (dndUntil !== undefined) this.run('UPDATE people SET dnd_until = ? WHERE uid = ?', Number.isFinite(dndUntil) ? Math.min(dndUntil, Date.now() + 30 * DAY) : 0, uid);
    this.sendPerson(uid);
    this.sendTo([uid], { t: 'me', me: this.meOut(uid) });
  },
  pushSub(uid, { endpoint, p256dh, auth }, ws) {
    must(pushSubOk({ endpoint, p256dh, auth }), 'invalid');
    this.run('INSERT OR REPLACE INTO push_subs (endpoint, uid, sid, p256dh, auth, created_at) VALUES (?, ?, ?, ?, ?, ?)',
      endpoint, uid, ws.deserializeAttachment().sid, p256dh, auth, Date.now());
    this.run('DELETE FROM push_subs WHERE uid = ? AND endpoint NOT IN (SELECT endpoint FROM push_subs WHERE uid = ? ORDER BY created_at DESC LIMIT 10)', uid, uid);
  },
  pushUnsub(uid, { endpoint }) { this.run('DELETE FROM push_subs WHERE endpoint = ? AND uid = ?', String(endpoint), uid); },

  // ----- Espaces de travail -----
  createSpace(uid, { name, about, color }) {
    name = line(name, 50);
    must(name.length >= 2, 'name');
    must(this.one('SELECT COUNT(*) AS n FROM space_members WHERE uid = ?', uid).n < SPACES_MAX, 'too-many-spaces');
    must(this.hit(`space:${uid}`, 10, DAY), 'too-many');
    const id = randomId(20);
    this.run('INSERT INTO spaces (id, name, about, color, code, created_by, created_at) VALUES (?, ?, ?, ?, ?, ?, ?)',
      id, name, line(about, 200), COLORS.includes(color) ? color : COLORS[0], randomId(16), uid, Date.now());
    const first = this.newChan(id, 'public', 'général', 'Les annonces et les discussions de toute l’équipe', uid, 2);
    this.newChan(id, 'public', 'entraide', 'Une question ? Pose-la ici', uid, 1);
    this.addToSpace(id, uid, 'owner');
    this.system(first, uid, 'a créé l’espace');
    this.sendTo([uid], { t: 'space', space: this.spaceOut(id, uid) });
    return { id, channelId: first };
  },
  editSpace(uid, { spaceId, name, about, color, invite }) {
    const s = this.space(uid, spaceId, 'admin');
    name = line(name, 50);
    must(name.length >= 2, 'name');
    must(COLORS.includes(color) && ['all', 'admins', 'off'].includes(invite), 'invalid');
    this.run('UPDATE spaces SET name = ?, about = ?, color = ?, invite = ? WHERE id = ?', name, line(about, 200), color, invite, s.id);
    if (invite === 'off') this.dropInvites('space_id = ?', s.id); // plus personne n'entre, même déjà invité
    this.pushSpace(s.id);
  },
  dropLogo(uid, { spaceId }) {
    const s = this.space(uid, spaceId, 'admin');
    this.env.BLOBS.getByName('pro_logos').del(s.id).catch((err) => console.error('logo', err));
    this.setLogo(s.id, null);
  },
  // Nouveau lien d'invitation : l'ancien ne marche plus
  newCode(uid, { spaceId }) {
    const s = this.space(uid, spaceId, 'admin');
    this.run('UPDATE spaces SET code = ? WHERE id = ?', randomId(16), s.id);
    this.pushSpace(s.id);
  },
  invitePreview(uid, { code }) {
    must(this.hit(`invite:${uid}`, 60, HOUR), 'too-many');
    const s = this.byCode(uid, code);
    must(s, 'not-found');
    const uids = this.spaceUids(s.id);
    return { id: s.id, name: s.name, about: s.about, color: s.color, count: uids.length, member: uids.includes(uid), by: this.nameOf(s.created_by) };
  },
  joinSpace(uid, { code }) {
    const s = this.byCode(uid, code);
    must(s, 'not-found');
    if (this.role(s.id, uid)) return { id: s.id };
    must(this.one('SELECT COUNT(*) AS n FROM space_members WHERE uid = ?', uid).n < SPACES_MAX, 'too-many-spaces');
    must(this.spaceUids(s.id).length < MEMBERS_MAX, 'full');
    this.addToSpace(s.id, uid, 'member');
    this.dropInvites('space_id = ? AND uid = ?', s.id, uid);
    // D'abord les personnes, puis l'espace : l'écran a tout de suite les noms
    for (const p of this.spaceUids(s.id)) if (p !== uid) this.sendTo([uid], { t: 'person', person: this.person(p) });
    this.sendPerson(uid);
    this.pushSpace(s.id);
    const first = this.one('SELECT id FROM channels WHERE space_id = ? AND auto = 2 AND archived_at IS NULL LIMIT 1', s.id);
    if (first) this.system(first.id, uid, 'a rejoint l’espace');
    return { id: s.id };
  },
  // Mes amis de Papote, et s'ils sont déjà dans l'espace ou invités
  async friends(uid, { spaceId }) {
    this.mayInvite(uid, spaceId);
    const list = await this.env.PAPOTE.getByName('main').proFriends(uid);
    const s = this.mayInvite(uid, spaceId);
    const inside = new Set(this.spaceUids(s.id));
    const asked = new Map(this.all('SELECT uid, by_uid FROM invites WHERE space_id = ?', s.id).map((i) => [i.uid, i.by_uid]));
    return list.map((f) => ({
      uid: f.uid, username: f.username, avatar: f.avatar || null, state: inside.has(f.uid) ? 'in' : asked.has(f.uid) ? 'asked' : '',
      mayCancel: asked.get(f.uid) === uid || (asked.has(f.uid) && RANK[s.role] >= 1),
    }));
  },
  async inviteFriend(uid, { spaceId, other }) {
    this.mayInvite(uid, spaceId);
    must(this.hit(`friend:${uid}`, 60, DAY), 'too-many');
    const papote = this.env.PAPOTE.getByName('main');
    const f = (await papote.proFriends(uid)).find((x) => x.uid === other);
    must(f, 'not-friend');
    // (pendant l'attente, tout a pu changer : on regarde à nouveau)
    const s = this.mayInvite(uid, spaceId);
    must(!this.role(s.id, f.uid), 'already-in');
    must(!this.one('SELECT 1 AS x FROM invites WHERE space_id = ? AND uid = ?', s.id, f.uid), 'already-asked');
    must(this.spaceUids(s.id).length < MEMBERS_MAX, 'full');
    const code = randomId(18);
    this.run('INSERT INTO invites (code, space_id, uid, by_uid, at) VALUES (?, ?, ?, ?, ?)', code, s.id, f.uid, uid, Date.now());
    const text = `Je t’invite dans « ${s.name} », mon espace de travail sur Papote Pro. Ton compte Papote suffit, tu complètes juste ton profil : ${this.origin || ''}/pro/#rejoindre=${code}`;
    let r;
    try { r = await papote.proInvite(uid, f.chatId, text); } catch (err) { console.error('invite', err); r = { error: 'server' }; }
    if (r.error) { this.run('DELETE FROM invites WHERE code = ?', code); must(false, r.error); }
    this.sendInvites([f.uid]);
  },
  // Celui qui a invité (ou un admin) change d'avis
  cancelInvite(uid, { spaceId, other }) {
    const s = this.space(uid, spaceId);
    const i = this.one('SELECT by_uid FROM invites WHERE space_id = ? AND uid = ?', s.id, String(other));
    must(i && (i.by_uid === uid || RANK[s.role] >= 1), 'refused');
    this.dropInvites('space_id = ? AND uid = ?', s.id, String(other));
  },
  refuseInvite(uid, { code }) { this.dropInvites('code = ? AND uid = ?', String(code), uid); },
  leaveSpace(uid, { spaceId }) {
    const s = this.space(uid, spaceId);
    must(s.role !== 'owner' || this.spaceUids(s.id).length === 1
      || this.one(`SELECT COUNT(*) AS n FROM space_members WHERE space_id = ? AND role = 'owner'`, s.id).n > 1, 'owner');
    this.removeFromSpace(s.id, uid);
  },
  deleteSpace(uid, { spaceId, name }) {
    const s = this.space(uid, spaceId, 'owner');
    must(line(name, 50) === s.name, 'name');
    this.deleteSpace(s.id);
  },
  setRole(uid, { spaceId, other, role }) {
    const s = this.space(uid, spaceId, 'owner');
    must(Object.hasOwn(RANK, role) && this.role(s.id, other) && other !== uid, 'invalid');
    this.run('UPDATE space_members SET role = ? WHERE space_id = ? AND uid = ?', role, s.id, other);
    this.pushSpace(s.id);
  },
  kickMember(uid, { spaceId, other }) {
    const s = this.space(uid, spaceId, 'admin');
    const r = this.role(s.id, String(other));
    must(r && other !== uid && RANK[s.role] > RANK[r], 'refused');
    // Nouveau lien d'invitation : avec l'ancien, la personne pourrait revenir tout de suite
    this.run('UPDATE spaces SET code = ? WHERE id = ?', randomId(16), s.id);
    this.removeFromSpace(s.id, other);
    this.pushSpace(s.id);
  },

  // ----- Canaux -----
  createChan(uid, { spaceId, name, topic, secret, uids }) {
    const s = this.space(uid, spaceId);
    name = channelName(name);
    must(name.length >= 2, 'name');
    this.freeName(s.id, name);
    must(this.one(`SELECT COUNT(*) AS n FROM channels WHERE space_id = ? AND kind != 'dm'`, s.id).n < CHANNELS_MAX, 'too-many');
    must(this.hit(`chan:${uid}`, 50, DAY), 'too-many');
    const id = this.newChan(s.id, secret ? 'private' : 'public', name, line(topic, 250), uid);
    this.addToChan(id, uid);
    const all = this.spaceUids(s.id);
    for (const u of new Set(Array.isArray(uids) ? uids : [])) if (all.includes(u)) this.addToChan(id, u);
    this.system(id, uid, 'a créé le canal');
    this.pushChan(id);
    for (const u of this.chanUids(id)) if (u !== uid) this.addActivity(u, { spaceId: s.id, kind: 'added', actor: uid, channelId: id, text: `#${name}` });
    return { id };
  },
  editChan(uid, { channelId, name, topic }) {
    const c = this.chan(uid, channelId, true);
    must(c.kind !== 'dm', 'refused');
    if (topic !== undefined) {
      topic = line(topic, 250);
      if (topic !== c.topic) {
        this.run('UPDATE channels SET topic = ? WHERE id = ?', topic, c.id);
        this.system(c.id, uid, topic ? `a changé le sujet : ${topic}` : 'a retiré le sujet');
      }
    }
    if (name !== undefined && channelName(name) !== c.name) {
      must(c.boss || c.created_by === uid, 'refused');
      name = channelName(name);
      must(name.length >= 2, 'name');
      this.freeName(c.space_id, name, c.id);
      this.run('UPDATE channels SET name = ? WHERE id = ?', name, c.id);
      this.system(c.id, uid, `a renommé le canal : #${name}`);
    }
    this.pushChan(c.id);
  },
  joinChan(uid, { channelId }) {
    const c = this.chan(uid, channelId);
    must(c.kind === 'public' && !c.archived_at, 'refused');
    if (!c.mine) { this.addToChan(c.id, uid); this.system(c.id, uid, 'a rejoint le canal'); this.pushChan(c.id); }
  },
  addToChan(uid, { channelId, uids }) {
    const c = this.chan(uid, channelId, true);
    must(c.kind !== 'dm' && Array.isArray(uids), 'refused');
    const all = this.spaceUids(c.space_id);
    const now = this.chanUids(c.id);
    const add = [...new Set(uids)].filter((u) => all.includes(u) && !now.includes(u));
    must(add.length, 'empty');
    for (const u of add) this.addToChan(c.id, u);
    this.system(c.id, uid, `a ajouté ${add.map((u) => this.nameOf(u)).join(', ')}`);
    this.pushChan(c.id);
    for (const u of add) this.addActivity(u, { spaceId: c.space_id, kind: 'added', actor: uid, channelId: c.id, text: `#${c.name}` });
    this.notify(add, { title: `${this.nameOf(uid)} t’a ajouté à #${c.name}`, body: c.topic || 'Ouvre le canal pour voir les messages.', tag: `c-${c.id}`, go: `s=${c.space_id}&c=${c.id}` });
  },
  // Quitter un canal, ou en retirer quelqu'un
  leaveChan(uid, { channelId, other }) {
    const c = this.chan(uid, channelId, true);
    const who = other && other !== uid ? String(other) : uid;
    must(c.kind !== 'dm' && c.auto !== 2, 'refused');
    if (who !== uid) must((c.boss || c.created_by === uid) && this.chanUids(c.id).includes(who), 'refused');
    this.leaveHuddles(who, new Set([c.id]));
    this.run('DELETE FROM channel_members WHERE channel_id = ? AND uid = ?', c.id, who);
    this.dropAnswers(c.id, who);
    if (c.kind === 'private') this.sendTo([who], { t: 'chanGone', spaceId: c.space_id, channelId: c.id });
    if (c.kind === 'private' && !this.chanUids(c.id).length) { this.deleteChan(c.id); return; }
    this.system(c.id, uid, who === uid ? 'a quitté le canal' : `a retiré ${this.nameOf(who)} du canal`);
    this.pushChan(c.id);
  },
  archiveChan(uid, { channelId, archived }) {
    const c = this.chan(uid, channelId, true);
    must(c.kind !== 'dm' && c.auto !== 2 && (c.boss || c.created_by === uid), 'refused');
    this.run('UPDATE channels SET archived_at = ? WHERE id = ?', archived ? Date.now() : null, c.id);
    this.system(c.id, uid, archived ? 'a archivé le canal' : 'a rouvert le canal');
    this.pushChan(c.id);
  },
  openDm(uid, { spaceId, uids }) {
    const s = this.space(uid, spaceId);
    const all = this.spaceUids(s.id);
    const who = [...new Set([uid, ...(Array.isArray(uids) ? uids : [])])].filter((u) => all.includes(u)).sort();
    must(who.length <= 9, 'too-many');
    const key = `${s.id}:${who.join('_')}`;
    const old = this.one('SELECT id FROM channels WHERE dm_key = ?', key);
    const id = old?.id || this.newChan(s.id, 'dm', '', '', uid, 0, key);
    // Quelqu'un parti puis revenu dans l'espace retrouve la conversation
    for (const u of who) this.addToChan(id, u);
    this.pushChan(id);
    return { id };
  },
  chanPrefs(uid, { channelId, notif, starred }) {
    const c = this.chan(uid, channelId, true);
    if (notif !== undefined) { must(['all', 'mentions', 'none'].includes(notif), 'invalid'); this.run('UPDATE channel_members SET notif = ? WHERE channel_id = ? AND uid = ?', notif, c.id, uid); }
    if (starred !== undefined) this.run('UPDATE channel_members SET starred = ? WHERE channel_id = ? AND uid = ?', starred ? 1 : 0, c.id, uid);
    this.sendTo([uid], { t: 'chan', chan: this.chanOut(c.id, uid) });
  },
  read(uid, { channelId }) {
    const c = this.chan(uid, channelId, true);
    const seq = this.lastSeq(c.id);
    if (seq > c.mine.read_seq) this.run('UPDATE channel_members SET read_seq = ? WHERE channel_id = ? AND uid = ?', seq, c.id, uid);
    this.run('UPDATE activity SET seen = 1 WHERE uid = ? AND channel_id = ? AND msg_seq IS NOT NULL AND seen = 0', uid, c.id);
    this.sendTo([uid], { t: 'read', spaceId: c.space_id, channelId: c.id, readSeq: seq, unread: 0, mentions: 0 });
    this.sendActivity(uid, c.space_id);
  },
  markUnread(uid, { msgId }) {
    const { r, c } = this.msg(uid, msgId, true);
    must(!r.parent_id, 'invalid');
    this.run('UPDATE channel_members SET read_seq = ? WHERE channel_id = ? AND uid = ?', r.seq - 1, c.id, uid);
    this.sendTo([uid], { t: 'read', spaceId: c.space_id, channelId: c.id, readSeq: r.seq - 1, ...this.unread(c.id, uid, r.seq - 1) });
  },

  // ----- Messages -----
  // before : les 50 d'avant ; around : autour d'un message (pour y aller depuis la recherche)
  history(uid, { channelId, before, after, around }) {
    const c = this.chan(uid, channelId);
    const pick = (where, order, n, ...args) => this.all(
      `SELECT * FROM messages WHERE channel_id = ? AND parent_id IS NULL AND (deleted = 0 OR replies > 0) AND ${where} ORDER BY seq ${order} LIMIT ${n}`, c.id, ...args,
    );
    let rows, older, newer = false;
    if (around) {
      let r = this.one('SELECT seq, parent_id FROM messages WHERE id = ? AND channel_id = ?', String(around), c.id);
      if (r?.parent_id) r = this.one('SELECT seq FROM messages WHERE id = ?', r.parent_id);
      must(r, 'not-found');
      const a = pick('seq <= ?', 'DESC', 26, r.seq);
      const b = pick('seq > ?', 'ASC', 26, r.seq);
      older = a.length > 25; newer = b.length > 25;
      rows = [...a.slice(0, 25).reverse(), ...b.slice(0, 25)];
    } else if (after) {
      rows = pick('seq > ?', 'ASC', PAGE + 1, Number(after));
      newer = rows.length > PAGE; older = true;
      rows = rows.slice(0, PAGE);
    } else {
      rows = pick('seq < ?', 'DESC', PAGE + 1, Number(before) || Number.MAX_SAFE_INTEGER);
      older = rows.length > PAGE;
      rows = rows.slice(0, PAGE).reverse();
    }
    const list = this.msgsOut(rows);
    return { list, older, newer, people: this.strangers(uid, list) };
  },
  thread(uid, { msgId }) {
    const r = this.one('SELECT * FROM messages WHERE id = ?', String(msgId));
    must(r, 'not-found');
    this.chan(uid, r.channel_id);
    const root = r.parent_id ? this.one('SELECT * FROM messages WHERE id = ?', r.parent_id) : r;
    const list = this.msgsOut([root, ...this.all('SELECT * FROM messages WHERE parent_id = ? AND deleted = 0 ORDER BY seq LIMIT 1000', root.id)]);
    return { root: list[0], list: list.slice(1), following: !!this.one('SELECT 1 AS x FROM follows WHERE msg_id = ? AND uid = ?', root.id, uid), people: this.strangers(uid, list) };
  },
  readThread(uid, { msgId }) {
    const r = this.one('SELECT * FROM messages WHERE id = ?', String(msgId));
    must(r, 'not-found');
    const c = this.chan(uid, r.channel_id);
    this.run('UPDATE follows SET read_seq = (SELECT COALESCE(MAX(seq), 0) FROM messages WHERE parent_id = ?) WHERE msg_id = ? AND uid = ?', r.id, r.id, uid);
    this.run('UPDATE activity SET seen = 1 WHERE uid = ? AND seen = 0 AND msg_id IN (SELECT id FROM messages WHERE parent_id = ?)', uid, r.id);
    this.sendTo([uid], { t: 'threads', spaceId: c.space_id, n: this.threadsUnread(uid, c.space_id) });
    this.sendActivity(uid, c.space_id);
  },
  follow(uid, { msgId, on }) {
    const { r, c } = this.msg(uid, msgId, true);
    const root = r.parent_id || r.id;
    if (on) this.run('INSERT OR IGNORE INTO follows (msg_id, uid, read_seq) VALUES (?, ?, ?)', root, uid, this.lastSeq(c.id));
    else this.run('DELETE FROM follows WHERE msg_id = ? AND uid = ?', root, uid);
    this.sendTo([uid], { t: 'threads', spaceId: c.space_id, n: this.threadsUnread(uid, c.space_id) });
  },
  // Les fils où j'ai écrit ou où on m'a mentionné, les plus récents d'abord
  threads(uid, { spaceId }) {
    const s = this.space(uid, spaceId);
    const rows = this.all(
      `SELECT r.*, f.read_seq AS my_read FROM follows f JOIN messages r ON r.id = f.msg_id JOIN channels c ON c.id = r.channel_id
       JOIN channel_members cm ON cm.channel_id = c.id AND cm.uid = f.uid
       WHERE f.uid = ? AND c.space_id = ? AND r.replies > 0 ORDER BY r.last_reply DESC LIMIT 40`, uid, s.id,
    );
    const roots = this.msgsOut(rows);
    const list = roots.map((root, i) => {
      const last = this.msgsOut(this.all('SELECT * FROM messages WHERE parent_id = ? AND deleted = 0 ORDER BY seq DESC LIMIT 2', root.id).reverse());
      return { root, last, unread: last.some((m) => m.seq > rows[i].my_read && m.uid !== uid) };
    });
    return { list, people: this.strangers(uid, list.flatMap((t) => [t.root, ...t.last])) };
  },
  send(uid, msg) { return this.post(uid, msg); },
  edit(uid, { msgId, text }) {
    const { r, c } = this.msg(uid, msgId, true);
    must(r.uid === uid && r.kind === 'text' && !c.archived_at, 'refused');
    text = typeof text === 'string' ? text.trim() : '';
    must(text || this.one('SELECT 1 AS x FROM files WHERE msg_id = ?', r.id), 'empty');
    must(text.length <= TEXT_MAX, 'too-long');
    const mentions = this.findMentions(text, uid, this.chanUids(c.id));
    this.run('UPDATE messages SET text = ?, norm = ?, mentions = ?, edited_at = ? WHERE id = ?', text, plain(text), mentions.length ? JSON.stringify(mentions) : null, Date.now(), r.id);
    this.sendUpdate(r);
  },
  // Son message, ou (pour un admin de l'espace) n'importe quel message d'un canal
  del(uid, { msgId }) {
    const { r, c } = this.msg(uid, msgId, true);
    must(r.kind !== 'system' && (r.uid === uid || (c.boss && c.kind !== 'dm')), 'refused');
    this.wipe(r);
  },
  react(uid, { msgId, emoji }) {
    const { r, c } = this.msg(uid, msgId, true);
    emoji = line(emoji, 16);
    must(emoji && !/[<>&\p{L}]/u.test(emoji) && r.kind !== 'system', 'invalid');
    if (this.one('SELECT 1 AS x FROM reactions WHERE msg_id = ? AND uid = ? AND emoji = ?', r.id, uid, emoji)) {
      this.run('DELETE FROM reactions WHERE msg_id = ? AND uid = ? AND emoji = ?', r.id, uid, emoji);
      this.dropActivity(`msg_id = ? AND actor = ? AND kind = 'reaction' AND text = ?`, r.id, uid, emoji);
    } else {
      must(this.one('SELECT COUNT(DISTINCT emoji) AS n FROM reactions WHERE msg_id = ?', r.id).n < 20, 'too-many');
      this.run('INSERT INTO reactions (msg_id, uid, emoji, at) VALUES (?, ?, ?, ?)', r.id, uid, emoji, Date.now());
      if (r.uid !== uid) this.addActivity(r.uid, { spaceId: c.space_id, kind: 'reaction', actor: uid, channelId: c.id, msgId: r.id, text: emoji });
    }
    this.sendUpdate(r);
  },
  vote(uid, { msgId, opt }) {
    const { r } = this.msg(uid, msgId, true);
    must(r.kind === 'poll', 'invalid');
    const d = JSON.parse(r.data);
    must(Number.isInteger(opt) && opt >= 0 && opt < d.options.length, 'invalid');
    const had = this.one('SELECT 1 AS x FROM votes WHERE msg_id = ? AND uid = ? AND opt = ?', r.id, uid, opt);
    if (!d.multi || had) this.run(`DELETE FROM votes WHERE msg_id = ? AND uid = ?${d.multi ? ' AND opt = ' + opt : ''}`, r.id, uid);
    if (!had) this.run('INSERT INTO votes (msg_id, uid, opt) VALUES (?, ?, ?)', r.id, uid, opt);
    this.sendUpdate(r);
  },
  // Sondage à réponse libre : écrire une réponse, ou changer la mienne (answerId).
  // Sans « plusieurs réponses », en écrire une autre remplace la première.
  answerPoll(uid, { msgId, answerId, text }) {
    const { r, c } = this.msg(uid, msgId, true);
    const d = r.kind === 'poll' ? JSON.parse(r.data) : {};
    must(d.open, 'invalid');
    must(!c.archived_at, 'archived');
    text = typeof text === 'string' ? text.trim().replace(/\n{3,}/g, '\n\n') : '';
    must(text, 'empty');
    must(text.length <= ANSWER_MAX, 'too-long');
    must(this.hit(`send:${uid}`, 90, MIN), 'too-many');
    const mine = this.all('SELECT id FROM poll_answers WHERE msg_id = ? AND uid = ?', r.id, uid);
    const had = answerId != null ? mine.find((a) => a.id === String(answerId)) : d.multi ? null : mine[0];
    must(answerId == null || had, 'not-found');
    if (had) {
      this.run('UPDATE poll_answers SET text = ? WHERE id = ?', text, had.id);
      this.syncAnswer(r, uid);
    } else {
      must(mine.length < ANSWERS_EACH, 'too-many');
      this.run(`DELETE FROM activity WHERE msg_id = ? AND actor = ? AND kind = 'answer'`, r.id, uid);
      this.run('INSERT INTO poll_answers (id, msg_id, uid, text, at) VALUES (?, ?, ?, ?, ?)', randomId(20), r.id, uid, text, Date.now());
      if (r.uid !== uid && this.chanUids(c.id).includes(r.uid)) this.addActivity(r.uid, { spaceId: c.space_id, kind: 'answer', actor: uid, channelId: c.id, msgId: r.id, text });
    }
    this.sendUpdate(r);
  },
  // Retirer une réponse : la sienne, celles de sa question, ou toutes pour un admin de l'espace (comme pour un message)
  dropAnswer(uid, { msgId, answerId }) {
    const { r, c } = this.msg(uid, msgId, true);
    const a = this.one('SELECT * FROM poll_answers WHERE id = ? AND msg_id = ?', String(answerId), r.id);
    must(a, 'not-found');
    must(a.uid === uid || r.uid === uid || (c.boss && c.kind !== 'dm'), 'refused');
    this.wipeAnswer(a);
  },
  pinMsg(uid, { msgId, pinned }) {
    const { r, c } = this.msg(uid, msgId, true);
    must(r.kind !== 'system', 'invalid');
    if (pinned) must(this.one('SELECT COUNT(*) AS n FROM messages WHERE channel_id = ? AND pinned_at IS NOT NULL', c.id).n < 100, 'too-many');
    this.run('UPDATE messages SET pinned_at = ?, pinned_by = ? WHERE id = ?', pinned ? Date.now() : null, pinned ? uid : null, r.id);
    this.sendUpdate(r);
  },
  pins(uid, { channelId }) {
    const c = this.chan(uid, channelId);
    const list = this.msgsOut(this.all('SELECT * FROM messages WHERE channel_id = ? AND pinned_at IS NOT NULL ORDER BY pinned_at DESC', c.id));
    return { list, people: this.strangers(uid, list) };
  },

  // ----- Retrouver -----
  search(uid, { spaceId, q, from, channelId, hasFile }) {
    const s = this.space(uid, spaceId);
    const words = plain(line(q, 100)).split(' ').filter(Boolean).slice(0, 6);
    must(words.length || from || channelId || hasFile, 'empty');
    const where = [`m.deleted = 0`, `m.kind != 'system'`, 'c.space_id = ?', `(c.kind = 'public' OR cm.uid IS NOT NULL)`];
    const args = [uid, s.id];
    for (const w of words) {
      where.push('(instr(m.norm, ?) > 0 OR EXISTS (SELECT 1 FROM files f WHERE f.msg_id = m.id AND instr(lower(f.name), ?) > 0))');
      args.push(w, w);
    }
    if (from) { where.push('m.uid = ?'); args.push(String(from)); }
    if (channelId) { where.push('m.channel_id = ?'); args.push(String(channelId)); }
    if (hasFile) where.push('EXISTS (SELECT 1 FROM files f WHERE f.msg_id = m.id)');
    const list = this.msgsOut(this.all(
      `SELECT m.* FROM messages m JOIN channels c ON c.id = m.channel_id LEFT JOIN channel_members cm ON cm.channel_id = c.id AND cm.uid = ?
       WHERE ${where.join(' AND ')} ORDER BY m.seq DESC LIMIT 60`, ...args,
    ));
    return { list, people: this.strangers(uid, list) };
  },
  files(uid, { spaceId, channelId }) {
    const s = channelId ? null : this.space(uid, spaceId);
    if (channelId) this.chan(uid, channelId);
    const list = this.all(
      `SELECT f.* FROM files f JOIN channels c ON c.id = f.channel_id LEFT JOIN channel_members cm ON cm.channel_id = c.id AND cm.uid = ?
       WHERE f.msg_id IS NOT NULL AND ${channelId ? 'c.id = ?' : 'c.space_id = ?'} AND (c.kind = 'public' OR cm.uid IS NOT NULL)
       ORDER BY f.at DESC LIMIT 200`, uid, channelId ? String(channelId) : s.id,
    ).map((f) => this.fileOut(f));
    return { list, people: this.strangers(uid, list) };
  },
  activity(uid, { spaceId }) {
    const s = this.space(uid, spaceId);
    const list = this.all('SELECT * FROM activity WHERE uid = ? AND space_id = ? ORDER BY id DESC LIMIT 80', uid, s.id)
      .map((a) => ({ id: a.id, kind: a.kind, uid: a.actor, channelId: a.channel_id, msgId: a.msg_id, taskId: a.task_id, text: a.text, at: a.at, seen: !!a.seen }));
    this.run('UPDATE activity SET seen = 1 WHERE uid = ? AND space_id = ?', uid, s.id);
    this.sendActivity(uid, s.id);
    return { list, people: this.strangers(uid, list) };
  },
  save(uid, { msgId, on }) {
    if (on) { const { r } = this.msg(uid, msgId); this.run('INSERT OR IGNORE INTO saved (uid, msg_id, at) VALUES (?, ?, ?)', uid, r.id, Date.now()); }
    else this.run('DELETE FROM saved WHERE uid = ? AND msg_id = ?', uid, String(msgId));
    this.sendTo([uid], { t: 'saved', msgId: String(msgId), on: !!on });
  },
  savedList(uid, { spaceId }) {
    const s = this.space(uid, spaceId);
    const list = this.msgsOut(this.all(
      `SELECT m.* FROM saved v JOIN messages m ON m.id = v.msg_id JOIN channels c ON c.id = m.channel_id
       LEFT JOIN channel_members cm ON cm.channel_id = c.id AND cm.uid = v.uid
       WHERE v.uid = ? AND c.space_id = ? AND m.deleted = 0 AND (c.kind = 'public' OR cm.uid IS NOT NULL) ORDER BY v.at DESC LIMIT 200`, uid, s.id,
    ));
    return { list, people: this.strangers(uid, list) };
  },

  // ----- Plus tard : rappels et messages programmés -----
  remind(uid, { spaceId, msgId, text, at }) {
    const s = this.space(uid, spaceId);
    must(Number.isFinite(at) && at > Date.now() && at < Date.now() + 366 * DAY, 'bad-time');
    must(this.one('SELECT COUNT(*) AS n FROM reminders WHERE uid = ?', uid).n < 200, 'too-many');
    let r = null;
    if (msgId) { r = this.msg(uid, msgId).r; text = r.text || 'Un message avec un fichier'; }
    text = line(text, 300);
    must(text, 'empty');
    const id = randomId(20);
    this.run('INSERT INTO reminders (id, uid, space_id, channel_id, msg_id, text, at) VALUES (?, ?, ?, ?, ?, ?, ?)', id, uid, s.id, r?.channel_id || null, r?.id || null, text, at);
    this.sendTo([uid], { t: 'reminder', reminder: this.reminderOut(this.one('SELECT * FROM reminders WHERE id = ?', id)) });
    this.plan();
  },
  unremind(uid, { reminderId }) {
    this.run('DELETE FROM reminders WHERE id = ? AND uid = ?', String(reminderId), uid);
    this.sendTo([uid], { t: 'reminderGone', id: String(reminderId) });
  },
  schedule(uid, { channelId, text, at }) {
    const c = this.chan(uid, channelId, true);
    text = typeof text === 'string' ? text.trim() : '';
    must(text, 'empty');
    must(text.length <= TEXT_MAX, 'too-long');
    must(Number.isFinite(at) && at > Date.now() && at < Date.now() + 366 * DAY, 'bad-time');
    must(this.one('SELECT COUNT(*) AS n FROM scheduled WHERE uid = ?', uid).n < 100, 'too-many');
    this.run('INSERT INTO scheduled (id, uid, channel_id, text, at, created_at) VALUES (?, ?, ?, ?, ?, ?)', randomId(20), uid, c.id, text, at, Date.now());
    this.sendTo([uid], { t: 'scheduled', list: this.scheduledOf(uid) });
    this.plan();
  },
  unschedule(uid, { schedId, now }) {
    const r = this.one('SELECT * FROM scheduled WHERE id = ? AND uid = ?', String(schedId), uid);
    must(r, 'not-found');
    if (now) this.post(uid, { channelId: r.channel_id, mid: r.id, text: r.text }, { far: true });
    this.run('DELETE FROM scheduled WHERE id = ?', r.id);
    this.sendTo([uid], { t: 'scheduled', list: this.scheduledOf(uid) });
  },

  // ----- Tâches -----
  tasks(uid, { spaceId }) {
    const s = this.space(uid, spaceId);
    // Les tâches finies depuis plus de 30 jours ne sont plus affichées
    return this.all(
      `SELECT t.* FROM tasks t LEFT JOIN channels c ON c.id = t.channel_id LEFT JOIN channel_members cm ON cm.channel_id = c.id AND cm.uid = ?
       WHERE t.space_id = ? AND (t.channel_id IS NULL OR c.kind = 'public' OR cm.uid IS NOT NULL) AND (t.done_at IS NULL OR t.done_at > ?)
       ORDER BY t.pos LIMIT 1000`, uid, s.id, Date.now() - 30 * DAY,
    ).map((t) => this.taskOut(t));
  },
  addTask(uid, { spaceId, channelId, msgId, task }) {
    const s = this.space(uid, spaceId);
    must(task && typeof task === 'object' && this.hit(`task:${uid}`, 300, DAY), 'too-many');
    const c = channelId ? this.chan(uid, channelId) : null;
    must(!c || c.space_id === s.id, 'invalid');
    const f = this.taskFields({ title: '', ...task }, s.id, c?.id);
    const msg = msgId && c ? this.msg(uid, msgId).r : null;
    const t = this.newTask(uid, s.id, c, f, msg && msg.channel_id === c.id ? msg.id : null);
    this.tellAssignee(uid, t);
    return this.taskOut(t);
  },
  // Répartir : confier d'un coup des tâches qui n'ont personne, et en créer de nouvelles
  shareTasks(uid, { spaceId, channelId, give, add }) {
    const s = this.space(uid, spaceId);
    const c = channelId ? this.chan(uid, channelId) : null;
    must(!c || c.space_id === s.id, 'invalid');
    must(Array.isArray(give) && Array.isArray(add) && give.length + add.length > 0 && give.length + add.length <= SHARE_MAX, 'invalid');
    // Tout est vérifié avant d'écrire : soit tout passe, soit rien ne change
    const given = new Map();
    let late = 0; // entre-temps, quelqu'un l'a prise, finie ou supprimée : on n'y touche pas
    for (const g of give) {
      const t = this.one('SELECT * FROM tasks WHERE id = ?', String(g?.taskId));
      if (!t || t.assignee || t.state === 'done') { late++; continue; }
      must(t.space_id === s.id && g.assignee, 'invalid');
      this.task(uid, t.id); // ai-je le droit de la voir ?
      given.set(t.id, this.taskFields({ assignee: g.assignee }, s.id, t.channel_id).assignee);
    }
    const fresh = add.map((a) => this.taskFields({ title: a?.title, assignee: a?.assignee || null }, s.id, c?.id));
    for (const _ of fresh) must(this.hit(`task:${uid}`, 300, DAY), 'too-many');
    const done = [];
    for (const [id, who] of given) { this.run('UPDATE tasks SET assignee = ? WHERE id = ?', who, id); done.push(this.sendTask(id)); }
    for (const f of fresh.reverse()) done.push(this.newTask(uid, s.id, c, f)); // la dernière d'abord : elles se rangent dans l'ordre écrit
    for (const who of new Set(done.map((t) => t.assignee))) this.tellAssignee(uid, ...done.filter((t) => t.assignee === who));
    return { given: done.filter((t) => t.assignee).length, late };
  },
  editTask(uid, { taskId, patch }) {
    const t = this.task(uid, taskId);
    must(patch && typeof patch === 'object', 'invalid');
    const f = this.taskFields(patch, t.space_id, t.channel_id);
    if (f.state && f.state !== t.state) f.done_at = f.state === 'done' ? Date.now() : null;
    const keys = Object.keys(f); // des noms de colonnes choisis par taskFields, jamais par le navigateur
    if (!keys.length) return;
    this.run(`UPDATE tasks SET ${keys.map((k) => `${k} = ?`).join(', ')} WHERE id = ?`, ...keys.map((k) => f[k]), t.id);
    const now = this.one('SELECT * FROM tasks WHERE id = ?', t.id);
    this.sendTo(this.taskAudience(now), { t: 'task', task: this.taskOut(now) });
    if (f.assignee && f.assignee !== t.assignee) this.tellAssignee(uid, now);
  },
  // Cocher une étape (seulement elle : quelqu'un d'autre peut en cocher une en même temps)
  tickStep(uid, { taskId, stepId, ok }) {
    const t = this.task(uid, taskId);
    const steps = JSON.parse(t.steps);
    const x = steps.find((s) => s.id === stepId);
    must(x, 'not-found');
    x.ok = !!ok;
    this.run('UPDATE tasks SET steps = ? WHERE id = ?', JSON.stringify(steps), t.id);
    this.sendTo(this.taskAudience(t), { t: 'task', task: this.taskOut(this.one('SELECT * FROM tasks WHERE id = ?', t.id)) });
  },
  delTask(uid, { taskId }) {
    const t = this.task(uid, taskId);
    must(t.created_by === uid || t.assignee === uid || RANK[this.role(t.space_id, uid)] >= 1, 'refused');
    const who = this.taskAudience(t);
    this.run('DELETE FROM tasks WHERE id = ?', t.id);
    this.dropActivity('task_id = ?', t.id);
    this.sendTo(who, { t: 'taskGone', id: t.id, spaceId: t.space_id });
  },

  // ----- La note partagée du canal -----
  note(uid, { channelId }) {
    const c = this.chan(uid, channelId);
    return { text: c.note, rev: c.note_rev, by: c.note_by, at: c.note_at };
  },
  saveNote(uid, { channelId, text, rev }) {
    const c = this.chan(uid, channelId, true);
    must(!c.archived_at, 'archived');
    must(typeof text === 'string' && text.length <= NOTE_MAX, 'too-long');
    // Quelqu'un d'autre l'a modifiée entre-temps : on n'écrase pas son travail
    if (rev !== c.note_rev) return { conflict: true, text: c.note, rev: c.note_rev, by: c.note_by };
    this.run('UPDATE channels SET note = ?, note_rev = note_rev + 1, note_by = ?, note_at = ? WHERE id = ?', text, uid, Date.now(), c.id);
    const out = { text, rev: c.note_rev + 1, by: uid, at: Date.now() };
    this.sendTo(this.audience(c), { t: 'note', channelId: c.id, ...out });
    return out;
  },

  // ----- Signaler à l'équipe de Papote (mêmes règles que Papote) -----
  // answerId : ce n'est pas le message qu'on signale, mais une réponse écrite dans ce sondage
  async report(uid, { msgId, answerId, reason, note }) {
    const { r, c } = this.msg(uid, msgId);
    const a = answerId == null ? null : this.one('SELECT * FROM poll_answers WHERE id = ? AND msg_id = ?', String(answerId), r.id);
    must(answerId == null || a, 'not-found');
    must(REASONS.includes(reason) && (a || r).uid !== uid && r.kind !== 'system', 'invalid');
    must(this.hit(`report:${uid}`, 30, HOUR), 'too-many');
    const files = (id) => this.all('SELECT * FROM files WHERE msg_id = ?', id);
    // L'admin voit le texte et les 10 messages avant et après, jamais les fichiers (juste leur nombre)
    const show = (m) => `${files(m.id).map(() => '[📎 Fichier]').join(' ')} ${m.kind === 'poll' ? '[Sondage] ' : ''}${m.text}`.trim();
    const near = (cmp, order, n) => this.all(
      `SELECT * FROM messages WHERE channel_id = ? AND deleted = 0 AND kind != 'system' AND parent_id IS ? AND seq ${cmp} ? ORDER BY seq ${order} LIMIT ${n}`, c.id, r.parent_id, r.seq,
    );
    const context = [...near('<', 'DESC', 10).reverse(), ...near('>=', 'ASC', 11)].map((m) => ({ id: m.id, who: this.one('SELECT username FROM people WHERE uid = ?', m.uid)?.username || 'compte supprimé', text: show(m).slice(0, 500), at: m.at, media: false }));
    if (!a) for (const f of files(r.id)) this.run('INSERT OR IGNORE INTO evidence (file_id, channel_id, msg_id, at) VALUES (?, ?, ?, ?)', f.id, c.id, r.id, Date.now());
    return this.env.PAPOTE.getByName('main').proReport({
      reporter: uid, msgId: (a || r).id, channelId: c.id, author: (a || r).uid, reason, note: String(note || ''), snapshot: a ? `[Réponse au sondage « ${r.text} »] ${a.text}` : show(r), context,
    });
  },

  // ----- Réunions prévues -----
  addMeet(uid, { channelId, meet }) {
    const c = this.chan(uid, channelId, true);
    must(!c.archived_at, 'archived');
    must(meet && typeof meet === 'object', 'invalid');
    must(this.hit(`meet:${uid}`, 60, DAY), 'too-many');
    const f = this.meetFields({ details: '', repeat: '', ...meet, title: meet.title, at: meet.at, mins: meet.mins });
    const id = randomId(20), mid = randomId(20), now = Date.now();
    const { tz } = this.one('SELECT tz FROM people WHERE uid = ?', uid);
    this.run('INSERT INTO meets (id, space_id, channel_id, msg_id, title, details, at, mins, repeat, tz, told, created_by, created_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)',
      id, c.space_id, c.id, mid, f.title, f.details, f.at, f.mins, f.repeat, tz, f.at - now <= MEET_SOON ? 1 : 0, uid, now);
    this.run('INSERT INTO meet_answers (meet_id, uid, yes) VALUES (?, ?, 1)', id, uid);
    try { this.post(uid, { channelId: c.id, mid, text: f.title }, { meet: this.one('SELECT * FROM meets WHERE id = ?', id) }); } catch (err) {
      for (const t of ['meet_answers WHERE meet_id', 'meets WHERE id']) this.run(`DELETE FROM ${t} = ?`, id);
      throw err;
    }
    this.sendMeet(id);
    this.plan();
    return { id };
  },
  editMeet(uid, { meetId, patch }) {
    const { m, c } = this.meet(uid, meetId, true);
    must(patch && typeof patch === 'object' && !c.archived_at, 'archived');
    if (patch.at === m.at) delete patch.at; // déjà commencée : on peut quand même changer le reste
    const f = this.meetFields(patch);
    const moved = f.at && f.at !== m.at;
    if (moved) {
      f.told = f.at - Date.now() <= MEET_SOON ? 1 : 0;
      f.tz = this.one('SELECT tz FROM people WHERE uid = ?', uid).tz;
    }
    const keys = Object.keys(f); // des noms de colonnes choisis ici, jamais par le navigateur
    if (!keys.length) return;
    this.run(`UPDATE meets SET ${keys.map((k) => `${k} = ?`).join(', ')} WHERE id = ?`, ...keys.map((k) => f[k]), m.id);
    if (f.title && m.msg_id) this.run(`UPDATE messages SET text = ?, norm = ? WHERE id = ? AND deleted = 0`, f.title, plain(f.title), m.msg_id);
    if (moved) {
      this.run('DELETE FROM meet_answers WHERE meet_id = ?', m.id); // nouvelle heure : on redemande qui vient
      this.run('INSERT INTO meet_answers (meet_id, uid, yes) VALUES (?, ?, 1)', m.id, uid);
      const now = this.one('SELECT * FROM meets WHERE id = ?', m.id);
      this.system(c.id, uid, `a déplacé la réunion « ${now.title} »`);
      this.notifyMeet(this.meetTargets(now, uid), c, now, `${this.nameOf(uid)} a déplacé une réunion`);
    }
    this.sendMeet(m.id);
    this.plan();
  },
  answerMeet(uid, { meetId, yes }) {
    const { m } = this.meet(uid, meetId);
    must([true, false, null].includes(yes), 'invalid');
    if (yes === null) this.run('DELETE FROM meet_answers WHERE meet_id = ? AND uid = ?', m.id, uid);
    else this.run('INSERT OR REPLACE INTO meet_answers (meet_id, uid, yes) VALUES (?, ?, ?)', m.id, uid, yes ? 1 : 0);
    this.sendMeet(m.id);
  },
  delMeet(uid, { meetId }) {
    const { m, c } = this.meet(uid, meetId, true);
    const targets = this.meetTargets(m, uid);
    this.run('DELETE FROM meet_answers WHERE meet_id = ?', m.id);
    this.run('DELETE FROM meets WHERE id = ?', m.id);
    this.sendTo(this.chanUids(c.id), { t: 'meetGone', id: m.id, channelId: c.id });
    const r = m.msg_id && this.one('SELECT * FROM messages WHERE id = ? AND deleted = 0', m.msg_id);
    if (r) this.sendUpdate(r);
    if (m.at + m.mins * MIN < Date.now()) return; // déjà passée : on range, sans déranger personne
    if (!c.archived_at) this.system(c.id, uid, `a annulé la réunion « ${m.title} »`);
    this.notifyMeet(targets, c, m, `${this.nameOf(uid)} a annulé une réunion`);
  },

  // ----- Réunions -----
  huddle(uid, { channelId, kind, to, data }, ws) {
    const c = this.chan(uid, channelId, true);
    must(['join', 'leave', 'state', 'offer', 'answer', 'ice'].includes(kind), 'invalid');
    const a = ws.deserializeAttachment();
    const here = a.huddle?.channelId === c.id;
    if (kind === 'join') {
      must(!c.archived_at, 'archived');
      this.leaveHuddles(uid); // une seule réunion à la fois, sur un seul appareil
      const info = this.huddleInfo(c.id);
      must(!info || info.members.length < HUDDLE_MAX, 'call-full');
      if (!info) must(this.hit(`huddle:${uid}`, 200, DAY), 'too-many');
      ws.serializeAttachment({ ...ws.deserializeAttachment(), huddle: { channelId: c.id, since: Date.now(), muted: !!data?.muted, cam: false, screen: false } });
      this.sendHuddle(c.id);
      if (!info) {
        const level = new Map(this.all('SELECT uid, notif FROM channel_members WHERE channel_id = ?', c.id).map((r) => [r.uid, r.notif]));
        this.notify(this.chanUids(c.id).filter((u) => u !== uid && level.get(u) !== 'none'), {
          title: `🎧 ${this.nameOf(uid)} lance une réunion`, body: c.kind === 'dm' ? 'Message direct' : `#${c.name}`, tag: `h-${c.id}`, go: `s=${c.space_id}&c=${c.id}`,
        });
      }
      return this.huddleInfo(c.id);
    }
    if (kind === 'leave') {
      if (here) { ws.serializeAttachment({ ...a, huddle: null }); this.sendHuddle(c.id); }
      return null;
    }
    must(here, 'refused');
    if (kind === 'state') {
      ws.serializeAttachment({ ...a, huddle: { ...a.huddle, muted: !!data?.muted, cam: !!data?.cam, screen: !!data?.screen } });
      this.sendHuddle(c.id);
      return null;
    }
    const str = JSON.stringify({ t: 'signal', channelId: c.id, from: uid, kind, data: data ?? null });
    for (const s of this.huddleSockets(c.id)) if (s.deserializeAttachment().uid === to) { try { s.send(str); } catch {} }
    return null;
  },
};

// =====================================================================
// Les adresses /api/pro/... (appelé par index.js)
// =====================================================================
export async function proRoute(request, env, url, { json, liveSession, sendBlob }) {
  const s = await liveSession(request, env);
  if (!s) return json({ error: 'logged-out' }, 401);
  const pro = env.PRO.getByName('main');
  const path = url.pathname.slice('/api/pro/'.length);

  // La connexion en direct
  if (path === 'ws' && request.method === 'GET') {
    if (request.headers.get('Upgrade') !== 'websocket') return json({ error: 'websocket' }, 426);
    const who = await env.PAPOTE.getByName('main').proIdentity(s.uid);
    if (!who) return json({ error: 'logged-out' }, 401);
    const headers = new Headers(request.headers);
    headers.set('X-Papote-Uid', s.uid);
    headers.set('X-Papote-Sid', s.sid);
    headers.set('X-Papote-Username', who.username);
    headers.set('X-Papote-Avatar', who.avatar || '');
    headers.set('X-Papote-Rules', who.rulesOk ? '1' : '0');
    return pro.fetch(new Request(url.toString(), { headers }));
  }

  // Envoyer un fichier : POST /api/pro/upload?channel=...&name=...&type=...&w=...&h=...
  if (path === 'upload' && request.method === 'POST') {
    const q = url.searchParams;
    const channelId = q.get('channel') || '';
    if (!ID_RE.test(channelId)) return json({ error: 'invalid' }, 400);
    if (Number(request.headers.get('Content-Length') || 0) > MAX_UPLOAD) return json({ error: 'too-big' }, 413);
    const data = await request.arrayBuffer();
    if (!data.byteLength) return json({ error: 'invalid' }, 400);
    if (data.byteLength > MAX_UPLOAD) return json({ error: 'too-big' }, 413);
    const r = await pro.registerFile(s.uid, channelId, { name: q.get('name'), type: q.get('type'), size: data.byteLength, w: Number(q.get('w')), h: Number(q.get('h')) });
    if (r.error) return json({ error: r.error }, r.error === 'too-big' ? 413 : 400);
    await env.BLOBS.getByName(`pro_${channelId}`).put(r.id, r.type, r.name, data);
    return json({ id: r.id });
  }

  // Le logo d'un espace : POST pour le changer (une petite image déjà réduite par le navigateur), GET pour le voir
  const lm = path.match(/^logo\/([A-Za-z0-9]+)$/);
  if (lm && ID_RE.test(lm[1])) {
    const store = env.BLOBS.getByName('pro_logos');
    if (request.method === 'POST') {
      const type = (request.headers.get('Content-Type') || '').toLowerCase();
      if (!['image/jpeg', 'image/png', 'image/webp'].includes(type)) return json({ error: 'invalid' }, 400);
      if (Number(request.headers.get('Content-Length') || 0) > LOGO_MAX) return json({ error: 'too-big' }, 413);
      const data = await request.arrayBuffer();
      if (!data.byteLength || data.byteLength > LOGO_MAX) return json({ error: 'too-big' }, 413);
      if (!(await pro.mayLogo(s.uid, lm[1]))) return json({ error: 'refused' }, 403);
      await store.del(lm[1]);
      await store.put(lm[1], type, 'logo', data);
      const logo = randomId(8);
      await pro.setLogo(lm[1], logo);
      return json({ logo });
    }
    if (request.method === 'GET') {
      const f = await pro.seesLogo(s.uid, lm[1]) && await store.get(lm[1]);
      if (!f || f.bad) return new Response('Introuvable', { status: 404 });
      return new Response(f.data, { headers: { 'Content-Type': f.type, 'Cache-Control': url.searchParams.get('v') ? 'private, max-age=31536000, immutable' : 'private, no-cache', 'X-Content-Type-Options': 'nosniff' } });
    }
  }

  // Voir ou télécharger un fichier : GET /api/pro/file/{canal}/{id}
  const m = path.match(/^file\/([A-Za-z0-9]+)\/([A-Za-z0-9]+)$/);
  if (m && ['GET', 'HEAD'].includes(request.method)) {
    if (!ID_RE.test(m[1]) || !ID_RE.test(m[2]) || !(await pro.fileAccess(s.uid, m[1], m[2]))) return new Response('Introuvable', { status: 404 });
    return sendBlob(request, env, `pro_${m[1]}`, m[2]);
  }
  return json({ error: 'not-found' }, 404);
}
