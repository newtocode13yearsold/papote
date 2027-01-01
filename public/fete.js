// L'animation d'un message de fête de Team Papote, en plein écran :
// une fusée part du message, éclate, et ses étincelles écrivent l'année. Puis tout retombe.
// Pas de son. On la ferme en touchant l'écran ou avec une touche du clavier.

const RISE = 700;        // la fusée monte
const FALL = 5200;       // les chiffres retombent
const END = 6300;        // fini
const SIDE = [1700, 2200, 2700, 3300, 3800, 4400]; // les autres fusées, autour
const GRAVITY = 420;     // px par seconde²

let closeCurrent = null; // une seule animation à la fois

// year : « 2027 » (ou un autre nombre : le jackpot de la roue) ; name : le pseudo ; from : { x, y } d'où part la fusée
// text : la phrase en dessous ; into : la fenêtre ouverte, s'il y en a une (sinon l'animation serait cachée derrière)
export function playParty({ year, name, from, text = `Bonne année, ${name} !`, into = document.body }) {
  closeCurrent?.();
  const accent = getComputedStyle(document.documentElement).getPropertyValue('--accent').trim() || '#6d4aff';
  const GOLD = ['#ffd36b', '#ffc23d', '#ffb21f', '#ffe39a', '#fff1c9'];
  const COLORS = ['#ffd36b', '#ff8a7a', '#7fe3c8', '#8fb8ff', '#f6a8ff', accent];

  const sky = document.createElement('div');
  sky.className = 'party';
  sky.setAttribute('aria-hidden', 'true'); // le message dit déjà tout aux lecteurs d'écran
  const canvas = document.createElement('canvas');
  const words = document.createElement('p');
  words.className = 'party-words';
  words.textContent = text;
  sky.append(canvas, words);
  into.append(sky);

  const W = innerWidth;
  const H = innerHeight;
  const dpr = Math.min(devicePixelRatio || 1, 2);
  canvas.width = Math.round(W * dpr);
  canvas.height = Math.round(H * dpr);
  canvas.style.width = `${W}px`;
  canvas.style.height = `${H}px`;
  const ctx = canvas.getContext('2d');
  ctx.scale(dpr, dpr);

  // Où vont les étincelles : on dessine l'année en cachette, et on garde des points dedans
  const font = (px) => `900 ${px}px system-ui, -apple-system, "Segoe UI", Roboto, sans-serif`;
  const cx = W / 2;
  const cy = H * 0.42;
  ctx.font = font(100);
  const size = Math.min(H * 0.36, 260, (100 * Math.min(W * 0.86, 720)) / ctx.measureText(year).width);
  words.style.top = `${Math.round(cy + size * 0.55)}px`;
  const targets = pointsOf(year, font(size), size, W < 700 ? 640 : 1200);

  const pick = (list) => list[Math.floor(Math.random() * list.length)];
  const digits = targets.map(([x, y]) => {
    const a = Math.random() * Math.PI * 2;
    const v = (0.25 + 0.75 * Math.sqrt(Math.random())) * Math.min(W, H) * 1.5;
    return {
      x: cx, y: cy, vx: Math.cos(a) * v, vy: Math.sin(a) * v, tx: cx + x, ty: cy + y,
      color: pick(GOLD), r: 1.1 + Math.random() * 1.1, wait: Math.random() * 450, blink: 3 + Math.random() * 6, phase: Math.random() * 6.3,
    };
  });
  let sparks = [];
  const spark = (x, y, vx, vy, color, life, r = 1.4) => sparks.push({ x, y, vx, vy, color, life, left: life, r });
  const burst = (x, y, color) => {
    const n = W < 700 ? 46 : 70;
    const v = 150 + Math.random() * 130;
    for (let i = 0; i < n; i++) {
      const a = (i / n) * Math.PI * 2;
      const s = v * (0.45 + Math.random() * 0.55);
      spark(x, y, Math.cos(a) * s, Math.sin(a) * s, Math.random() < 0.2 ? '#ffffff' : color, 900 + Math.random() * 700);
    }
  };
  // Les fusées d'à côté : à gauche, à droite, plutôt au-dessus et en dessous des chiffres
  const sides = SIDE.map((at, i) => ({
    at, x: W * (i % 2 ? 0.62 + Math.random() * 0.3 : 0.08 + Math.random() * 0.3), y: H * (i % 3 === 2 ? 0.72 + Math.random() * 0.12 : 0.1 + Math.random() * 0.14),
    color: COLORS[i % COLORS.length],
  }));

  let t = 0;
  let before = null;
  let exploded = false;
  let frame = 0;
  const step = (now) => {
    // Si l'onglet passe derrière, l'animation attend (pas de grand saut au retour)
    const ms = before == null ? 0 : Math.min(now - before, 50);
    before = now;
    t += ms;
    const dt = ms / 1000;

    // On efface un peu à chaque image : ça laisse des traînées
    ctx.globalCompositeOperation = 'destination-out';
    ctx.globalAlpha = 1 - Math.exp(-dt * 13);
    ctx.fillRect(0, 0, W, H);
    ctx.globalCompositeOperation = 'lighter';

    if (t < RISE) {
      const p = 1 - (1 - t / RISE) ** 2.2;
      const x = from.x + (cx - from.x) * p;
      const y = from.y + (cy - from.y) * p;
      dot(x, y, 2.6, '#fff6dd', 1);
      for (let i = 0; i < 3; i++) spark(x, y, (Math.random() - 0.5) * 70, 40 + Math.random() * 90, pick(GOLD), 300 + Math.random() * 350, 1.1);
    } else {
      if (!exploded) {
        exploded = true;
        navigator.vibrate?.(20);
        sky.classList.add('lit');
        burst(cx, cy, '#fff1c9');
      }
      const out = Math.exp(-dt * 3.4);
      const home = 1 - Math.exp(-dt * 6.5);
      const fall = t > FALL;
      ctx.globalCompositeOperation = 'source-over'; // sinon l'or s'additionne à chaque image et devient blanc
      const fade = fall ? Math.max(0, 1 - (t - FALL) / (END - FALL - 100)) : 1;
      for (const d of digits) {
        if (fall) {
          if (!d.loose) { d.loose = true; d.vx = (Math.random() - 0.5) * 90; d.vy = -Math.random() * 110; }
          d.vy += GRAVITY * dt;
        } else {
          d.vx *= out; d.vy *= out;
          if (t > RISE + 320 + d.wait) { d.x += (d.tx - d.x) * home; d.y += (d.ty - d.y) * home; d.vx *= out; d.vy *= out; }
        }
        d.x += d.vx * dt;
        d.y += d.vy * dt;
        dot(d.x, d.y, d.r, d.color, fade * (0.72 + 0.28 * Math.sin((t / 1000) * d.blink + d.phase)));
      }
    }

    ctx.globalCompositeOperation = 'lighter';
    for (const s of sides) if (!s.done && t >= s.at) { s.done = true; burst(s.x, s.y, s.color); }
    for (const s of sparks) {
      s.left -= ms;
      s.vx *= Math.exp(-dt * 1.6);
      s.vy = s.vy * Math.exp(-dt * 1.6) + GRAVITY * 0.35 * dt;
      s.x += s.vx * dt;
      s.y += s.vy * dt;
      if (s.left > 0) dot(s.x, s.y, s.r, s.color, s.left / s.life);
    }
    sparks = sparks.filter((s) => s.left > 0);

    if (t > FALL) sky.classList.add('ending');
    if (t < END) frame = requestAnimationFrame(step);
    else close();
  };
  function dot(x, y, r, color, alpha) {
    ctx.globalAlpha = Math.max(0, alpha);
    ctx.fillStyle = color;
    ctx.beginPath();
    ctx.arc(x, y, r, 0, Math.PI * 2);
    ctx.fill();
  }

  function close() {
    if (closeCurrent !== close) return;
    closeCurrent = null;
    cancelAnimationFrame(frame);
    removeEventListener('keydown', onKey, true);
    sky.remove();
  }
  // N'importe quelle touche ferme ; Échap ne ferme que l'animation, pas la conversation derrière
  function onKey(e) {
    if (e.repeat) return;
    if (e.key === 'Escape') { e.preventDefault(); e.stopPropagation(); }
    close();
  }
  closeCurrent = close;
  addEventListener('keydown', onKey, true);
  sky.addEventListener('click', close);
  requestAnimationFrame(() => sky.classList.add('on'));
  frame = requestAnimationFrame(step);
}

