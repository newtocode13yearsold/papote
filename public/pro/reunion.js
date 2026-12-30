// Les réunions : micro, caméra et partage d'écran. Chacun est relié directement aux autres (8 personnes maximum).
// Le serveur dit juste qui est là et fait passer les « signaux » pour se trouver.
import { api } from '../api.js';
import { S, A, chan, nameOf, avatar, chanLabel, errorText } from './etat.js';
import { h, fill, $, icon, iconBtn, toast, plural } from './outils.js';

let H = null; // ma réunion : { channelId, mic, cam, screen, peers: Map(uid → pair), ice, small }
export const inHuddle = (id) => !!H && (!id || H.channelId === id);

const send = (kind, to, data) => api.call('huddle', { channelId: H.channelId, kind, to, data });
const tellState = () => send('state', null, { muted: !H.mic.enabled, cam: !!H.cam, screen: !!H.screen }).catch(() => {});

export async function joinHuddle(channelId) {
  if (H?.channelId === channelId) return;
  if (H) leaveHuddle();
  if (!navigator.mediaDevices?.getUserMedia || !window.RTCPeerConnection) return toast('Ce navigateur ne sait pas faire de réunion.');
  let stream;
  try { stream = await navigator.mediaDevices.getUserMedia({ audio: { echoCancellation: true, noiseSuppression: true } }); } catch (err) {
    return toast(err?.name === 'NotAllowedError' ? 'Autorise le micro dans ton navigateur pour entrer dans la réunion.' : 'Aucun micro trouvé.');
  }
  let ice = [{ urls: ['stun:stun.cloudflare.com:3478'] }];
  try { const r = await fetch('/api/turn', { cache: 'no-store' }); if (r.ok) ice = (await r.json()).iceServers; } catch {}
  if (H) { stream.getTracks().forEach((t) => t.stop()); return; } // double clic
  H = { channelId, stream, mic: stream.getAudioTracks()[0], cam: null, screen: null, peers: new Map(), ice, small: false };
  await enter();
}
// Entrer (ou revenir après une coupure) : je me relie à tous ceux qui sont déjà là
async function enter() {
  const me = H;
  try {
    const info = await api.call('huddle', { channelId: H.channelId, kind: 'join', data: { muted: !H.mic.enabled } });
    if (H !== me) return;
    S.huddles[H.channelId] = info;
    if (H.cam || H.screen) tellState();
    for (const m of info.members) if (m.uid !== S.me.uid) pair(m.uid);
    paintHuddle();
  } catch (err) { toast(errorText(err)); end(); }
}
export function rejoinHuddle() {
  if (!H) return;
  for (const uid of [...H.peers.keys()]) unpair(uid);
  enter();
}

