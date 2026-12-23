import { dist, mid, clamp, OneEuro2, classify, snapShape, bbox, wedgeIndex, pathLength } from './geom.js';
import { WorkshopHands } from './workshop.js';

/* ---------- constants ---------- */
const MP_VER = '0.10.14';
const MP_URL = `https://cdn.jsdelivr.net/npm/@mediapipe/tasks-vision@${MP_VER}/vision_bundle.mjs`;
const MP_WASM = `https://cdn.jsdelivr.net/npm/@mediapipe/tasks-vision@${MP_VER}/wasm`;
const MP_MODEL = 'https://storage.googleapis.com/mediapipe-models/hand_landmarker/hand_landmarker/float16/1/hand_landmarker.task';
const TESS_URL = 'https://cdn.jsdelivr.net/npm/tesseract.js@5/dist/tesseract.min.js';

const PALETTE = [
  ['CYAN', '#00f0ff'], ['MAGENTA', '#ff2bd6'], ['LIME', '#7dff6b'], ['AMBER', '#ffb300'],
  ['RED', '#ff3b5c'], ['VIOLET', '#9b5cff'], ['WHITE', '#f4f8ff'],
];
const VOICE_COLORS = { cyan: 0, blue: 0, magenta: 1, pink: 1, green: 2, lime: 2, yellow: 3, orange: 3, amber: 3, red: 4, purple: 5, violet: 5, white: 6 };
const MENU = ['DRAW', 'PLAN', 'WRITE', 'COLOR', 'UNDO', 'CLEAR', 'SAVE', 'FLIP'];
const BONES = [[0,1],[1,2],[2,3],[3,4],[0,5],[5,6],[6,7],[7,8],[5,9],[9,10],[10,11],[11,12],[9,13],[13,14],[14,15],[15,16],[13,17],[17,18],[18,19],[19,20],[0,17]];
const HINTS = {
  draw: 'POINT to draw  |  FIST to erase  |  PINCH and hold for menu',
  plan: 'Hold PEACE to create a card  |  PINCH to grab  |  two hands PINCH to scale and rotate  |  hold FIST to delete',
  write: 'WRITE BIG in the air with your index finger, then pause to convert to a card',
  workshop: '',
};
const STORE = 'gesturelab.v1';
const CARD_W = 190, CARD_H = 104;

/* ---------- state ---------- */
const S = {
  mode: 'draw', color: 0, brush: 6, snap: true, mirror: true, facing: 'user',
  strokes: [], cards: [], links: [], started: false, cameraOn: false,
};
let writeBuf = [];
let lastWriteT = 0;
let ocrBusy = false;
let history = [];
let nextId = 1;
const hands = new Map();
let menu = null;
let particles = [];
let flashMsg = null;
let landmarker = null;
let stream = null;
let V = { vw: 0, vh: 0, s: 1, dx: 0, dy: 0 };
let W = innerWidth, H = innerHeight, dpr = 1;

const $ = (s) => document.querySelector(s);
const cv = $('#stage');
const ctx = cv.getContext('2d');
const ink = document.createElement('canvas');
const ictx = ink.getContext('2d');
const overlay = document.createElement('canvas');
const video = $('#cam');
const calm = matchMedia('(prefers-reduced-motion: reduce)');
const shop = new WorkshopHands({ frame: $('#ws-frame'), canvas: $('#ws-hands'), hint: $('#ws-hint'), bones: BONES });

/* ---------- persistence + undo ---------- */
function save() {
  clearTimeout(save.t);
  save.t = setTimeout(() => {
    try {
      localStorage.setItem(STORE, JSON.stringify({ strokes: S.strokes, cards: S.cards.map(stripCard), links: S.links, color: S.color, brush: S.brush, snap: S.snap, nextId }));
    } catch (e) { /* storage full or blocked: ignore */ }
  }, 300);
}
const stripCard = (c) => ({ id: c.id, x: c.x, y: c.y, s: c.s, r: c.r, text: c.text, color: c.color, ink: c.ink });
function load() {
  try {
    const d = JSON.parse(localStorage.getItem(STORE) || 'null');
    if (!d) return;
    S.strokes = d.strokes || [];
    S.cards = (d.cards || []).map((c) => ({ ...c, holders: {} }));
    S.links = d.links || [];
    S.color = d.color ?? 0;
    S.brush = d.brush ?? 6;
    S.snap = d.snap ?? true;
    nextId = d.nextId || 1;
  } catch (e) { /* ignore corrupt save */ }
}
function pushUndo(fn) {
  history.push(fn);
  if (history.length > 60) history.shift();
}
function undo() {
  const fn = history.pop();
  if (!fn) return toast('NOTHING TO UNDO');
  fn();
  redrawInk();
  save();
  toast('UNDO');
}
function clearAll() {
  const snap = { strokes: S.strokes, cards: S.cards, links: S.links };
  if (!snap.strokes.length && !snap.cards.length && !writeBuf.length) return toast('ALREADY CLEAR');
  S.strokes = []; S.cards = []; S.links = []; writeBuf = [];
  pushUndo(() => { S.strokes = snap.strokes; S.cards = snap.cards; S.links = snap.links; });
  redrawInk();
  save();
  toast('CLEARED  (UNDO TO RESTORE)');
}

/* ---------- ui helpers ---------- */
let toastT;
function toast(msg) {
  const el = $('#toast');
  el.textContent = msg;
  el.classList.add('on');
  clearTimeout(toastT);
  toastT = setTimeout(() => el.classList.remove('on'), 1600);
}
function setMode(m) {
  if (m === 'workshop' || S.mode === 'workshop') {
    // finish anything a hand was doing before the other side takes over
    menu = null;
    for (const k of [...hands.keys()]) dropHand(k);
    shop.reset();
  }
  S.mode = m;
  $('#workshop').hidden = m !== 'workshop';
  $('#hud').classList.toggle('away', m === 'workshop');
  if (m === 'workshop') shop.open();
  document.querySelectorAll('.tab').forEach((b) => b.classList.toggle('active', b.dataset.mode === m));
  $('#hint').textContent = HINTS[m];
  if (m === 'write') loadOcr();
  if (m !== 'workshop') toast(m.toUpperCase() + ' MODE');
}
function nextColor() {
  S.color = (S.color + 1) % PALETTE.length;
  syncSwatch();
  save();
  toast(PALETTE[S.color][0]);
}
function syncSwatch() {
  const c = PALETTE[S.color][1];
  const sw = $('#swatch');
  sw.style.background = c;
  sw.style.color = c;
  $('#b-snap').classList.toggle('on', S.snap);
}
const curColor = () => PALETTE[S.color][1];

