// Plays The Workshop (workshop/index.html) with hands instead of taps.
// The page runs in a same origin frame and is not changed. This file reads which step it is on,
// turns gestures into the same clicks, drags and slider moves a finger would make,
// and draws the hand on a clear canvas above it.

const HINTS = {
  scan: 'Swipe an open hand to scan.',
  go: 'Pinch and move to turn it. Swipe to continue.',
  layers: 'Swipe an open hand to clear each layer.',
  parts: 'Pinch a part, lift it, let go.',
  level: 'Open your hand and tilt it until the coil is level.',
  ignite: 'Make a fist and hold. Then open your hand.',
  folio: 'Point at a project and hold.',
  card: 'Swipe to close.',
  watch: 'Pinch and move to turn it.',
};
const DWELL = 750, DWELL_TOP = 1300; // ms to press by pointing, longer for the top buttons
const CHARGE = 650;
const POINTER = 7701;

export class WorkshopHands {
  constructor({ frame, canvas, hint, bones }) {
    this.frame = frame;
    this.cv = canvas;
    this.c = canvas.getContext('2d');
    this.hint = hint;
    this.bones = bones;
    this.reset();
  }

  reset() {
    this.endTurn();
    this.key = null; this.show = null; this.aim = null; this.held = null; this.done = null; this.spot = null;
    this.trail = []; this.cool = 0; this.wasPinch = false; this.fistAt = 0; this.charged = 0;
    this.tilt = null; this.burst = null;
  }

  open() { if (!this.frame.src) this.frame.src = 'workshop/index.html'; }
  get doc() {
    try { const d = this.frame.contentDocument; return d && d.getElementById('acts') ? d : null; } catch (e) { return null; }
  }

  step() {
    const d = this.doc;
    if (!d) return 'watch';
    if (!d.getElementById('card').hidden) return 'card';
    if (d.getElementById('tilt')) return 'level';
    if (d.querySelector('#acts.parts')) return 'parts';
    if (d.querySelector('#acts.three button:not(:disabled)')) return 'layers';
    if (d.querySelector('#nodes button')) return 'folio';
    if (!d.querySelector('#acts .main:not(:disabled)')) return 'watch';
    const act = d.getElementById('bar').getAttribute('aria-valuenow');
    if (act === '1' && d.getElementById('count').hidden) return 'scan';
    return act === '4' ? 'ignite' : 'go';
  }

  buttons() {
    const d = this.doc;
    if (!d) return [];
    const card = d.getElementById('card');
    const inside = [...(card.hidden ? d : card).querySelectorAll('button:not(:disabled)')];
    return inside.concat(...document.querySelectorAll('#ws-bar button'));
  }
  // nearest button within reach, so a shaky hand still lands
  target(p, reach) {
    let best = null, bd = reach;
    for (const b of this.buttons()) {
      const r = b.getBoundingClientRect();
      if (!r.width) continue;
      const d = Math.hypot(Math.max(r.left - p.x, 0, p.x - r.right), Math.max(r.top - p.y, 0, p.y - r.bottom));
      if (d < bd) { bd = d; best = b; }
    }
    return best;
  }
  press(b, t, p) {
    if (!b || !b.isConnected || b.disabled || t < this.cool) return false;
    this.cool = t + 550;
    this.done = b;
    if (p) this.burst = { x: p.x, y: p.y, t };
    navigator.vibrate?.(15);
    b.click();
    return true;
  }

  // one finger drag on the scene
  send(type, p) {
    const w = this.frame.contentWindow, cv = this.doc?.getElementById('stage');
    if (cv) cv.dispatchEvent(new w.PointerEvent(type, { pointerId: POINTER, clientX: p.x, clientY: p.y, bubbles: true }));
  }
  endTurn() { if (this.turning) { this.send('pointerup', this.turning); this.turning = null; } }

  update(hands, t, cameraOn) {
    const list = [...hands.values()].filter((h) => !h.virtual);
    let h = list.find((x) => x.key === this.key);
    if (!h && list.length) { h = list[0]; const s = this.show; this.reset(); this.show = s; this.key = h.key; }
    if (!h && this.key) this.reset(); // a part in a lost hand goes back to the tray
    const step = this.step();
    const text = !cameraOn ? 'Tap and drag to play.' : !h ? 'Show your hand to the camera.' : HINTS[step];
    if (this.hint.textContent !== text) this.hint.textContent = text;
    if (h) this.act(h, step, t);
    this.paint(h, step, t);
  }

