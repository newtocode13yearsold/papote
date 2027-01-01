// api.js — parle au serveur Papote (sur Cloudflare).
// - Les comptes : /api/signup, /api/login, /api/logout (un cookie garde la session)
// - Tout le reste passe par UNE connexion en direct (WebSocket) : messages, amis, qui est en ligne...
//   Si le réseau coupe, on se reconnecte tout seul, et les messages en attente partent dès que ça revient.

export class ApiError extends Error {
  constructor(code, reason = '') { super(code); this.code = code; this.reason = reason; } // reason : pourquoi le compte est suspendu
}

// Le mot de passe ne quitte jamais l'appareil tel quel : on envoie une "empreinte"
// (PBKDF2, 200 000 tours), que le serveur hache encore une fois avant de la ranger.
async function passwordKey(email, password) {
  const enc = new TextEncoder();
  const base = await crypto.subtle.importKey('raw', enc.encode(password), 'PBKDF2', false, ['deriveBits']);
  const bits = await crypto.subtle.deriveBits(
    { name: 'PBKDF2', hash: 'SHA-256', salt: enc.encode('papote-v1:' + email.trim().toLowerCase()), iterations: 200000 },
    base, 256,
  );
  return [...new Uint8Array(bits)].map((b) => b.toString(16).padStart(2, '0')).join('');
}

// L'ancienne version de Papote (Firebase) : sert seulement à reprendre les anciens comptes.
// Cette clé est publique (elle était déjà dans l'ancien site).
const FIREBASE_KEY = 'AIzaSyChq3Bf8gGbI5cXG0QYyvM8wcuS2rz8Mw0';

async function post(path, body) {
  let r;
  try {
    r = await fetch(path, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(body),
      credentials: 'same-origin',
    });
  } catch {
    throw new ApiError('network');
  }
  const data = await r.json().catch(() => ({}));
  if (!r.ok) throw new ApiError(data.error || 'server', data.reason);
  return data;
}

// Un id au hasard (pour les messages : le même id si on doit le renvoyer)
export function newId(n = 20) {
  const A = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789';
  let s = '';
  for (const x of crypto.getRandomValues(new Uint8Array(n))) s += A[x % 62];
  return s;
}

// ---------- La connexion en direct ----------
let ws = null;            // la WebSocket
let wanted = false;       // on veut être connecté (connecté au compte)
let ready = false;        // le serveur a envoyé l'état de départ
let onEvent = null;       // qui reçoit les nouvelles (app.js)
let wsPath = '/api/ws';   // Papote Pro utilise une autre adresse (pro/app.js)
let nextId = 1;
let retryDelay = 1000;
let retryTimer = null;
let pingTimer = null;
let pongTimer = null;
const pending = new Map(); // id -> { frame, resolve, reject, retry, sent }

function emit(ev) { try { onEvent?.(ev); } catch (err) { console.error(err); } }

function open() {
  clearTimeout(retryTimer);
  if (!wanted || ws) return;
  const sock = new WebSocket(`${location.protocol === 'https:' ? 'wss' : 'ws'}://${location.host}${wsPath}`);
  ws = sock;
  sock.onopen = () => {
    clearInterval(pingTimer);
    pingTimer = setInterval(ping, 25000);
  };
  sock.onmessage = (e) => {
    if (ws !== sock) return;
    if (e.data === 'pong') { clearTimeout(pongTimer); return; }
    let m;
    try { m = JSON.parse(e.data); } catch { return; }
    if (m.re != null) {
      const p = pending.get(m.re);
      if (!p) return;
      pending.delete(m.re);
      if (m.error) p.reject(new ApiError(m.error));
      else p.resolve(m.data);
      return;
    }
    if (m.t === 'ready') {
      ready = true;
      retryDelay = 1000;
      emit(m);
      // Ce qui attendait la connexion part maintenant (dans l'ordre)
      for (const p of pending.values()) {
        if (!p.sent) { sock.send(p.frame); p.sent = true; }
      }
      return;
    }
    emit(m);
  };
  sock.onclose = (e) => lost(sock, e.code);
}