/* ---------- canvas sizing ---------- */
function resize() {
  W = innerWidth; H = innerHeight;
  dpr = Math.min(window.devicePixelRatio || 1, 1.5);
  for (const c of [cv, ink, overlay]) { c.width = Math.round(W * dpr); c.height = Math.round(H * dpr); }
  ictx.setTransform(dpr, 0, 0, dpr, 0, 0);
  buildOverlay();
  redrawInk();
}
function buildOverlay() {
  // vignette and scanlines sit in the page as a still layer, so no frame has to repaint them
  const o = overlay.getContext('2d');
  o.setTransform(dpr, 0, 0, dpr, 0, 0);
  o.clearRect(0, 0, W, H);
  const g = o.createRadialGradient(W / 2, H / 2, Math.min(W, H) * 0.35, W / 2, H / 2, Math.max(W, H) * 0.75);
  g.addColorStop(0, 'rgba(0,0,0,0)');
  g.addColorStop(1, 'rgba(0,4,12,0.65)');
  o.fillStyle = g;
  o.fillRect(0, 0, W, H);
  o.fillStyle = 'rgba(0,240,255,0.035)';
  for (let y = 0; y < H; y += 4) o.fillRect(0, y, W, 1);
  o.strokeStyle = 'rgba(0,240,255,0.8)';
  o.lineWidth = 2;
  const m = 14, l = 26;
  const top = 56;
  for (const [x, y, sx, sy] of [[m, top, 1, 1], [W - m, top, -1, 1], [m, H - 70, 1, -1], [W - m, H - 70, -1, -1]]) {
    o.beginPath(); o.moveTo(x, y + sy * l); o.lineTo(x, y); o.lineTo(x + sx * l, y); o.stroke();
  }
}

/* ---------- drawing primitives ---------- */
function paintStroke(c, s, glow = true) {
  const pts = s.pts;
  if (!pts.length) return;
  c.save();
  c.lineCap = 'round'; c.lineJoin = 'round';
  const path = () => {
    c.beginPath();
    c.moveTo(pts[0].x, pts[0].y);
    if (pts.length === 1) c.lineTo(pts[0].x + 0.1, pts[0].y);
    for (let i = 1; i < pts.length - 1; i++) {
      c.quadraticCurveTo(pts[i].x, pts[i].y, (pts[i].x + pts[i + 1].x) / 2, (pts[i].y + pts[i + 1].y) / 2);
    }
    if (pts.length > 1) c.lineTo(pts[pts.length - 1].x, pts[pts.length - 1].y);
  };
  c.strokeStyle = s.color;
  if (glow) { c.lineWidth = s.w; c.shadowColor = s.color; c.shadowBlur = 16; }
  else { c.globalAlpha = 0.25; c.lineWidth = s.w * 2.6; path(); c.stroke(); c.globalAlpha = 1; c.lineWidth = s.w; }
  path(); c.stroke();
  c.shadowBlur = 0; c.strokeStyle = 'rgba(255,255,255,0.75)'; c.lineWidth = Math.max(1, s.w * 0.33);
  path(); c.stroke();
  c.restore();
}
function redrawInk() {
  ictx.setTransform(dpr, 0, 0, dpr, 0, 0);
  ictx.clearRect(0, 0, W, H);
  for (const s of S.strokes) paintStroke(ictx, s);
}

function wrapText(c, text, maxW) {
  const words = String(text).split(/\s+/);
  const lines = [];
  let line = '';
  for (const w of words) {
    const t = line ? line + ' ' + w : w;
    if (c.measureText(t).width > maxW && line) { lines.push(line); line = w; } else line = t;
  }
  if (line) lines.push(line);
  return lines.slice(0, 4);
}
function paintCard(c, card, t, glowBoost = 0) {
  const w = CARD_W * card.s, h = CARD_H * card.s;
  c.save();
  c.translate(card.x, card.y);
  c.rotate(card.r);
  const held = Object.keys(card.holders || {}).length > 0;
  c.fillStyle = 'rgba(4,16,28,0.78)';
  c.beginPath(); c.rect(-w / 2, -h / 2, w, h); c.fill();
  c.strokeStyle = card.color; c.globalAlpha = held ? 0.4 : 0.22; c.lineWidth = held ? 9 : 6; c.stroke();
  c.globalAlpha = 1; c.lineWidth = held ? 2.5 : 1.5; c.stroke();
  c.lineWidth = 3;
  c.beginPath();
  const k = 12 * card.s;
  c.moveTo(-w / 2, -h / 2 + k); c.lineTo(-w / 2, -h / 2); c.lineTo(-w / 2 + k, -h / 2);
  c.moveTo(w / 2 - k, h / 2); c.lineTo(w / 2, h / 2); c.lineTo(w / 2, h / 2 - k);
  c.stroke();
  if (card.ink) {
    const k = Math.min((w - 26 * card.s) / Math.max(card.ink.w, 1), (h - 22 * card.s) / Math.max(card.ink.h, 1));
    c.save(); c.translate(-card.ink.w * k / 2, -card.ink.h * k / 2); c.scale(k, k);
    c.strokeStyle = '#e8fbff'; c.lineCap = 'round'; c.lineJoin = 'round'; c.lineWidth = 3 / k * card.s;
    for (const st of card.ink.strokes) { c.beginPath(); st.forEach((q, i) => (i ? c.lineTo(q[0], q[1]) : c.moveTo(q[0], q[1]))); c.stroke(); }
    c.restore();
    c.restore();
    return;
  }
  c.fillStyle = '#e8fbff';
  const fs = 17 * card.s;
  c.font = `600 ${fs}px ui-monospace, Menlo, Consolas, monospace`;
  c.textAlign = 'center'; c.textBaseline = 'middle';
  const lines = wrapText(c, card.text, w - 24 * card.s);
  const lh = fs * 1.25;
  lines.forEach((ln, i) => c.fillText(ln, 0, (i - (lines.length - 1) / 2) * lh));
  c.restore();
}
function cardHit(card, p, pad = 24) {
  const dx = p.x - card.x, dy = p.y - card.y;
  const cs = Math.cos(-card.r), sn = Math.sin(-card.r);
  const lx = dx * cs - dy * sn, ly = dx * sn + dy * cs;
  return Math.abs(lx) <= (CARD_W * card.s) / 2 + pad && Math.abs(ly) <= (CARD_H * card.s) / 2 + pad;
}
function topCardAt(p, pad) {
  for (let i = S.cards.length - 1; i >= 0; i--) if (cardHit(S.cards[i], p, pad)) return S.cards[i];
  return null;
}
function addCard(x, y, text, color) {
  const card = {
    id: nextId++, x: clamp(x, 100, W - 100), y: clamp(y, 100, H - 120), s: 1, r: 0,
    text, color: color || curColor(), holders: {},
  };
  S.cards.push(card);
  pushUndo(() => {
    S.cards = S.cards.filter((c) => c.id !== card.id);
    S.links = S.links.filter((l) => l[0] !== card.id && l[1] !== card.id);
  });
  save();
  return card;
}
function paintLinks(c, t) {
  c.save();
  c.lineWidth = 2;
  c.setLineDash([10, 8]);
  c.lineDashOffset = -t / 40;
  for (const [a, b] of S.links) {
    const ca = S.cards.find((x) => x.id === a), cb = S.cards.find((x) => x.id === b);
    if (!ca || !cb) continue;
    const g = c.createLinearGradient(ca.x, ca.y, cb.x, cb.y);
    g.addColorStop(0, ca.color); g.addColorStop(1, cb.color);
    c.strokeStyle = g;
    c.beginPath(); c.moveTo(ca.x, ca.y); c.lineTo(cb.x, cb.y); c.stroke();
  }
  c.restore();
}

