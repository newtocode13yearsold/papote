// Les petits outils partagés par Papote (index.js) et Papote Pro (pro.js).

export const MIN = 60 * 1000;
export const HOUR = 60 * MIN;
export const DAY = 24 * HOUR;
export const ID_RE = /^[A-Za-z0-9]{16,40}$/;     // ids des messages, photos, sessions
export const MAX_UPLOAD = 15 * 1024 * 1024;      // 15 Mo par fichier
export const IMAGE_TYPES = ['image/jpeg', 'image/png', 'image/webp', 'image/gif'];

export const enc = new TextEncoder();

export function b64url(bytes) {
  let s = '';
  for (const b of new Uint8Array(bytes)) s += String.fromCharCode(b);
  return btoa(s).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
}
export function unb64url(str) {
  const s = atob(str.replace(/-/g, '+').replace(/_/g, '/'));
  const out = new Uint8Array(s.length);
  for (let i = 0; i < s.length; i++) out[i] = s.charCodeAt(i);
  return out;
}
export function randomId(n = 20) {
  const A = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789';
  let s = '';
  for (const x of crypto.getRandomValues(new Uint8Array(n))) s += A[x % 62];
  return s;
}
export function cut(text, n) {
  return text.length > n ? text.slice(0, n) + '…' : text;
}
function concat(...parts) {
  const out = new Uint8Array(parts.reduce((n, p) => n + p.length, 0));
  let i = 0;
  for (const p of parts) { out.set(p, i); i += p.length; }
  return out;
}

// Une action refusée (on renvoie le code au navigateur, qui affiche un message)
export class Refuse extends Error {
  constructor(code) { super(code); this.code = code; }
}
export function must(ok, code = 'refused') { if (!ok) throw new Refuse(code); }

// ---------- Notifications "Web Push" (même quand Papote est fermé) ----------
// Le message est chiffré pour le téléphone/ordi qui le reçoit (RFC 8291), puis envoyé au
// service de notifications du navigateur (Google, Mozilla, Apple, Microsoft).
const PUSH_HOSTS = /^https:\/\/(fcm\.googleapis\.com|android\.googleapis\.com|updates\.push\.services\.mozilla\.com|push\.services\.mozilla\.com|[a-z0-9.-]+\.push\.apple\.com|[a-z0-9.-]+\.notify\.windows\.com)\//;

// L'adresse et les clés données par le navigateur sont-elles correctes ?
export function pushSubOk({ endpoint, p256dh, auth }) {
  return typeof endpoint === 'string' && endpoint.length < 1000 && PUSH_HOSTS.test(endpoint)
    && typeof p256dh === 'string' && /^[A-Za-z0-9_-]{80,100}$/.test(p256dh)
    && typeof auth === 'string' && /^[A-Za-z0-9_-]{16,30}$/.test(auth);
}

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

// Les clés des notifications : on les crée une fois (à garder dans la table meta), puis on les relit
export async function newVapid() {
  const kp = await crypto.subtle.generateKey({ name: 'ECDSA', namedCurve: 'P-256' }, true, ['sign', 'verify']);
  return JSON.stringify({
    priv: await crypto.subtle.exportKey('jwk', kp.privateKey),
    pub: b64url(await crypto.subtle.exportKey('raw', kp.publicKey)),
  });
}
export async function readVapid(value) {
  const v = JSON.parse(value);
  return {
    pub: v.pub,
    priv: await crypto.subtle.importKey('jwk', v.priv, { name: 'ECDSA', namedCurve: 'P-256' }, false, ['sign']),
  };
}
async function vapidHeader(vapid, endpoint, sub) {
  const aud = new URL(endpoint).origin;
  const head = b64url(enc.encode(JSON.stringify({ typ: 'JWT', alg: 'ES256' })));
  const body = b64url(enc.encode(JSON.stringify({ aud, exp: Math.floor(Date.now() / 1000) + 12 * 3600, sub })));
  const sig = await crypto.subtle.sign({ name: 'ECDSA', hash: 'SHA-256' }, vapid.priv, enc.encode(`${head}.${body}`));
  return `vapid t=${head}.${body}.${b64url(sig)}, k=${vapid.pub}`;
}
// Envoie une notification à un appareil. Renvoie false si l'appareil n'en veut plus (il faut l'oublier).
export async function sendPush(vapid, contact, s, data) {
  const body = await encryptPush(s.p256dh, s.auth, JSON.stringify(data));
  const r = await fetch(s.endpoint, {
    method: 'POST',
    headers: {
      TTL: '86400',
      Urgency: 'high',
      'Content-Encoding': 'aes128gcm',
      'Content-Type': 'application/octet-stream',
      Authorization: await vapidHeader(vapid, s.endpoint, contact),
    },
    body,
  });
  // L'appareil ne veut plus de notifications (désinstallé, autorisation retirée...)
  if (r.status === 404 || r.status === 410) return false;
  if (!r.ok) console.warn('push refusé', r.status, await r.text().catch(() => ''));
  return true;
}