  act(h, step, t) {
    const d = this.doc;
    if (!d) return;
    // pinch: press a button, carry a part, or turn the model
    const pinch = h.g === 'pinch';
    if (pinch && !this.wasPinch) {
      const b = this.target(h.pinch, 34);
      if (b && b.closest('#acts.parts')) this.held = { b, name: b.textContent, icon: b.querySelector('svg') };
      else if (b) this.press(b, t, h.pinch);
      else if (step !== 'card') { this.turning = { ...h.pinch }; this.send('pointerdown', h.pinch); }
    } else if (pinch && this.turning) {
      this.turning = { ...h.pinch }; this.send('pointermove', h.pinch);
    } else if (!pinch && this.wasPinch) {
      this.endTurn();
      if (this.held) { this.press(this.held.b, t, h.pinch); this.held = null; }
    }
    this.wasPinch = pinch;

    // point and hold: press
    if (h.g === 'point') {
      const b = this.target(h.tip, 22);
      // after a press the finger must move away first, since a new button may appear right under it
      if (this.spot && Math.hypot(h.tip.x - this.spot.x, h.tip.y - this.spot.y) > 44) this.spot = null;
      if (b !== this.done) this.done = null;
      if (!b || b === this.done || this.spot) this.aim = null;
      else {
        if (!this.aim || this.aim.b !== b) this.aim = { b, t0: t, need: b.closest('.tools, #ws-bar') ? DWELL_TOP : DWELL };
        if (t - this.aim.t0 > this.aim.need && this.press(b, t, h.tip)) { this.aim = null; this.spot = { ...h.tip }; }
      }
    } else { this.aim = null; if (h.g !== 'other') { this.done = null; this.spot = null; } }

    // swipe an open hand: go on
    if (h.g === 'open' && step !== 'level') {
      this.trail.push({ x: h.palm.x, y: h.palm.y, t });
      this.trail = this.trail.filter((q) => t - q.t < 320);
      const a = this.trail[0], dx = h.palm.x - a.x, dy = h.palm.y - a.y;
      if (Math.abs(dx) > Math.min(200, Math.max(95, innerWidth * 0.26)) && Math.abs(dx) > Math.abs(dy) * 1.7) {
        this.trail = [];
        const sel = { scan: '#acts .main', go: '#acts .main', layers: '#acts button:not(:disabled)', card: '#card-close' }[step];
        if (sel && this.press(d.querySelector(sel), t, h.palm)) this.cool = t + 900;
      }
    } else this.trail = [];

    // tilt an open hand: the coil copies it, upright is level
    if (step === 'level' && h.g === 'open' && h.lm) {
      const s = d.getElementById('tilt');
      const roll = Math.atan2(h.lm[9].x - h.lm[0].x, h.lm[0].y - h.lm[9].y) * 180 / Math.PI;
      const want = -Math.sign(roll) * Math.min(28, Math.max(0, Math.abs(roll) - 6)); // small wobble counts as upright
      const now = this.tilt ? this.tilt.v : +s.value, dt = this.tilt ? Math.min(0.1, (t - this.tilt.t) / 1000) : 0;
      const v = now + Math.max(-45 * dt, Math.min(45 * dt, want - now));
      this.tilt = { v, t };
      if (Math.round(v) !== +s.value) { s.value = Math.round(v); s.dispatchEvent(new this.frame.contentWindow.Event('input', { bubbles: true })); }
    } else this.tilt = null;

    // fist, then open: light the core
    if (step === 'ignite') {
      if (h.g === 'fist') { if (!this.fistAt) this.fistAt = t; if (t - this.fistAt > CHARGE) this.charged = t; }
      else {
        this.fistAt = 0;
        if (this.charged && h.g === 'open') { this.press(d.querySelector('#acts .main'), t, h.palm); this.charged = 0; }
        if (t - this.charged > 1200) this.charged = 0;
      }
    } else { this.fistAt = 0; this.charged = 0; }
  }