/* the same scene is used for the live view and for PNG export */
function paintScene(c, t, forExport) {
  c.drawImage(ink, 0, 0, W, H);
  paintLinks(c, t);
  for (const card of S.cards) paintCard(c, card, t);
  if (!forExport) {
    for (const s of writeBuf) paintStroke(c, s, false);
    for (const h of hands.values()) if (h.stroke) paintStroke(c, h.stroke, false);
  }
}

/* ---------- history-aware mutations ---------- */
function commitStroke(h) {
  const s = h.stroke;
  h.stroke = null;
  if (!s || s.pts.length < 2 || pathLength(s.pts) < 14) return;
  if (s.write) { writeBuf.push(s); lastWriteT = performance.now(); return; }
  if (S.snap) {
    const r = snapShape(s.pts);
    if (r) { s.pts = r.pts; flashMsg = { t: performance.now(), text: 'SNAP ' + r.kind.toUpperCase(), x: r.pts[0].x, y: r.pts[0].y }; }
  }
  S.strokes.push(s);
  paintStroke(ictx, s);
  pushUndo(() => { S.strokes = S.strokes.filter((x) => x !== s); });
  save();
}
function eraseAt(p, r) {
  const keep = [], gone = [];
  for (const s of S.strokes) (s.pts.some((q) => dist(q, p) < r) ? gone : keep).push(s);
  if (gone.length) {
    S.strokes = keep;
    pushUndo(() => { S.strokes = S.strokes.concat(gone); });
    redrawInk();
    save();
  }
  writeBuf = writeBuf.filter((s) => !s.pts.some((q) => dist(q, p) < r));
}
function deleteCard(card) {
  const links = S.links.filter((l) => l[0] === card.id || l[1] === card.id);
  S.cards = S.cards.filter((c) => c !== card);
  S.links = S.links.filter((l) => !links.includes(l));
  pushUndo(() => { S.cards.push(card); S.links.push(...links); });
  save();
  toast('CARD DELETED');
}
function relink(card) {
  const thr = CARD_W * 1.7;
  S.links = S.links.filter((l) => {
    if (l[0] !== card.id && l[1] !== card.id) return true;
    const o = S.cards.find((c) => c.id === (l[0] === card.id ? l[1] : l[0]));
    return o && dist(o, card) < thr * 1.4;
  });
  let best = null, bd = thr;
  for (const o of S.cards) {
    if (o === card) continue;
    const d = dist(o, card);
    if (d < bd) { bd = d; best = o; }
  }
  if (best && !S.links.some((l) => (l[0] === card.id && l[1] === best.id) || (l[1] === card.id && l[0] === best.id))) {
    S.links.push([card.id, best.id]);
    toast('LINKED');
  }
  save();
}

/* ---------- menu ---------- */
function runMenu(i) {
  const name = MENU[i];
  if (name === 'DRAW') setMode('draw');
  else if (name === 'PLAN') setMode('plan');
  else if (name === 'WRITE') setMode('write');
  else if (name === 'COLOR') nextColor();
  else if (name === 'UNDO') undo();
  else if (name === 'CLEAR') clearAll();
  else if (name === 'SAVE') savePng();
  else if (name === 'FLIP') flipCamera();
}
function paintMenu(c, t) {
  const m = menu;
  const R0 = 46, R1 = 128;
  c.save();
  c.translate(m.cx, m.cy);
  const grow = clamp((t - m.t0) / 180, 0, 1);
  c.scale(0.6 + 0.4 * grow, 0.6 + 0.4 * grow);
  c.globalAlpha = grow;
  for (let i = 0; i < MENU.length; i++) {
    const a0 = -Math.PI / 2 + (i - 0.5) * (Math.PI * 2 / MENU.length) + 0.03;
    const a1 = a0 + Math.PI * 2 / MENU.length - 0.06;
    const sel = i === m.sel;
    c.beginPath(); c.arc(0, 0, R1, a0, a1); c.arc(0, 0, R0, a1, a0, true); c.closePath();
    c.fillStyle = sel ? 'rgba(0,240,255,0.35)' : 'rgba(4,16,28,0.72)';
    c.strokeStyle = sel ? '#00f0ff' : 'rgba(0,240,255,0.4)';
    
    c.lineWidth = sel ? 2.5 : 1;
    c.fill(); c.stroke();
    const am = (a0 + a1) / 2, rm = (R0 + R1) / 2;
    c.fillStyle = sel ? '#fff' : '#9fdcec';
    c.font = '700 11px ui-monospace, Menlo, monospace';
    c.textAlign = 'center'; c.textBaseline = 'middle';
    c.fillText(MENU[i], Math.cos(am) * rm, Math.sin(am) * rm);
  }
  c.beginPath(); c.arc(0, 0, 8, 0, 7); c.fillStyle = '#00f0ff'; c.fill();
  c.restore();
}