function pair(uid) {
  const pc = new RTCPeerConnection({ iceServers: H.ice });
  const P = { uid, pc, polite: S.me.uid < uid, making: false, ignore: false, cam: null, screen: null, screenId: null, streams: new Map(), audio: h('audio', { autoplay: true }) };
  H.peers.set(uid, P);
  const mine = () => H?.peers.get(uid) === P;
  pc.onnegotiationneeded = async () => {
    try { P.making = true; await pc.setLocalDescription(); if (mine()) await send('offer', uid, desc(pc)); } catch (err) { console.warn('offre', err); } finally { P.making = false; }
  };
  pc.onicecandidate = (e) => { if (e.candidate && mine()) send('ice', uid, e.candidate.toJSON()).catch(() => {}); };
  pc.ontrack = (e) => {
    const st = e.streams[0] || new MediaStream([e.track]);
    if (e.track.kind === 'audio') { P.audio.srcObject = st; P.audio.play().catch(() => {}); return; }
    P.streams.set(st.id, st);
    st.onremovetrack = () => { if (!st.getVideoTracks().length) P.streams.delete(st.id); paintHuddle(); };
    paintHuddle();
  };
  pc.onconnectionstatechange = () => {
    if (!mine()) return;
    if (pc.connectionState === 'failed') pc.restartIce();
    paintHuddle();
  };
  for (const t of [H.mic, H.cam]) if (t) pc.addTrack(t, H.stream);
  if (H.screen) pc.addTrack(H.screen.getVideoTracks()[0], H.screen);
  return P;
}
// Avec la description, on dit quel flux est l'écran partagé (les autres sont des caméras)
const desc = (pc) => ({ type: pc.localDescription.type, sdp: pc.localDescription.sdp, screenId: H.screen?.id || null });
function unpair(uid) {
  const P = H.peers.get(uid);
  if (!P) return;
  P.pc.close(); P.audio.srcObject = null;
  H.peers.delete(uid);
}
// Deux personnes peuvent proposer en même temps : la « polie » laisse passer l'autre
export async function onSignal({ channelId, from, kind, data }) {
  if (H?.channelId !== channelId || !data) return;
  const P = H.peers.get(from) || (kind === 'offer' ? pair(from) : null);
  if (!P) return;
  try {
    if (kind === 'ice') { try { await P.pc.addIceCandidate(data); } catch (err) { if (!P.ignore) throw err; } return; }
    const clash = data.type === 'offer' && (P.making || P.pc.signalingState !== 'stable');
    P.ignore = !P.polite && clash;
    if (P.ignore) return;
    P.screenId = data.screenId;
    await P.pc.setRemoteDescription({ type: data.type, sdp: data.sdp });
    if (data.type === 'offer') { await P.pc.setLocalDescription(); if (H?.peers.get(from) === P) await send('answer', from, desc(P.pc)); }
    paintHuddle();
  } catch (err) { console.warn('signal', kind, err); }
}
export function onHuddle({ channelId, huddle }) {
  if (huddle) S.huddles[channelId] = huddle; else delete S.huddles[channelId];
  if (H?.channelId === channelId) {
    const here = new Set(huddle?.members.map((m) => m.uid));
    for (const uid of [...H.peers.keys()]) if (!here.has(uid)) { unpair(uid); toast(`${nameOf(uid)} a quitté la réunion`); }
    paintHuddle();
  }
}
export function onHuddleOut({ channelId }) { if (H?.channelId === channelId) { end(); toast('Tu as quitté la réunion sur cet appareil.'); } }

function end() {
  if (!H) return;
  for (const uid of [...H.peers.keys()]) unpair(uid);
  H.stream.getTracks().forEach((t) => t.stop());
  H.screen?.getTracks().forEach((t) => t.stop());
  H = null;
  paintHuddle();
  A.repaint();
}
export function leaveHuddle() { if (H) { send('leave').catch(() => {}); end(); } }

function toggleMic() { H.mic.enabled = !H.mic.enabled; tellState(); paintHuddle(); }
async function toggleCam() {
  if (H.cam) {
    const t = H.cam; H.cam = null;
    for (const P of H.peers.values()) { const s = P.pc.getSenders().find((x) => x.track === t); if (s) P.pc.removeTrack(s); }
    H.stream.removeTrack(t); t.stop();
  } else {
    const me = H;
    let t;
    try { [t] = (await navigator.mediaDevices.getUserMedia({ video: { facingMode: 'user', width: { ideal: 1280 } } })).getVideoTracks(); } catch { return toast('Impossible d’allumer la caméra. Vérifie qu’elle est autorisée et pas déjà utilisée.'); }
    if (H !== me || H.cam) { t.stop(); return; }
    H.cam = t; H.stream.addTrack(t);
    for (const P of H.peers.values()) P.pc.addTrack(t, H.stream);
  }
  tellState(); paintHuddle();
}
async function toggleScreen() {
  if (H.screen) {
    const st = H.screen; H.screen = null;
    const t = st.getVideoTracks()[0];
    for (const P of H.peers.values()) { const s = P.pc.getSenders().find((x) => x.track === t); if (s) P.pc.removeTrack(s); }
    t.stop();
  } else {
    const me = H;
    let st;
    try { st = await navigator.mediaDevices.getDisplayMedia({ video: true }); } catch { return; } // annulé
    if (H !== me) { st.getTracks().forEach((t) => t.stop()); return; }
    H.screen = st;
    const t = st.getVideoTracks()[0];
    t.onended = () => { if (H?.screen === st) toggleScreen(); }; // bouton « arrêter » du navigateur
    for (const P of H.peers.values()) P.pc.addTrack(t, st);
  }
  tellState(); paintHuddle();
}