  // voice: say what a button says
  voice(low) {
    const said = ` ${low.replace(/[^a-z ]/g, ' ').replace(/\s+/g, ' ')} `;
    const names = (b) => {
      const n = b.textContent.trim().toLowerCase();
      return [n, n.replace(/^(remove|ignite the|skip to) /, ''), n.split(' ')[0]].filter((s) => s !== 'remove' && s !== 'power');
    };
    const all = this.buttons();
    for (const i of [0, 1, 2]) {
      const b = all.find((x) => names(x)[i] && said.includes(` ${names(x)[i]} `));
      if (b) return this.press(b, performance.now());
    }
    return false;
  }

  paint(h, step, t) {
    const dpr = Math.min(devicePixelRatio || 1, 1.5), W = innerWidth, H = innerHeight, c = this.c;
    if (this.cv.width !== Math.round(W * dpr) || this.cv.height !== Math.round(H * dpr)) { this.cv.width = Math.round(W * dpr); this.cv.height = Math.round(H * dpr); }
    if (!h && !this.burst) { if (this.dirty) { c.setTransform(1, 0, 0, 1, 0, 0); c.clearRect(0, 0, this.cv.width, this.cv.height); this.dirty = false; } this.show = null; return; }
    this.dirty = true;
    c.setTransform(dpr, 0, 0, dpr, 0, 0);
    c.clearRect(0, 0, W, H);
    const col = this.doc?.body.classList.contains('warm') ? '#ffb454' : '#6fd0ff';
    c.lineCap = 'round';
    if (h && h.lm) {
      // glide between camera frames so the hand looks smooth
      if (!this.show) this.show = h.lm.map((p) => ({ ...p }));
      this.show.forEach((p, i) => { p.x += (h.lm[i].x - p.x) * 0.45; p.y += (h.lm[i].y - p.y) * 0.45; });
      const s = this.show;
      c.beginPath();
      for (const [a, b] of this.bones) { c.moveTo(s[a].x, s[a].y); c.lineTo(s[b].x, s[b].y); }
      c.strokeStyle = col; c.globalAlpha = 0.18; c.lineWidth = 9; c.stroke(); c.globalAlpha = 0.85; c.lineWidth = 2; c.stroke(); c.globalAlpha = 1;
      c.fillStyle = '#fff';
      c.beginPath(); for (const p of s) { c.moveTo(p.x + 2.5, p.y); c.arc(p.x, p.y, 2.5, 0, 7); } c.fill();
      const ring = (p, r, k) => {
        c.strokeStyle = 'rgba(255,255,255,.35)'; c.lineWidth = 4; c.beginPath(); c.arc(p.x, p.y, r, 0, 7); c.stroke();
        c.strokeStyle = col; c.lineWidth = 5; c.beginPath(); c.arc(p.x, p.y, r, -Math.PI / 2, -Math.PI / 2 + Math.min(1, k) * Math.PI * 2); c.stroke();
      };
      if (this.aim) {
        const r = this.aim.b.getBoundingClientRect();
        c.strokeStyle = '#fff'; c.lineWidth = 3; c.strokeRect(r.left - 4, r.top - 4, r.width + 8, r.height + 8);
        ring(s[8], 22, (t - this.aim.t0) / this.aim.need);
      }
      if (this.fistAt) ring(h.palm, 46, (t - this.fistAt) / CHARGE);
      if (this.turning) { c.fillStyle = col; c.beginPath(); c.arc(h.pinch.x, h.pinch.y, 9, 0, 7); c.fill(); }
      if (this.held) {
        c.font = '600 18px system-ui, sans-serif'; c.textAlign = 'center'; c.textBaseline = 'middle';
        const w = c.measureText(this.held.name).width + 32, y = h.pinch.y - 44;
        c.fillStyle = '#1d150c'; c.strokeStyle = col; c.lineWidth = 2.5;
        c.fillRect(h.pinch.x - w / 2, y - 24, w, 48); c.strokeRect(h.pinch.x - w / 2, y - 24, w, 48);
        c.fillStyle = '#fff'; c.fillText(this.held.name, h.pinch.x, y);
      }
    }
    if (this.burst) {
      const k = (t - this.burst.t) / 450;
      if (k >= 1) this.burst = null;
      else { c.globalAlpha = 1 - Math.max(0, k); c.strokeStyle = col; c.lineWidth = 4; c.beginPath(); c.arc(this.burst.x, this.burst.y, 14 + Math.max(0, k) * 60, 0, 7); c.stroke(); c.globalAlpha = 1; }
    }
  }
}