/* ---------- hands ---------- */
function newHand(key, virtual) {
  return {
    key, virtual, g: 'none', cand: 'none', candN: 0, pinching: false, lastSeen: 0,
    tip: { x: 0, y: 0 }, pinch: { x: 0, y: 0 }, palm: { x: 0, y: 0 }, size: 120, lm: null,
    fTip: new OneEuro2(1.4, 0.03), fPinch: new OneEuro2(1.4, 0.03), fPalm: new OneEuro2(1.0, 0.01),
    stroke: null, pinchStart: null, grabbed: null, dwell: null, lastG: 'none',
  };
}
function updateHand(key, d, t, virtual = false) {
  let h = hands.get(key);
  if (!h) { h = newHand(key, virtual); hands.set(key, h); }
  h.lastSeen = t;
  h.lm = d.lm;
  h.size = d.size;
  h.pinching = d.pinching;
  if (d.g === h.cand) h.candN++; else { h.cand = d.g; h.candN = 1; }
  if (h.candN >= (virtual ? 1 : 2) || h.g === 'none') h.g = h.cand;
  h.tip = h.fTip.f(d.tip, t);
  h.pinch = h.fPinch.f(d.pinch, t);
  h.palm = h.fPalm.f(d.palm, t);
  return h;
}
function dropHand(key) {
  const h = hands.get(key);
  if (!h) return;
  endPinch(h);
  if (h.stroke) commitStroke(h);
  if (menu && menu.key === key) menu = null;
  hands.delete(key);
}
function toScreen(l) {
  let x = l.x * V.vw * V.s + V.dx;
  const y = l.y * V.vh * V.s + V.dy;
  if (S.mirror) x = W - x;
  return { x, y };
}
function handFromLandmarks(lm, prev) {
  const px = lm.map((p) => ({ x: p.x * V.vw, y: p.y * V.vh }));
  const c = classify(px, prev ? prev.pinching : false);
  const sc = lm.map(toScreen);
  const avg = [0, 5, 9, 13, 17].map((i) => sc[i]);
  return {
    g: c.g, pinching: c.pinching, lm: sc, size: dist(sc[0], sc[9]),
    tip: sc[8], pinch: mid(sc[4], sc[8]),
    palm: { x: avg.reduce((a, p) => a + p.x, 0) / 5, y: avg.reduce((a, p) => a + p.y, 0) / 5 },
  };
}

/* pinch lifecycle: grab a card, or hold still to open the radial menu */
function startPinch(h, t) {
  h.pinchStart = { x: h.pinch.x, y: h.pinch.y, t };
  if (S.mode === 'plan' || S.cards.length) {
    const card = topCardAt(h.pinch, 28);
    if (card) {
      S.cards.splice(S.cards.indexOf(card), 1);
      S.cards.push(card);
      card.holders[h.key] = { ox: h.pinch.x - card.x, oy: h.pinch.y - card.y };
      card.tw = null;
      h.grabbed = card;
    }
  }
}
function endPinch(h) {
  if (h.grabbed) {
    const c = h.grabbed;
    delete c.holders[h.key];
    c.tw = null;
    h.grabbed = null;
    const rest = Object.keys(c.holders);
    if (!rest.length) relink(c);
    else { const o = hands.get(rest[0]); if (o) c.holders[rest[0]] = { ox: o.pinch.x - c.x, oy: o.pinch.y - c.y }; }
  }
  if (menu && menu.key === h.key) {
    if (menu.sel >= 0) runMenu(menu.sel);
    menu = null;
  }
  h.pinchStart = null;
}
function tickPinch(h, t) {
  if (h.g === 'pinch') {
    if (!h.lastPinch) startPinch(h, t);
    h.lastPinch = true;
    if (menu && menu.key === h.key) {
      const dx = h.pinch.x - menu.cx, dy = h.pinch.y - menu.cy;
      menu.sel = Math.hypot(dx, dy) > 40 ? wedgeIndex(dx, dy, MENU.length) : -1;
    } else if (!h.grabbed && h.pinchStart) {
      if (dist(h.pinch, h.pinchStart) > 30) h.pinchStart = { x: h.pinch.x, y: h.pinch.y, t };
      else if (t - h.pinchStart.t > 600 && !menu) {
        menu = { key: h.key, cx: clamp(h.pinchStart.x, 135, W - 135), cy: clamp(h.pinchStart.y, 135, H - 200), sel: -1, t0: t };
      }
    }
  } else if (h.lastPinch) {
    h.lastPinch = false;
    endPinch(h);
  }
}
function updateCardHolds() {
  for (const card of S.cards) {
    const keys = Object.keys(card.holders);
    if (!keys.length) continue;
    const hs = keys.map((k) => hands.get(k)).filter(Boolean);
    if (hs.length === 1) {
      const o = card.holders[hs[0].key];
      card.x = hs[0].pinch.x - o.ox;
      card.y = hs[0].pinch.y - o.oy;
    } else if (hs.length >= 2) {
      const a = hs[0].pinch, b = hs[1].pinch;
      const d = Math.max(dist(a, b), 30), ang = Math.atan2(b.y - a.y, b.x - a.x);
      if (!card.tw) card.tw = { d0: d, a0: ang, s0: card.s, r0: card.r };
      card.s = clamp(card.tw.s0 * d / card.tw.d0, 0.6, 1.8);
      card.r = card.tw.r0 + (ang - card.tw.a0);
      const m = mid(a, b);
      card.x = m.x; card.y = m.y;
    }
  }
}