// Des points répartis dans un texte, autour de son centre : environ « wanted »
function pointsOf(text, font, size, wanted) {
  const c = document.createElement('canvas');
  const g = c.getContext('2d', { willReadFrequently: true });
  g.font = font;
  const w = Math.ceil(g.measureText(text).width);
  const h = Math.ceil(size * 1.2);
  c.width = w;
  c.height = h;
  g.font = font; // changer la taille remet tout à zéro
  g.textAlign = 'center';
  g.textBaseline = 'middle';
  g.fillText(text, w / 2, h / 2);
  const { data } = g.getImageData(0, 0, w, h);
  const inside = [];
  for (let y = 0; y < h; y += 2) for (let x = 0; x < w; x += 2) if (data[(y * w + x) * 4 + 3] > 128) inside.push([x, y]);
  // Une grille un peu décalée au hasard : plus net que des points tirés au sort
  const gap = Math.max(3, Math.sqrt((inside.length * 4) / wanted));
  const seen = new Set();
  const out = [];
  for (const [x, y] of inside) {
    const cell = `${Math.floor(x / gap)}_${Math.floor(y / gap)}`;
    if (seen.has(cell)) continue;
    seen.add(cell);
    out.push([x - w / 2 + Math.random() * gap * 0.35, y - h / 2 + Math.random() * gap * 0.35]);
  }
  return out;
}