// La connexion est perdue (ou fermée par le serveur)
function lost(sock, code) {
  if (ws !== sock) return;
  ws = null;
  ready = false;
  clearInterval(pingTimer);
  clearTimeout(pongTimer);
  for (const [id, p] of pending) {
    if (!p.sent) continue;
    if (p.retry) p.sent = false; // sera renvoyé (le serveur ne le compte pas deux fois)
    else { pending.delete(id); p.reject(new ApiError('network')); }
  }
  if (code === 4001) { stop(); emit({ t: 'loggedOut' }); return; }
  if (code === 4003) { stop(); emit({ t: 'loggedOut', banned: true }); return; }
  if (code === 4004) { stop(); emit({ t: 'loggedOut', deleted: true }); return; }
  if (!wanted) return;
  emit({ t: 'offline' });
  // Peut-être que la session est finie (cookie expiré)
  api.me().then((m) => { if (!m && wanted) { stop(); emit({ t: 'loggedOut' }); } }).catch(() => {});
  retryTimer = setTimeout(open, retryDelay);
  retryDelay = Math.min(retryDelay * 2, 15000);
}

// Toutes les 25 secondes on vérifie que la connexion marche encore (sinon on se reconnecte)
function ping() {
  const sock = ws;
  if (!sock || sock.readyState !== WebSocket.OPEN) return;
  sock.send('ping');
  clearTimeout(pongTimer);
  pongTimer = setTimeout(() => { lost(sock, 1006); try { sock.close(); } catch {} }, 10000);
}

function stop() {
  wanted = false;
  clearTimeout(retryTimer);
  const sock = ws;
  ws = null;
  ready = false;
  clearInterval(pingTimer);
  clearTimeout(pongTimer);
  try { sock?.close(1000); } catch {}
  for (const p of pending.values()) p.reject(new ApiError('logged-out'));
  pending.clear();
}

// Le réseau revient, ou l'appli revient à l'écran : on se reconnecte tout de suite
function reconnectNow() {
  if (wanted && !ws) { retryDelay = 1000; open(); }
}
window.addEventListener('online', reconnectNow);
document.addEventListener('visibilitychange', () => { if (document.visibilityState === 'visible') reconnectNow(); });