/* per-hand interaction in each mode */
function tickHand(h, t) {
  tickPinch(h, t);
  if (h.g !== h.lastG) {
    if (h.lastG === 'peace' || h.lastG === 'fist') h.dwell = null;
    h.lastG = h.g;
  }
  const pointing = h.g === 'point' && !menu;
  if (pointing) { if (!h.pointSince) h.pointSince = t; h.lastPoint = t; } else h.pointSince = 0;
  const inkAllowed = S.mode !== 'plan';
  const writing = S.mode === 'write';
  if (inkAllowed && pointing && (h.stroke || t - h.pointSince > 110)) {
    if (!h.stroke) {
      h.stroke = { color: writing ? '#9fffe8' : curColor(), w: writing ? 9 : S.brush, pts: [], write: writing };
    }
    const last = h.stroke.pts[h.stroke.pts.length - 1];
    if (!last || dist(last, h.tip) > 2.5) h.stroke.pts.push({ x: h.tip.x, y: h.tip.y });
    if (writing) lastWriteT = t;
    spawnParticles(h.tip, h.stroke.color, 1);
  } else if (h.stroke) {
    // brief tracking flicker (point -> other) should not cut the stroke; open palm, fist or pinch ends it
    const flicker = inkAllowed && !menu && h.g !== 'fist' && h.g !== 'pinch' && h.g !== 'open' && t - (h.lastPoint || 0) < 180;
    if (flicker) { if (writing) lastWriteT = t; } else commitStroke(h);
  }

  if (h.g === 'fist' && !menu) {
    const r = Math.max(46, h.size * 0.8);
    if (S.mode === 'plan') {
      const card = topCardAt(h.palm, 0);
      if (card) {
        if (!h.dwell || h.dwell.card !== card) h.dwell = { kind: 'del', card, t0: t };
        if (t - h.dwell.t0 > 700) { deleteCard(card); h.dwell = null; }
      } else h.dwell = null;
    } else eraseAt(h.palm, r);
  }

  if (h.g === 'peace' && S.mode === 'plan' && !menu) {
    if (!h.dwell || h.dwell.kind !== 'new' || dist(h.dwell.p, h.tip) > 36) h.dwell = { kind: 'new', p: { x: h.tip.x, y: h.tip.y }, t0: t };
    if (t - h.dwell.t0 > 650 && t > (tickHand.cool || 0)) {
      const c = addCard(h.dwell.p.x, h.dwell.p.y, 'NEW IDEA');
      c.fresh = true;
      tickHand.cool = t + 1500;
      h.dwell = null;
      toast(mic ? 'CARD CREATED. SPEAK NOW' : 'CARD CREATED. DOUBLE TAP TO EDIT');
    }
  }
  if (S.mode !== 'plan' && h.dwell) h.dwell = null;
}

/* ---------- particles ---------- */
function spawnParticles(p, color, n) {
  if (calm.matches) return;
  for (let i = 0; i < n; i++) {
    if (particles.length > 260) particles.shift();
    particles.push({ x: p.x, y: p.y, vx: (Math.random() - 0.5) * 90, vy: (Math.random() - 0.5) * 90 - 20, life: 1, color });
  }
}
function paintParticles(c, dt) {
  c.save();
  c.globalCompositeOperation = 'lighter';
  particles = particles.filter((p) => (p.life -= dt * 1.6) > 0);
  for (const p of particles) {
    p.x += p.vx * dt; p.y += p.vy * dt;
    c.globalAlpha = p.life * 0.8;
    c.fillStyle = p.color;
    c.fillRect(p.x - 1.5, p.y - 1.5, 3, 3);
  }
  c.restore();
}

/* ---------- hand + cursor rendering ---------- */
const GCOL = { point: '#00f0ff', pinch: '#ff2bd6', peace: '#ffb300', fist: '#ff3b5c', open: '#7dff6b', other: '#6f8aa0', none: '#6f8aa0' };
function paintHand(c, h, t) {
  const col = GCOL[h.g] || '#6f8aa0';
  if (h.lm && !h.virtual) {
    c.save();
    c.strokeStyle = 'rgba(0,240,255,0.5)'; c.lineWidth = 1.5;
    c.beginPath();
    for (const [a, b] of BONES) { c.moveTo(h.lm[a].x, h.lm[a].y); c.lineTo(h.lm[b].x, h.lm[b].y); }
    c.stroke();
    c.fillStyle = '#e8fbff';
    for (const p of h.lm) { c.beginPath(); c.arc(p.x, p.y, 2.2, 0, 7); c.fill(); }
    c.restore();
  }
  c.save();
  c.strokeStyle = col; c.fillStyle = col; c.lineWidth = 2;
  if (h.g === 'pinch') {
    const r = 12 + 5 * Math.sin(t / 120);
    c.beginPath(); c.arc(h.pinch.x, h.pinch.y, r, 0, 7); c.stroke();
    if (h.pinchStart && !h.grabbed && !menu) {
      const k = clamp((t - h.pinchStart.t) / 600, 0, 1);
      c.beginPath(); c.arc(h.pinch.x, h.pinch.y, 24, -Math.PI / 2, -Math.PI / 2 + k * Math.PI * 2); c.stroke();
    }
  } else if (h.g === 'fist') {
    const r = Math.max(46, h.size * 0.8);
    c.setLineDash([6, 6]); c.lineDashOffset = -t / 30;
    c.beginPath(); c.arc(h.palm.x, h.palm.y, S.mode === 'plan' ? 30 : r, 0, 7); c.stroke();
    if (h.dwell && h.dwell.kind === 'del') {
      const k = clamp((t - h.dwell.t0) / 700, 0, 1);
      c.setLineDash([]); c.lineWidth = 4;
      c.beginPath(); c.arc(h.palm.x, h.palm.y, 38, -Math.PI / 2, -Math.PI / 2 + k * Math.PI * 2); c.stroke();
    }
  } else {
    c.beginPath(); c.arc(h.tip.x, h.tip.y, 9, 0, 7); c.stroke();
    c.beginPath(); c.arc(h.tip.x, h.tip.y, 2.5, 0, 7); c.fill();
    c.beginPath();
    c.moveTo(h.tip.x - 16, h.tip.y); c.lineTo(h.tip.x - 11, h.tip.y);
    c.moveTo(h.tip.x + 11, h.tip.y); c.lineTo(h.tip.x + 16, h.tip.y);
    c.moveTo(h.tip.x, h.tip.y - 16); c.lineTo(h.tip.x, h.tip.y - 11);
    c.moveTo(h.tip.x, h.tip.y + 11); c.lineTo(h.tip.x, h.tip.y + 16);
    c.stroke();
    if (h.dwell && h.dwell.kind === 'new') {
      const k = clamp((t - h.dwell.t0) / 650, 0, 1);
      c.lineWidth = 4;
      c.beginPath(); c.arc(h.tip.x, h.tip.y, 24, -Math.PI / 2, -Math.PI / 2 + k * Math.PI * 2); c.stroke();
    }
  }
  c.restore();
}