// ---------- Affichage : une barre tout en haut, et les images dessous ----------
const tiles = new Map(); // une <video> par image : on la garde pour ne pas couper le son ni l'image
function tile(key, stream, label, cls) {
  let t = tiles.get(key);
  if (!t) {
    const v = h('video', { autoplay: true, playsinline: true });
    v.muted = true; // le son passe par <audio>
    t = { v, el: h('figure', { class: cls, ondblclick: () => v.requestFullscreen?.().catch(() => {}) }, v, h('figcaption', null, label)) };
    tiles.set(key, t);
  }
  if (t.v.srcObject !== stream) { t.v.srcObject = stream; t.v.play().catch(() => {}); }
  return t.el;
}
export function paintHuddle() {
  const box = $('huddle');
  box.hidden = !H;
  if (!H) { box.replaceChildren(); tiles.clear(); return; }
  const c = chan(H.channelId);
  const members = S.huddles[H.channelId]?.members || [];
  const stage = [];
  if (H.screen) stage.push(['me-screen', H.screen, 'Ton écran', 'wide']);
  if (H.cam) stage.push(['me-cam', H.stream, 'Toi', 'mirror']);
  for (const P of H.peers.values()) {
    const m = members.find((x) => x.uid === P.uid);
    for (const st of P.streams.values()) {
      const isScreen = st.id === P.screenId;
      if (!st.getVideoTracks().length || !(isScreen ? m?.screen : m?.cam)) continue;
      stage.push([`${P.uid}-${st.id}`, st, isScreen ? `Écran : ${nameOf(P.uid)}` : nameOf(P.uid), isScreen ? 'wide' : '']);
    }
  }
  for (const k of [...tiles.keys()]) if (!stage.some(([x]) => x === k)) { tiles.get(k).v.srcObject = null; tiles.delete(k); }
  const bar = h('div', { class: 'hbar' }, icon('head'),
    h('button', { type: 'button', class: 'plainbtn', onclick: () => A.go({ view: 'chan', channelId: H.channelId, spaceId: c?.spaceId }) }, h('strong', null, c ? chanLabel(c) : 'Réunion'), h('small', null, plural(members.length, 'personne'))),
    h('div', { class: 'who2' }, members.map((m) => {
      const P = H.peers.get(m.uid);
      const wait = P && P.pc.connectionState !== 'connected';
      return h('span', { class: `${m.muted ? 'muted' : ''} ${wait ? 'wait' : ''}`, title: `${nameOf(m.uid)}${m.muted ? ' (micro coupé)' : ''}${wait ? ' (connexion…)' : ''}` }, avatar(m.uid, 'xs'), m.muted ? icon('micoff') : null);
    })),
    iconBtn(H.mic.enabled ? 'mic' : 'micoff', H.mic.enabled ? 'Couper mon micro' : 'Rallumer mon micro', toggleMic, H.mic.enabled ? '' : 'off', { 'aria-pressed': String(!H.mic.enabled) }),
    iconBtn('cam', H.cam ? 'Couper ma caméra' : 'Allumer ma caméra', toggleCam, H.cam ? 'on' : ''),
    navigator.mediaDevices.getDisplayMedia ? iconBtn('screen', H.screen ? 'Arrêter le partage d’écran' : 'Partager mon écran', toggleScreen, H.screen ? 'on' : '') : null,
    stage.length ? iconBtn('down', H.small ? 'Montrer les images' : 'Cacher les images', () => { H.small = !H.small; paintHuddle(); }, H.small ? '' : 'up') : null,
    h('button', { type: 'button', class: 'btn danger small', onclick: leaveHuddle }, 'Quitter'));
  let st = box.querySelector('.stage');
  if (!st) { st = h('div', { class: 'stage' }); fill(box, bar, st); } else box.firstChild.replaceWith(bar);
  st.hidden = !stage.length || H.small;
  const els = stage.map((x) => tile(...x));
  for (const el of [...st.children]) if (!els.includes(el)) el.remove();
  for (const el of els) if (el.parentNode !== st) st.append(el);
}
window.addEventListener('pagehide', () => { if (H) leaveHuddle(); });