export const api = {
  // Qui suis-je ? -> { uid } ou null (pas connecté)
  async me() {
    let r;
    try { r = await fetch('/api/me', { cache: 'no-store', credentials: 'same-origin' }); } catch { throw new ApiError('network'); }
    if (!r.ok) throw new ApiError('server');
    const data = await r.json();
    return data.uid ? data : null;
  },
  // invite : le code du lien d'invitation qu'on a suivi (ou null)
  async signup(email, username, password, invite = null) {
    return post('/api/signup', { email, username, rules: true, invite, key: await passwordKey(email, password) });
  },
  async login(email, password) {
    return post('/api/login', { email, key: await passwordKey(email, password) });
  },
  // Compte de l'ancienne version : Firebase vérifie le mot de passe et nous donne une preuve,
  // que le serveur fait confirmer avant de recréer le compte (même pseudo)
  async migrate(email, password) {
    let r;
    try {
      r = await fetch(`https://identitytoolkit.googleapis.com/v1/accounts:signInWithPassword?key=${FIREBASE_KEY}`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ email, password, returnSecureToken: true }),
      });
    } catch { throw new ApiError('bad-credentials'); }
    const d = await r.json().catch(() => ({}));
    if (!r.ok || !d.idToken) {
      throw new ApiError(String(d.error?.message || '').startsWith('TOO_MANY_ATTEMPTS') ? 'too-many' : 'bad-credentials');
    }
    return post('/api/migrate', { idToken: d.idToken, email, key: await passwordKey(email, password) });
  },
  // Mot de passe oublié : le serveur envoie un lien par email
  async forgot(email) {
    return post('/api/forgot', { email });
  },
  // Un lien d'invitation -> { username } de celui qui invite
  async inviteInfo(code) {
    return post('/api/invite-info', { code });
  },
  // Le lien pour changer de mot de passe -> { email, username } du compte
  async resetInfo(token) {
    return post('/api/reset-info', { token });
  },
  async reset(token, email, password) {
    return post('/api/reset', { token, email, key: await passwordKey(email, password) });
  },
  // Photo de profil (déjà réduite) -> { avatar }
  async uploadAvatar(blob) {
    let r;
    try {
      r = await fetch('/api/avatar', { method: 'POST', body: blob, headers: { 'Content-Type': blob.type }, credentials: 'same-origin' });
    } catch { throw new ApiError('network'); }
    const data = await r.json().catch(() => ({}));
    if (!r.ok) throw new ApiError(data.error || 'server');
    return data;
  },
  // Envoyer une petite image (sticker, fond d'écran) : POST path -> réponse JSON
  async postImage(path, blob) {
    let r;
    try {
      r = await fetch(path, { method: 'POST', body: blob, headers: { 'Content-Type': blob.type }, credentials: 'same-origin' });
    } catch { throw new ApiError('network'); }
    const data = await r.json().catch(() => ({}));
    if (!r.ok) throw new ApiError(data.error || 'server');
    return data;
  },
  // Chercher des GIF -> [{ url, w, h, title }]
  async gifs(q) {
    let r;
    try { r = await fetch('/api/gif?' + new URLSearchParams({ q }), { credentials: 'same-origin' }); } catch { throw new ApiError('network'); }
    const data = await r.json().catch(() => ({}));
    if (!r.ok) throw new ApiError(data.error || 'server');
    return data.gifs || [];
  },
  // Supprimer mon compte pour toujours (il faut l'email et le mot de passe du compte)
  async deleteAccount(email, password) {
    const r = await post('/api/delete-account', { email, key: await passwordKey(email, password) });
    stop();
    return r;
  },
  // Corriger mon email : la clé du mot de passe dépend de l'email, il faut donc la refaire
  async changeEmail(email, newEmail, password) {
    return post('/api/change-email', {
      email, newEmail, key: await passwordKey(email, password), newKey: await passwordKey(newEmail, password),
    });
  },
  // Télécharger mes données -> le fichier (Blob)
  async myData() {
    let r;
    try { r = await fetch('/api/my-data', { cache: 'no-store', credentials: 'same-origin' }); } catch { throw new ApiError('network'); }
    if (!r.ok) throw new ApiError((await r.json().catch(() => ({}))).error || 'server');
    return r.blob();
  },
  async logout() {
    stop();
    try { await post('/api/logout', {}); } catch {}
  },

  // Se connecter en direct. handler reçoit { t: 'ready' | 'chat' | 'msg' | ... }
  connect(handler, path = '/api/ws') {
    wsPath = path;
    onEvent = handler;
    wanted = true;
    open();
  },
  get online() { return ready; },

  // Demander quelque chose au serveur. retry = on réessaie après une coupure (pour les messages)
  call(op, data = {}, { retry = false } = {}) {
    return new Promise((resolve, reject) => {
      if (!wanted) { reject(new ApiError('logged-out')); return; }
      const id = nextId++;
      // (attention : "id" et "op" sont réservés, une donnée qui s'appelle "id" serait écrasée)
      const p = { frame: JSON.stringify({ ...data, id, op }), resolve, reject, retry, sent: false };
      pending.set(id, p);
      if (ready && ws?.readyState === WebSocket.OPEN) { ws.send(p.frame); p.sent = true; }
      if (!retry) {
        setTimeout(() => {
          if (pending.get(id) === p) { pending.delete(id); reject(new ApiError('network')); }
        }, 15000);
      }
    });
  },

  // Envoyer une photo ou un fichier -> { promise (donne l'id), cancel() }
  upload(chatId, blob, meta, onProgress) {
    const xhr = new XMLHttpRequest();
    const q = new URLSearchParams({
      chat: chatId, kind: meta.kind, name: meta.name || 'fichier', type: meta.type || '',
      w: String(meta.w || ''), h: String(meta.h || ''),
    });
    const promise = new Promise((resolve, reject) => {
      xhr.onload = () => {
        let d = {};
        try { d = JSON.parse(xhr.responseText); } catch {}
        if (xhr.status === 200 && d.id) resolve(d.id);
        else reject(new ApiError(d.error || 'server'));
      };
      xhr.onerror = () => reject(new ApiError('network'));
      xhr.onabort = () => reject(new ApiError('canceled'));
    });
    xhr.open('POST', '/api/upload?' + q);
    xhr.setRequestHeader('Content-Type', 'application/octet-stream');
    xhr.upload.onprogress = (e) => onProgress?.(e.lengthComputable ? e.loaded / e.total : null);
    xhr.send(blob);
    return { promise, cancel: () => xhr.abort() };
  },
};