/* ---------- camera + detection ---------- */
async function startCamera() {
  stream = await navigator.mediaDevices.getUserMedia({
    video: { facingMode: S.facing, width: { ideal: 640 }, height: { ideal: 480 } }, audio: false,
  });
  video.srcObject = stream;
  await video.play();
  S.cameraOn = true;
  S.mirror = S.facing === 'user';
  document.body.classList.add('cam');
  document.body.classList.toggle('mirror', S.mirror);
}
async function loadLandmarker() {
  const mp = await import(MP_URL);
  const fs = await mp.FilesetResolver.forVisionTasks(MP_WASM);
  const opts = (delegate) => ({
    baseOptions: { modelAssetPath: MP_MODEL, delegate },
    runningMode: 'VIDEO', numHands: 2,
    minHandDetectionConfidence: 0.5, minHandPresenceConfidence: 0.5, minTrackingConfidence: 0.5,
  });
  try { landmarker = await mp.HandLandmarker.createFromOptions(fs, opts('GPU')); }
  catch (e) { landmarker = await mp.HandLandmarker.createFromOptions(fs, opts('CPU')); }
}
async function flipCamera() {
  if (!S.cameraOn) return toast('NO CAMERA ACTIVE');
  S.facing = S.facing === 'user' ? 'environment' : 'user';
  stream.getTracks().forEach((t) => t.stop());
  try { await startCamera(); toast(S.facing === 'user' ? 'FRONT CAMERA' : 'BACK CAMERA'); }
  catch (e) { S.facing = S.facing === 'user' ? 'environment' : 'user'; await startCamera().catch(() => {}); toast('CANNOT SWITCH CAMERA'); }
}
let lastVT = -1, detectCost = 0, nextDetect = 0, handSeen = 0;
function detect(t) {
  if (!landmarker || video.readyState < 2 || video.currentTime === lastVT || t < nextDetect) return;
  lastVT = video.currentTime;
  let r;
  const t0 = performance.now();
  try { r = landmarker.detectForVideo(video, t); } catch (e) { return; }
  // tracking may use about half of the time at most, so drawing stays smooth on slow phones
  detectCost += (performance.now() - t0 - detectCost) * 0.2;
  if (r.landmarks?.length) handSeen = t;
  nextDetect = t + Math.max(Math.min(detectCost * 1.8, detectCost + 60), S.mode === 'workshop' ? 40 : 0, t - handSeen > 2000 ? 100 : 0) - 4;
  const seen = new Set();
  (r.landmarks || []).forEach((lm, i) => {
    const label = (r.handedness?.[i]?.[0]?.categoryName) || 'H' + i;
    let key = label;
    if (seen.has(key)) key = label + i;
    seen.add(key);
    updateHand(key, handFromLandmarks(lm, hands.get(key)), t);
  });
}

/* ---------- touch / mouse fallback (also a virtual hand for testing) ---------- */
let lastTap = { t: 0, x: 0, y: 0 };
cv.addEventListener('pointerdown', (e) => {
  if (!S.started) return;
  cv.setPointerCapture(e.pointerId);
  const p = { x: e.clientX, y: e.clientY };
  const now = performance.now();
  const card = topCardAt(p, 6);
  if (card && now - lastTap.t < 380 && dist(lastTap, p) < 30) editCard(card);
  lastTap = { t: now, x: p.x, y: p.y };
  virtualHand(e.pointerId, p, now);
});
cv.addEventListener('pointermove', (e) => {
  const key = 'ptr' + e.pointerId;
  if (hands.has(key)) virtualHand(e.pointerId, { x: e.clientX, y: e.clientY }, performance.now());
});
const endPtr = (e) => dropHand('ptr' + e.pointerId);
cv.addEventListener('pointerup', endPtr);
cv.addEventListener('pointercancel', endPtr);
function virtualHand(id, p, t) {
  const g = S.mode === 'plan' ? 'pinch' : 'point';
  updateHand('ptr' + id, { g, pinching: g === 'pinch', lm: null, size: 120, tip: p, pinch: p, palm: p }, t, true);
}
function editCard(card) {
  const v = prompt('Type text for this card', card.text);
  if (v !== null && v.trim()) { card.text = v.trim().slice(0, 80); card.fresh = false; delete card.ink; save(); }
}

/* ---------- voice ---------- */
const SR = window.SpeechRecognition || window.webkitSpeechRecognition;
let rec = null, mic = false;
function toggleMic() {
  if (!SR) return toast('VOICE NOT SUPPORTED HERE');
  mic = !mic;
  $('#b-mic').classList.toggle('on', mic);
  if (!mic) { rec && rec.stop(); return toast('MIC OFF'); }
  rec = new SR();
  rec.continuous = true; rec.interimResults = false; rec.lang = 'en-US';
  rec.onresult = (e) => {
    for (let i = e.resultIndex; i < e.results.length; i++) if (e.results[i].isFinal) handleVoice(e.results[i][0].transcript);
  };
  rec.onerror = (e) => { if (e.error === 'not-allowed') { mic = false; $('#b-mic').classList.remove('on'); toast('MIC BLOCKED'); } };
  rec.onend = () => { if (mic) setTimeout(() => { try { rec.start(); } catch (e) { /* already started */ } }, 300); };
  try { rec.start(); toast('LISTENING'); } catch (e) { toast('MIC ERROR'); }
}
function handleVoice(raw) {
  const text = raw.trim();
  const low = text.toLowerCase();
  if (S.mode === 'workshop' && shop.voice(low)) return;
  const word = (w) => new RegExp('\\b' + w + '\\b').test(low);
  if (low.split(/\s+/).length <= 4) {
    if (word('workshop')) return setMode('workshop');
    if (S.mode === 'workshop' && !word('draw') && !word('plan') && !word('write')) return;
    if (word('undo')) return undo();
    if (word('clear') || word('clean')) return clearAll();
    if (word('save') || word('export')) return savePng();
    if (word('draw')) return setMode('draw');
    if (word('plan')) return setMode('plan');
    if (word('write')) return setMode('write');
    if (word('thicker') || word('bigger')) { S.brush = Math.min(24, S.brush + 3); return toast('BRUSH ' + S.brush); }
    if (word('thinner') || word('smaller')) { S.brush = Math.max(2, S.brush - 2); return toast('BRUSH ' + S.brush); }
    for (const k of Object.keys(VOICE_COLORS)) if (word(k)) { S.color = VOICE_COLORS[k]; syncSwatch(); save(); return toast(PALETTE[S.color][0]); }
  }
  if (S.mode === 'plan' || S.mode === 'write') {
    const fresh = [...S.cards].reverse().find((c) => c.fresh);
    const label = text.charAt(0).toUpperCase() + text.slice(1, 80);
    if (fresh) { fresh.text = label; fresh.fresh = false; save(); toast('CARD UPDATED'); }
    else { addCard(W / 2 + (Math.random() - 0.5) * 180, H / 2 + (Math.random() - 0.5) * 160, label); toast('CARD ADDED'); }
  } else toast('HEARD: ' + text.slice(0, 28).toUpperCase());
}

/* ---------- write mode OCR ---------- */
let tessWorker = null, tessLoading = null;
function loadOcr() {
  if (tessLoading) return tessLoading;
  tessLoading = new Promise((resolve) => {
    const s = document.createElement('script');
    s.src = TESS_URL;
    s.onload = async () => {
      try { tessWorker = await window.Tesseract.createWorker('eng'); await tessWorker.setParameters({ tessedit_pageseg_mode: '7' }); }
      catch (e) { tessWorker = null; }
      resolve(tessWorker);
    };
    s.onerror = () => resolve(null);
    document.head.appendChild(s);
  });
  return tessLoading;
}
async function convertWriting() {
  if (ocrBusy || !writeBuf.length) return;
  ocrBusy = true;
  const strokes = writeBuf;
  writeBuf = [];
  const all = strokes.flatMap((s) => s.pts);
  const bb = bbox(all);
  if (Math.max(bb.w, bb.h) < 60) { ocrBusy = false; return toast('TOO SMALL, WRITE BIGGER'); }
  const inkCard = () => {
    const card = addCard(bb.cx, bb.cy, '');
    card.ink = { w: Math.max(bb.w, 1), h: Math.max(bb.h, 1), strokes: strokes.map((st) => st.pts.map((p) => [p.x - bb.x0, p.y - bb.y0])) };
    save();
    return card;
  };
  const w = tessWorker || (await loadOcr());
  let text = '', conf = 0;
  if (w) {
    toast('READING...');
    const pad = 40;
    const sc = clamp(150 / Math.max(bb.h, 40), 0.6, 3);
    const c = document.createElement('canvas');
    c.width = Math.round((bb.w + pad * 2) * sc);
    c.height = Math.round((bb.h + pad * 2) * sc);
    const x = c.getContext('2d');
    x.fillStyle = '#fff'; x.fillRect(0, 0, c.width, c.height);
    x.strokeStyle = '#000'; x.lineCap = 'round'; x.lineJoin = 'round';
    x.lineWidth = Math.max(6, 0.07 * Math.max(bb.h * sc, 60));
    for (const s of strokes) {
      x.beginPath();
      s.pts.forEach((p, i) => { const px = (p.x - bb.x0 + pad) * sc, py = (p.y - bb.y0 + pad) * sc; i ? x.lineTo(px, py) : x.moveTo(px, py); });
      x.stroke();
    }
    try {
      const { data } = await w.recognize(c);
      text = (data.text || '').replace(/[^\w\s.,!?'&+\-:/@#%]/g, '').replace(/\s+/g, ' ').trim();
      conf = data.confidence || 0;
    } catch (e) { text = ''; }
  }
  const alnum = (text.match(/[A-Za-z0-9]/g) || []).length;
  if (text && conf >= 60 && alnum >= Math.max(1, text.length * 0.7)) {
    addCard(bb.cx, bb.cy, text.slice(0, 80));
    toast('READ: ' + text.slice(0, 20).toUpperCase());
  } else {
    inkCard();
    toast('SAVED AS HANDWRITTEN NOTE');
  }
  ocrBusy = false;
}

/* ---------- export ---------- */
async function savePng() {
  const c = document.createElement('canvas');
  c.width = Math.round(W * dpr); c.height = Math.round(H * dpr);
  const x = c.getContext('2d');
  x.setTransform(dpr, 0, 0, dpr, 0, 0);
  x.fillStyle = '#05070d'; x.fillRect(0, 0, W, H);
  paintScene(x, performance.now(), true);
  const blob = await new Promise((r) => c.toBlob(r, 'image/png'));
  if (!blob) return toast('EXPORT FAILED');
  const file = new File([blob], 'gesture-lab.png', { type: 'image/png' });
  if (navigator.canShare && navigator.canShare({ files: [file] })) {
    try { await navigator.share({ files: [file], title: 'Gesture Lab' }); return; } catch (e) { /* cancelled: fall through to download */ }
  }
  const a = document.createElement('a');
  a.href = URL.createObjectURL(blob); a.download = 'gesture-lab.png'; a.click();
  setTimeout(() => URL.revokeObjectURL(a.href), 4000);
  toast('PNG SAVED');
}
async function copyPlan() {
  if (!S.cards.length) return toast('NO CARDS YET');
  const name = (id) => S.cards.find((c) => c.id === id)?.text || '(handwritten note)';
  const md = ['# Plan', '', ...S.cards.map((c) => '- ' + (c.text || '(handwritten note)')), '', '## Links', ...(S.links.length ? S.links.map(([a, b]) => `- ${name(a)} <-> ${name(b)}`) : ['- none'])].join('\n');
  try { await navigator.clipboard.writeText(md); toast('PLAN COPIED'); } catch (e) { prompt('Copy your plan', md); }
}

/* ---------- main loop ---------- */
function fitVideo() {
  V.vw = video.videoWidth; V.vh = video.videoHeight;
  V.s = Math.max(W / V.vw, H / V.vh);
  V.dx = (W - V.vw * V.s) / 2; V.dy = (H - V.vh * V.s) / 2;
}
let lastT = 0, fpsN = 0, fpsT = 0, roT = 0, raf = 0;
function frame(t) {
  raf = requestAnimationFrame(frame);
  const dt = Math.min((t - lastT) / 1000, 0.1);
  lastT = t;
  fpsN++;
  if (t - fpsT > 800) { $('#fps').textContent = Math.round((fpsN * 1000) / (t - fpsT)) + ' FPS'; fpsN = 0; fpsT = t; }

  if (S.started) detect(t);
  for (const [k, h] of [...hands]) if (!h.virtual && t - h.lastSeen > Math.max(220, detectCost * 4)) dropHand(k); // slow phones get longer between looks
  if (S.cameraOn && video.readyState >= 2) fitVideo();
  if (S.mode === 'workshop') { shop.update(hands, t, S.cameraOn && !!landmarker); return; }
  for (const h of hands.values()) tickHand(h, t);
  updateCardHolds();
  if (S.mode === 'write' && writeBuf.length && t - lastWriteT > 1400 && ![...hands.values()].some((h) => h.stroke)) convertWriting();

  ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
  ctx.clearRect(0, 0, W, H);
  if (S.cameraOn && video.readyState >= 2) {
    // the video element itself is the backdrop (see style.css), the canvas only dims it
    ctx.fillStyle = 'rgba(2,6,14,0.5)';
    ctx.fillRect(0, 0, W, H);
  } else {
    ctx.fillStyle = '#05070d'; ctx.fillRect(0, 0, W, H);
    ctx.strokeStyle = 'rgba(0,240,255,0.07)'; ctx.lineWidth = 1;
    const gs = 44, off = calm.matches ? 0 : (t / 60) % gs;
    ctx.beginPath();
    for (let x = -gs + off; x < W; x += gs) { ctx.moveTo(x, 0); ctx.lineTo(x, H); }
    for (let y = -gs + off; y < H; y += gs) { ctx.moveTo(0, y); ctx.lineTo(W, y); }
    ctx.stroke();
  }
  paintScene(ctx, t, false);
  paintParticles(ctx, dt);
  for (const h of hands.values()) paintHand(ctx, h, t);
  if (menu) { menu.sel = menu.sel ?? -1; paintMenu(ctx, t); }
  if (flashMsg) {
    const a = 1 - (t - flashMsg.t) / 900;
    if (a <= 0) flashMsg = null;
    else { ctx.save(); ctx.globalAlpha = a; ctx.fillStyle = '#00f0ff'; ctx.font = '700 12px ui-monospace, monospace'; ctx.fillText(flashMsg.text, flashMsg.x, flashMsg.y - 14 - (1 - a) * 20); ctx.restore(); }
  }
  if (S.mode === 'write' && !writeBuf.length) {
    ctx.save(); ctx.globalAlpha = 0.22; ctx.strokeStyle = '#9fffe8'; ctx.setLineDash([8, 10]);
    ctx.beginPath(); ctx.moveTo(40, H * 0.5); ctx.lineTo(W - 40, H * 0.5); ctx.stroke(); ctx.restore();
  }

  if (t - roT > 120) {
    roT = t;
    const lines = [...hands.values()].filter((h) => !h.virtual).map((h) => `${h.key.slice(0, 1)}: ${h.g.toUpperCase()}`);
    $('#readout').textContent = (S.cameraOn ? lines.join('   ') || 'SHOW YOUR HAND' : 'TOUCH MODE') + (menu ? '   [MENU]' : '');
  }
}

/* ---------- boot ---------- */
async function enter(withCamera, mode = 'draw') {
  const msg = $('#start-msg');
  msg.textContent = '';
  load();
  if (withCamera) {
    try {
      if (!navigator.mediaDevices?.getUserMedia) throw new Error('Camera needs HTTPS or localhost.');
      msg.textContent = 'Starting camera...';
      await startCamera();
      msg.textContent = 'Loading hand tracking model (first run is about 8 MB)...';
      await loadLandmarker();
    } catch (e) {
      msg.textContent = 'Camera or model failed: ' + (e.message || e) + ' Starting touch mode instead.';
      S.cameraOn = !!stream && video.readyState >= 2;
      await new Promise((r) => setTimeout(r, 1500));
    }
  }
  $('#start').hidden = true;
  $('#hud').hidden = false;
  S.started = true;
  syncSwatch();
  setMode(mode);
  redrawInk();
  try { await navigator.wakeLock?.request('screen'); } catch (e) { /* not supported */ }
  if (!landmarker && mode !== 'workshop') toast(S.cameraOn ? 'TRACKER NOT LOADED, TOUCH WORKS' : 'TOUCH MODE');
}

document.querySelectorAll('.tab').forEach((b) => b.addEventListener('click', () => setMode(b.dataset.mode)));
$('#b-color').onclick = nextColor;
$('#b-undo').onclick = undo;
$('#b-clear').onclick = clearAll;
$('#b-snap').onclick = () => { S.snap = !S.snap; syncSwatch(); save(); toast('SHAPE SNAP ' + (S.snap ? 'ON' : 'OFF')); };
$('#b-mic').onclick = toggleMic;
$('#b-flip').onclick = flipCamera;
$('#b-png').onclick = savePng;
$('#b-txt').onclick = copyPlan;
$('#b-help').onclick = () => { $('#help').hidden = false; };
$('#help-close').onclick = () => { $('#help').hidden = true; };
$('#go-cam').onclick = () => enter(true);
$('#go-touch').onclick = () => enter(false);
$('#go-shop').onclick = () => enter(true, 'workshop');
$('#go-shop-touch').onclick = () => enter(false, 'workshop');
$('#ws-back').onclick = () => setMode('draw');
addEventListener('resize', resize);
addEventListener('orientationchange', () => setTimeout(resize, 250));
overlay.id = 'veil';
cv.after(overlay);
resize();
raf = requestAnimationFrame(frame);
// no camera tracking and no drawing while the tab is hidden
document.addEventListener('visibilitychange', () => {
  cancelAnimationFrame(raf);
  if (!document.hidden) raf = requestAnimationFrame((t) => { lastT = t; frame(t); });
});

if ('serviceWorker' in navigator && (location.protocol === 'https:' || location.hostname === 'localhost')) {
  navigator.serviceWorker.register('./sw.js').catch(() => {});
}

// test hook: lets automated tests feed synthetic hands through the real pipeline
window.__gl = { S, V, hands, updateHand, handFromLandmarks, setMode, enter, shop, handleVoice, get menu() { return menu; }, get writeBuf() { return writeBuf; } };
