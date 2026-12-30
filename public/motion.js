// Zero-dependency 2D-3D gaming animation, particle FX & cinematic scene transition engine.
// - #fx-canvas (z-index: 0): subtle 3D-projected floating tabletop geometry behind UI.
// - #burst-canvas (z-index: 75): crisp confetti, card shards, stars & ripples above UI and transitions.
// - #scene-fx (z-index: 60): room entry transitions and in-game announcements.

const REDUCED_QUERY = window.matchMedia('(prefers-reduced-motion: reduce)');
const PALETTE = ['#c1a9ff', '#e3fa9f', '#ffaeb9', '#9aebc9', '#f8f5ff'];

let reduced = REDUCED_QUERY.matches;
REDUCED_QUERY.addEventListener?.('change', event => {
  reduced = event.matches;
  if (reduced) {
    clearCanvas(bgCanvas, bgCtx);
    clearCanvas(fxCanvas, fxCtx);
    dismissTransition();
  } else {
    startLoop();
  }
});

let bgCanvas = null;
let bgCtx = null;
let fxCanvas = null;
let fxCtx = null;
let sceneOverlay = null;
let transitionTimer = 0;
let exitTimer = 0;
let transitionCleanup = null;

let width = 0;
let height = 0;
let dpr = 1;
let rafId = 0;
let lastTime = 0;
let pointerX = 0.5;
let pointerY = 0.5;
let smoothPX = 0.5;
let smoothPY = 0.5;

const ambient = [];
const particles = [];
const ripples = [];

const esc = value => String(value ?? '').replace(/[&<>"']/g, char =>
  ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[char]);

function rand(min, max) {
  return min + Math.random() * (max - min);
}

function pick(list) {
  return list[(Math.random() * list.length) | 0];
}

function clearCanvas(c, context) {
  if (!c || !context) return;
  context.setTransform(1, 0, 0, 1, 0, 0);
  context.clearRect(0, 0, c.width, c.height);
}

function sizeCanvas(c) {
  if (!c) return;
  c.width = Math.floor(width * dpr);
  c.height = Math.floor(height * dpr);
  c.style.width = width + 'px';
  c.style.height = height + 'px';
}

function resize() {
  dpr = Math.min(window.devicePixelRatio || 1, 2);
  width = window.innerWidth;
  height = window.innerHeight;
  sizeCanvas(bgCanvas);
  sizeCanvas(fxCanvas);
}

function seedAmbient() {
  ambient.length = 0;
  const count = width < 640 ? 14 : 26;
  for (let i = 0; i < count; i++) {
    const kind = i % 5 === 0 ? 'card' : i % 3 === 0 ? 'diamond' : i % 4 === 0 ? 'ring' : 'spark';
    ambient.push({
      kind,
      x: Math.random(),
      y: Math.random(),
      z: rand(0.22, 1.0),
      size: kind === 'card' ? rand(18, 34) : kind === 'ring' ? rand(12, 26) : kind === 'diamond' ? rand(5, 11) : rand(2, 4.2),
      vx: rand(-0.008, 0.008),
      vy: rand(-0.012, -0.003),
      rotX: rand(0, Math.PI * 2),
      rotY: rand(0, Math.PI * 2),
      rotZ: rand(0, Math.PI * 2),
      vrx: rand(-0.45, 0.45),
      vry: rand(-0.55, 0.55),
      vrz: rand(-0.35, 0.35),
      color: pick(PALETTE),
      alpha: kind === 'card' ? rand(0.055, 0.11) : kind === 'ring' ? rand(0.06, 0.13) : rand(0.16, 0.42),
      twinkle: rand(0, Math.PI * 2),
      twinkleSpeed: rand(1.1, 2.6),
    });
  }
}

function drawRoundedRect(context, x, y, w, h, r) {
  context.beginPath();
  context.moveTo(x + r, y);
  context.arcTo(x + w, y, x + w, y + h, r);
  context.arcTo(x + w, y + h, x, y + h, r);
  context.arcTo(x, y + h, x, y, r);
  context.arcTo(x, y, x + w, y, r);
  context.closePath();
}

function drawAmbient(dt, now) {
  if (!bgCtx) return;
  const parallaxX = (smoothPX - 0.5) * 34;
  const parallaxY = (smoothPY - 0.5) * 26;

  for (const item of ambient) {
    item.x += item.vx * item.z * dt;
    item.y += item.vy * item.z * dt;
    item.rotX += item.vrx * dt;
    item.rotY += item.vry * dt;
    item.rotZ += item.vrz * dt;

    if (item.y < -0.1) { item.y = 1.1; item.x = Math.random(); }
    if (item.x < -0.1) item.x = 1.1;
    if (item.x > 1.1) item.x = -0.1;

    const px = item.x * width - parallaxX * item.z;
    const py = item.y * height - parallaxY * item.z;
    const scaleX = Math.cos(item.rotY);
    const scaleY = Math.cos(item.rotX);
    const twinkle = item.kind === 'spark' ? 0.55 + 0.45 * Math.sin(now * 0.001 * item.twinkleSpeed + item.twinkle) : 1;

    bgCtx.save();
    bgCtx.translate(px, py);
    bgCtx.rotate(item.rotZ);
    bgCtx.globalAlpha = item.alpha * twinkle;

    if (item.kind === 'card') {
      const sx = Math.abs(scaleX) < 0.14 ? 0.14 * Math.sign(scaleX || 1) : scaleX;
      bgCtx.scale(sx, 0.88 + 0.12 * scaleY);
      const w = item.size;
      const h = item.size * 1.38;
      drawRoundedRect(bgCtx, -w / 2, -h / 2, w, h, 4);
      bgCtx.strokeStyle = item.color;
      bgCtx.lineWidth = 1.25;
      bgCtx.stroke();
      bgCtx.fillStyle = item.color;
      bgCtx.globalAlpha *= 0.25;
      bgCtx.fill();
      bgCtx.globalAlpha = item.alpha * 0.7;
      drawRoundedRect(bgCtx, -w / 2 + 3.5, -h / 2 + 3.5, w - 7, h - 7, 2);
      bgCtx.stroke();
    } else if (item.kind === 'ring') {
      bgCtx.scale(1, Math.max(0.28, Math.abs(scaleY)));
      bgCtx.beginPath();
      bgCtx.arc(0, 0, item.size, 0, Math.PI * 2);
      bgCtx.strokeStyle = item.color;
      bgCtx.lineWidth = 1.1;
      bgCtx.stroke();
    } else if (item.kind === 'diamond') {
      bgCtx.scale(Math.max(0.25, Math.abs(scaleX)), 1);
      const s = item.size;
      bgCtx.beginPath();
      bgCtx.moveTo(0, -s);
      bgCtx.lineTo(s * 0.72, 0);
      bgCtx.lineTo(0, s);
      bgCtx.lineTo(-s * 0.72, 0);
      bgCtx.closePath();
      bgCtx.fillStyle = item.color;
      bgCtx.fill();
    } else {
      bgCtx.fillStyle = item.color;
      bgCtx.beginPath();
      bgCtx.arc(0, 0, item.size, 0, Math.PI * 2);
      bgCtx.fill();
    }
    bgCtx.restore();
  }
}

function drawRipples(dt) {
  if (!fxCtx) return;
  for (let i = ripples.length - 1; i >= 0; i--) {
    const r = ripples[i];
    r.age += dt;
    if (r.age >= r.life) {
      ripples.splice(i, 1);
      continue;
    }
    const t = r.age / r.life;
    const ease = 1 - Math.pow(1 - t, 3);
    const radius = r.start + (r.end - r.start) * ease;
    fxCtx.save();
    fxCtx.globalAlpha = (1 - t) * 0.56;
    fxCtx.strokeStyle = r.color;
    fxCtx.lineWidth = 2.6 * (1 - t * 0.65);
    fxCtx.beginPath();
    fxCtx.arc(r.x, r.y, radius, 0, Math.PI * 2);
    fxCtx.stroke();
    fxCtx.restore();
  }
}

function drawParticles(dt) {
  if (!fxCtx) return;
  for (let i = particles.length - 1; i >= 0; i--) {
    const p = particles[i];
    p.age += dt;
    if (p.age >= p.life) {
      particles.splice(i, 1);
      continue;
    }
    p.vy += p.gravity * dt;
    p.vx *= Math.pow(p.drag, dt * 60);
    p.vy *= Math.pow(p.drag, dt * 60);
    p.x += p.vx * dt;
    p.y += p.vy * dt;
    p.rotX += p.vrx * dt;
    p.rotY += p.vry * dt;
    p.rotZ += p.vrz * dt;

    const t = p.age / p.life;
    const alpha = t < 0.7 ? 1 : (1 - t) / 0.3;

    fxCtx.save();
    fxCtx.translate(p.x, p.y);
    fxCtx.rotate(p.rotZ);
    fxCtx.globalAlpha = Math.max(0, alpha * p.opacity);
    fxCtx.fillStyle = p.color;

    if (p.shape === 'confetti') {
      fxCtx.scale(Math.cos(p.rotY), Math.cos(p.rotX) || 0.2);
      fxCtx.fillRect(-p.size, -p.size * 0.52, p.size * 2, p.size * 1.04);
    } else if (p.shape === 'star') {
      const s = p.size * (1 - t * 0.35);
      fxCtx.beginPath();
      for (let k = 0; k < 4; k++) {
        const a = (k * Math.PI) / 2;
        fxCtx.lineTo(Math.cos(a) * s, Math.sin(a) * s);
        const b = a + Math.PI / 4;
        fxCtx.lineTo(Math.cos(b) * s * 0.34, Math.sin(b) * s * 0.34);
      }
      fxCtx.closePath();
      fxCtx.fill();
    } else if (p.shape === 'card') {
      fxCtx.scale(Math.cos(p.rotY), 1);
      drawRoundedRect(fxCtx, -p.size * 0.65, -p.size * 0.9, p.size * 1.3, p.size * 1.8, 2);
      fxCtx.fill();
    } else {
      fxCtx.beginPath();
      fxCtx.arc(0, 0, p.size * (1 - t * 0.5), 0, Math.PI * 2);
      fxCtx.fill();
    }
    fxCtx.restore();
  }
}

function tick(now) {
  if (reduced || (!bgCtx && !fxCtx)) { rafId = 0; return; }
  const dt = Math.min(0.05, Math.max(0.001, (now - (lastTime || now)) / 1000));
  lastTime = now;

  smoothPX += (pointerX - smoothPX) * Math.min(1, dt * 6);
  smoothPY += (pointerY - smoothPY) * Math.min(1, dt * 6);

  if (bgCtx) {
    bgCtx.setTransform(dpr, 0, 0, dpr, 0, 0);
    bgCtx.clearRect(0, 0, width, height);
    drawAmbient(dt, now);
  }
  if (fxCtx) {
    fxCtx.setTransform(dpr, 0, 0, dpr, 0, 0);
    fxCtx.clearRect(0, 0, width, height);
    if (ripples.length) drawRipples(dt);
    if (particles.length) drawParticles(dt);
  }

  rafId = requestAnimationFrame(tick);
}

function startLoop() {
  if (reduced || rafId || (!bgCanvas && !fxCanvas)) return;
  lastTime = performance.now();
  rafId = requestAnimationFrame(tick);
}

export function burst(x, y, options = {}) {
  if (reduced || !fxCanvas) return;
  const {
    count = 22,
    colors = PALETTE,
    speed = 240,
    gravity = 320,
    spread = Math.PI * 2,
    angle = -Math.PI / 2,
    shapes = ['confetti', 'star', 'dot'],
    size = 5,
    life = 0.85,
  } = options;

  for (let i = 0; i < count; i++) {
    const theta = spread >= Math.PI * 2 ? Math.random() * Math.PI * 2 : angle + (Math.random() - 0.5) * spread;
    const v = rand(speed * 0.35, speed * 1.15);
    particles.push({
      x,
      y,
      vx: Math.cos(theta) * v,
      vy: Math.sin(theta) * v - (spread >= Math.PI * 2 ? rand(20, 80) : 0),
      gravity,
      drag: 0.965,
      size: rand(size * 0.65, size * 1.35),
      color: pick(colors),
      shape: pick(shapes),
      rotX: rand(0, Math.PI * 2),
      rotY: rand(0, Math.PI * 2),
      rotZ: rand(0, Math.PI * 2),
      vrx: rand(-9, 9),
      vry: rand(-11, 11),
      vrz: rand(-7, 7),
      life: rand(life * 0.7, life * 1.25),
      age: 0,
      opacity: rand(0.85, 1),
    });
  }
  startLoop();
}

export function burstFromElement(el, options = {}) {
  if (!el) return;
  const rect = el.getBoundingClientRect();
  burst(rect.left + rect.width / 2, rect.top + rect.height / 2, options);
  ripple(rect.left + rect.width / 2, rect.top + rect.height / 2, options.rippleColor || (options.colors?.[0] ?? '#e3fa9f'));
}

export function ripple(x, y, color = '#e3fa9f', end = 96) {
  if (reduced || !fxCanvas) return;
  ripples.push({ x, y, start: 8, end, color, age: 0, life: 0.52 });
  startLoop();
}

export function confetti(count = 72) {
  if (reduced || !fxCanvas) return;
  const left = { x: width * 0.14, y: height * 0.28 };
  const right = { x: width * 0.86, y: height * 0.28 };
  const center = { x: width * 0.5, y: height * 0.18 };
  const each = Math.ceil(count / 3);
  burst(left.x, left.y, { count: each, angle: -Math.PI * 0.32, spread: 1.05, speed: 500, gravity: 390, life: 1.75, size: 6.8, shapes: ['confetti', 'card', 'star'] });
  burst(right.x, right.y, { count: each, angle: -Math.PI * 0.68, spread: 1.05, speed: 500, gravity: 390, life: 1.75, size: 6.8, shapes: ['confetti', 'card', 'star'] });
  burst(center.x, center.y, { count: each, angle: -Math.PI / 2, spread: 1.9, speed: 360, gravity: 330, life: 1.6, size: 6.2, shapes: ['confetti', 'star'] });
}

export function screenShake() {
  if (reduced) return;
  const target = document.body;
  target.classList.remove('fx-shake');
  void target.offsetWidth;
  target.classList.add('fx-shake');
  window.setTimeout(() => target.classList.remove('fx-shake'), 380);
}

// =====================================================================
// Full-Screen Cinematic 2D-3D Transition Theater
// =====================================================================
export function dismissTransition() {
  if (transitionTimer) { window.clearTimeout(transitionTimer); transitionTimer = 0; }
  if (exitTimer) { window.clearTimeout(exitTimer); exitTimer = 0; }
  const done = transitionCleanup;
  transitionCleanup = null;
  if (sceneOverlay) {
    sceneOverlay.className = 'scene-fx';
    sceneOverlay.hidden = true;
    sceneOverlay.innerHTML = '';
  }
  if (done) done();
}

export function playTransition(type, meta = {}) {
  const onDone = typeof meta.onDone === 'function' ? meta.onDone : null;
  if (reduced || !sceneOverlay) {
    if (onDone) onDone();
    return;
  }

  dismissTransition();
  transitionCleanup = onDone;

  const presets = {
    create: {
      duration: 1220,
      theme: 'theme-create',
      eyebrow: meta.eyebrow || 'ROOM FORGED',
      title: meta.title || 'Room Created',
      sub: meta.sub || 'Share your code or invite link',
      code: meta.code || '',
      badge: '',
      deck: true,
    },
    join: {
      duration: 1040,
      theme: 'theme-join',
      eyebrow: meta.eyebrow || 'TAKING YOUR SEAT',
      title: meta.title || 'Entering Room',
      sub: meta.sub || '',
      code: meta.code || '',
      badge: '',
      doors: true,
    },
    start: {
      duration: 1120,
      theme: 'theme-start',
      eyebrow: meta.eyebrow || 'GAME ON',
      title: meta.title || 'Round 1',
      sub: meta.sub || 'Dealing secret words…',
      badge: '',
      shuffle: true,
    },
    round: {
      duration: 920,
      theme: 'theme-round',
      eyebrow: meta.eyebrow || 'NEXT ROUND',
      title: meta.title || 'Round 2',
      sub: meta.sub || 'Fresh words dealt',
      badge: '',
      shuffle: true,
    },
    vote: {
      duration: 760,
      theme: 'theme-vote',
      eyebrow: meta.eyebrow || 'CLUES REVEALED',
      title: meta.title || 'Vote Now',
      sub: meta.sub || 'Spot the odd word',
      badge: '',
      slash: true,
    },
    'round-win': {
      duration: 1380,
      theme: 'theme-win',
      eyebrow: meta.eyebrow || 'ROUND COMPLETE',
      title: meta.title || 'Imposter Caught!',
      sub: meta.sub || 'Sharp deduction',
      badge: meta.badge || '+20 PTS',
      burstRing: true,
    },
    'round-loss': {
      duration: 1280,
      theme: 'theme-loss',
      eyebrow: meta.eyebrow || 'ROUND COMPLETE',
      title: meta.title || 'Imposter Escaped',
      sub: meta.sub || 'Better luck next round',
      badge: meta.badge || '0 PTS',
      burstRing: true,
    },
    'game-win': {
      duration: 1850,
      theme: 'theme-champion',
      eyebrow: meta.eyebrow || 'FIVE ROUNDS COMPLETE',
      title: meta.title || 'Victory!',
      sub: meta.sub || '',
      badge: meta.badge || '',
      trophy: true,
    },
    'game-over': {
      duration: 1550,
      theme: 'theme-champion-alt',
      eyebrow: meta.eyebrow || 'FIVE ROUNDS COMPLETE',
      title: meta.title || 'Game Over',
      sub: meta.sub || '',
      badge: meta.badge || '',
      trophy: true,
    },
    rematch: {
      duration: 900,
      theme: 'theme-start',
      eyebrow: meta.eyebrow || 'FRESH DECK',
      title: meta.title || 'Rematch Open',
      sub: meta.sub || 'Back to the lobby',
      badge: '',
      shuffle: true,
    },
  };

  const cfg = presets[type] || presets.round;
  const announcement = meta.announcement === true;

  const codeMarkup = cfg.code
    ? `<div class="sfx-code" aria-hidden="true">${Array.from(cfg.code).map((c, i) => `<span style="--i:${i}">${esc(c)}</span>`).join('')}</div>`
    : '';
  const deckMarkup = cfg.deck
    ? `<div class="sfx-deck" aria-hidden="true"><i class="d1"></i><i class="d2"></i><i class="d3"></i></div>`
    : '';
  const shuffleMarkup = cfg.shuffle
    ? `<div class="sfx-shuffle" aria-hidden="true"><i></i><i></i><i></i><i></i><i></i></div>`
    : '';
  const doorsMarkup = cfg.doors
    ? `<div class="sfx-door sfx-door-l" aria-hidden="true"></div><div class="sfx-door sfx-door-r" aria-hidden="true"></div><div class="sfx-seam" aria-hidden="true"></div>`
    : '';
  const trophyMarkup = cfg.trophy
    ? `<div class="sfx-sunburst" aria-hidden="true"></div><div class="sfx-trophy" aria-hidden="true">✦</div>`
    : '';
  const ringMarkup = cfg.burstRing
    ? `<div class="sfx-ring" aria-hidden="true"></div><div class="sfx-ring r2" aria-hidden="true"></div>`
    : '';
  const slashMarkup = cfg.slash
    ? `<div class="sfx-slash" aria-hidden="true"></div>`
    : '';
  const badgeMarkup = cfg.badge
    ? `<div class="sfx-badge">${esc(cfg.badge)}</div>`
    : '';

  sceneOverlay.className = `scene-fx ${cfg.theme}${announcement ? ' is-announcement' : ''}`;
  sceneOverlay.innerHTML = `
    ${announcement ? '' : `<div class="sfx-backdrop"></div>${doorsMarkup}${slashMarkup}${ringMarkup}${trophyMarkup}`}
    <div class="sfx-stage">
      ${announcement ? '' : deckMarkup + shuffleMarkup}
      <p class="sfx-eyebrow">${esc(cfg.eyebrow)}</p>
      <h2 class="sfx-title">${esc(cfg.title)}</h2>
      ${codeMarkup}
      ${badgeMarkup}
      ${cfg.sub ? `<p class="sfx-sub">${esc(cfg.sub)}</p>` : ''}
    </div>
  `;
  sceneOverlay.hidden = false;

  // Trigger coordinated particle FX on the foreground burst canvas
  const cx = width * 0.5;
  const cy = height * 0.5;
  if (type === 'create') {
    ripple(cx, cy, '#e3fa9f', Math.min(width, height) * 0.45);
    burst(cx, cy, { count: 44, colors: ['#e3fa9f', '#c1a9ff', '#f8f5ff'], speed: 390, gravity: 240, shapes: ['confetti', 'card', 'star'], size: 6.2, life: 1.15 });
  } else if (type === 'join') {
    ripple(cx, cy, '#9aebc9', Math.min(width, height) * 0.42);
    burst(cx, cy, { count: 34, colors: ['#9aebc9', '#e3fa9f', '#c1a9ff'], speed: 350, gravity: 220, shapes: ['star', 'card', 'dot'], size: 5.5, life: 0.95 });
  } else if (type === 'start' || type === 'rematch') {
    burst(cx, cy, { count: 30, colors: ['#c1a9ff', '#e3fa9f', '#f8f5ff'], speed: 340, gravity: 220, shapes: ['card', 'star'], size: 5.8, life: 0.95 });
  } else if (type === 'vote') {
    ripple(cx, cy, '#c1a9ff', Math.min(width, height) * 0.36);
  } else if (type === 'round-win') {
    screenShake();
    confetti(64);
    ripple(cx, cy, '#e3fa9f', Math.min(width, height) * 0.48);
  } else if (type === 'round-loss') {
    screenShake();
    ripple(cx, cy, '#ffaeb9', Math.min(width, height) * 0.44);
    burst(cx, cy, { count: 38, colors: ['#ffaeb9', '#c1a9ff', '#ff7a92'], speed: 340, gravity: 280, shapes: ['confetti', 'dot'], size: 5.8, life: 1.1 });
  } else if (type === 'game-win') {
    screenShake();
    confetti(96);
    window.setTimeout(() => confetti(64), 380);
  } else if (type === 'game-over') {
    confetti(54);
  }

  const exitLead = 260;
  exitTimer = window.setTimeout(() => {
    sceneOverlay.classList.add('is-leaving');
  }, Math.max(200, cfg.duration - exitLead));

  transitionTimer = window.setTimeout(() => {
    dismissTransition();
  }, cfg.duration);
}

export function playAnnouncement(type, meta) {
  playTransition(type, { ...meta, announcement: true });
}

// =====================================================================
// Unified Desktop Tilt + Mobile Finger-Hover / Drag-Scrubbing Physics
// =====================================================================
let activeTilt = null;
let activeTouchCard = null;
let isTouchDown = false;

const TOUCH_SELECTOR = '[data-touch-card], .entry-card, .code-tile, .secret-flip, .vote-choice, .result-words > div, .roster li';

function applyCardTilt(el, clientX, clientY, maxDegFallback = 9) {
  const rect = el.getBoundingClientRect();
  if (!rect.width || !rect.height) return;
  const px = Math.min(1, Math.max(0, (clientX - rect.left) / rect.width));
  const py = Math.min(1, Math.max(0, (clientY - rect.top) / rect.height));
  const maxDeg = Number(el.dataset.touchCard || el.dataset.tilt) || maxDegFallback;
  const rx = (0.5 - py) * maxDeg * 2;
  const ry = (px - 0.5) * maxDeg * 2;

  el.style.setProperty('--mx', (px * 100).toFixed(2) + '%');
  el.style.setProperty('--my', (py * 100).toFixed(2) + '%');
  el.style.setProperty('--rx', rx.toFixed(2) + 'deg');
  el.style.setProperty('--ry', ry.toFixed(2) + 'deg');
}

function resetTilt(el) {
  if (!el) return;
  el.classList.remove('tilting', 'is-touched');
  el.style.setProperty('--rx', '0deg');
  el.style.setProperty('--ry', '0deg');
}

function setTouchCard(el, clientX, clientY) {
  if (el !== activeTouchCard) {
    if (activeTouchCard) {
      resetTilt(activeTouchCard);
      const prevParent = activeTouchCard.closest('.sim-board, .code-board, .result-words');
      if (prevParent && (!el || !prevParent.contains(el))) {
        prevParent.classList.remove('has-touch-hover');
      }
    }
    activeTouchCard = el;
    if (el) {
      el.classList.add('is-touched');
      el.closest('.sim-board, .code-board, .result-words')?.classList.add('has-touch-hover');
      try { navigator.vibrate?.(7); } catch { /* ignore unsupported */ }
    }
  }
  if (el) applyCardTilt(el, clientX, clientY, 10);
}

function clearTouchCard() {
  if (!activeTouchCard) return;
  activeTouchCard.closest('.sim-board, .code-board, .result-words')?.classList.remove('has-touch-hover');
  resetTilt(activeTouchCard);
  activeTouchCard = null;
}

function handleTiltMove(event) {
  if (reduced) return;
  if (event.pointerType === 'touch') {
    if (!isTouchDown) return;
    const hit = document.elementFromPoint(event.clientX, event.clientY)?.closest?.(TOUCH_SELECTOR);
    setTouchCard(hit || null, event.clientX, event.clientY);
    return;
  }

  pointerX = event.clientX / Math.max(1, window.innerWidth);
  pointerY = event.clientY / Math.max(1, window.innerHeight);

  // Desktop cursor hover for any card
  const touchEl = event.target?.closest?.('[data-touch-card], .sim-seat, .code-tile, .vote-choice, .result-words > div');
  if (touchEl !== activeTouchCard) {
    if (activeTouchCard && !activeTouchCard.hasAttribute('data-tilt')) resetTilt(activeTouchCard);
    if (touchEl) {
      touchEl.classList.add('is-touched');
      touchEl.closest('.sim-board, .code-board, .result-words')?.classList.add('has-touch-hover');
      activeTouchCard = touchEl;
    } else if (activeTouchCard) {
      clearTouchCard();
    }
  }
  if (touchEl) applyCardTilt(touchEl, event.clientX, event.clientY, 10);

  const el = event.target?.closest?.('[data-tilt]');
  if (activeTilt && activeTilt !== el) {
    activeTilt.classList.remove('tilting');
    activeTilt.style.setProperty('--rx', '0deg');
    activeTilt.style.setProperty('--ry', '0deg');
  }
  if (!el) { activeTilt = null; return; }
  activeTilt = el;
  el.classList.add('tilting');
  applyCardTilt(el, event.clientX, event.clientY, 8);
}

function handlePointerDown(event) {
  if (reduced || event.pointerType !== 'touch') return;
  isTouchDown = true;
  const hit = document.elementFromPoint(event.clientX, event.clientY)?.closest?.(TOUCH_SELECTOR);
  if (hit) setTouchCard(hit, event.clientX, event.clientY);
}

function handlePointerUp() {
  isTouchDown = false;
  clearTouchCard();
}

function handleTouchStart(event) {
  if (reduced) return;
  const touch = event.touches[0];
  if (!touch) return;
  isTouchDown = true;
  const hit = document.elementFromPoint(touch.clientX, touch.clientY)?.closest?.(TOUCH_SELECTOR);
  if (hit) setTouchCard(hit, touch.clientX, touch.clientY);
}

function handleTouchMove(event) {
  if (reduced || !isTouchDown) return;
  const touch = event.touches[0];
  if (!touch) return;
  const hit = document.elementFromPoint(touch.clientX, touch.clientY)?.closest?.(TOUCH_SELECTOR);
  setTouchCard(hit || null, touch.clientX, touch.clientY);
}

function handleTouchEnd() {
  isTouchDown = false;
  clearTouchCard();
}

function handlePointerLeave() {
  if (activeTilt) {
    activeTilt.classList.remove('tilting');
    activeTilt.style.setProperty('--rx', '0deg');
    activeTilt.style.setProperty('--ry', '0deg');
    activeTilt = null;
  }
  if (!isTouchDown) clearTouchCard();
}

function handleGlobalClick(event) {
  if (reduced) return;

  // Clicking a phase button inside the live simulation or steps row
  const phaseBtn = event.target?.closest?.('[data-sim-phase]');
  if (phaseBtn) {
    setSimPhase(phaseBtn.dataset.simPhase, true);
    burst(event.clientX, event.clientY, { count: 12, colors: ['#e3fa9f', '#c1a9ff'], speed: 170, gravity: 180, shapes: ['star', 'dot'], size: 3.8, life: 0.55 });
    return;
  }

  // Clicking a card in the live simulation triggers a crisp 3D inspect pop + sparks
  const simCard = event.target?.closest?.('[data-sim-card]');
  if (simCard) {
    simCard.classList.remove('card-tap-pop');
    void simCard.offsetWidth;
    simCard.classList.add('card-tap-pop');
    const isImp = simCard.classList.contains('is-imposter');
    const color = isImp ? '#ffaeb9' : '#e3fa9f';
    burst(event.clientX, event.clientY, { count: 16, colors: [color, '#f8f5ff', '#c1a9ff'], speed: 210, gravity: 210, shapes: ['star', 'dot'], size: 4.5, life: 0.68 });
    ripple(event.clientX, event.clientY, color, 74);
    try { navigator.vibrate?.(10); } catch { /* ignore unsupported */ }
    window.setTimeout(() => simCard.classList.remove('card-tap-pop'), 520);
    return;
  }

  const btn = event.target?.closest?.('.button:not(:disabled)');
  if (btn) {
    const color = btn.classList.contains('primary') ? '#e3fa9f' : btn.classList.contains('chosen') ? '#9aebc9' : '#c1a9ff';
    ripple(event.clientX, event.clientY, color, 78);
    if (btn.classList.contains('primary')) {
      burst(event.clientX, event.clientY, { count: 10, colors: ['#e3fa9f', '#f8f5ff'], speed: 150, gravity: 200, shapes: ['dot', 'star'], size: 3.5, life: 0.55 });
    }
  }
}

// =====================================================================
// Live 4-Player Game Simulation Engine (#game-sim)
// =====================================================================
const SIM_PHASES = ['deal', 'flip', 'clue', 'vote', 'reveal'];
const SIM_DURATIONS = { deal: 1950, flip: 2350, clue: 2700, vote: 2450, reveal: 2750 };
const SIM_STATUS = {
  deal: 'DEALING CARDS',
  flip: 'SECRET WORDS',
  clue: 'DROPPING CLUES',
  vote: 'VOTING NOW',
  reveal: 'ROUND RESULT',
};

const SIM_SCENARIOS = [
  {
    pack: 'SOFTWARE & IT',
    common: 'BRANCH',
    odd: 'FORK',
    imposter: 2,
    clues: ['Tree part', 'Git flow', 'Split off', 'Side path'],
    votes: [2, 2, 0, 2],
    caught: true,
  },
  {
    pack: 'FOOD & COOKING',
    common: 'WAFFLE',
    odd: 'PANCAKE',
    imposter: 1,
    clues: ['Breakfast', 'Hot syrup', 'Crisp grid', 'Butter top'],
    votes: [1, 3, 3, 0],
    caught: false,
  },
  {
    pack: 'DESIGN',
    common: 'LOGO',
    odd: 'ICON',
    imposter: 3,
    clues: ['Brand mark', 'Header spot', 'Small badge', 'Vector art'],
    votes: [3, 3, 1, 3],
    caught: true,
  },
  {
    pack: 'MOVIES & TV',
    common: 'SEQUEL',
    odd: 'SPINOFF',
    imposter: 0,
    clues: ['Side story', 'Part two', 'New cast', 'Next film'],
    votes: [2, 0, 0, 0],
    caught: true,
  },
  {
    pack: 'FINANCE',
    common: 'INVOICE',
    odd: 'RECEIPT',
    imposter: 2,
    clues: ['Bill due', 'Pay slip', 'Paid proof', 'Itemized'],
    votes: [2, 0, 1, 1],
    caught: false,
  },
];

let simTimer = 0;
let simScenarioIdx = 0;
let simPhase = 'deal';
let simScores = [0, 0, 0, 0];
let simScoredRound = -1;

function simEl() {
  return document.querySelector('#game-sim');
}

function drawSimBeams(scenario) {
  const svg = document.querySelector('#sim-beams');
  const board = document.querySelector('#sim-board');
  if (!svg || !board) return;
  const bRect = board.getBoundingClientRect();
  if (!bRect.width || !bRect.height) return;

  const centers = [0, 1, 2, 3].map(i => {
    const seat = board.querySelector(`[data-sim-card="${i}"] .sim-card-flip`);
    if (!seat) return { x: 50, y: 50 };
    const r = seat.getBoundingClientRect();
    return {
      x: ((r.left + r.width / 2 - bRect.left) / bRect.width) * 100,
      y: ((r.top + r.height / 2 - bRect.top) / bRect.height) * 100,
    };
  });

  const arrows = scenario.votes.map((targetIdx, fromIdx) => {
    const a = centers[fromIdx];
    const b = centers[targetIdx];
    const dx = b.x - a.x;
    const dy = b.y - a.y;
    const mx = (a.x + b.x) / 2 - dy * 0.16;
    const my = (a.y + b.y) / 2 + dx * 0.16;
    const onImposter = targetIdx === scenario.imposter;
    const cls = onImposter ? 'beam-hit' : 'beam-miss';
    return `<path class="sim-beam ${cls}" style="--i:${fromIdx}" d="M ${a.x.toFixed(1)} ${a.y.toFixed(1)} Q ${mx.toFixed(1)} ${my.toFixed(1)} ${b.x.toFixed(1)} ${b.y.toFixed(1)}" />
            <circle class="sim-beam-dot ${cls}" style="--i:${fromIdx}" cx="${b.x.toFixed(1)}" cy="${b.y.toFixed(1)}" r="2.2" />`;
  }).join('');

  svg.innerHTML = arrows;
}

function populateSimScenario(scenario) {
  const pack = document.querySelector('#sim-pack');
  if (pack) pack.textContent = scenario.pack;

  for (let i = 0; i < 4; i++) {
    const seat = document.querySelector(`[data-sim-card="${i}"]`);
    const word = document.querySelector(`#sim-word-${i}`);
    const clue = document.querySelector(`#sim-clue-${i}`);
    const pop = document.querySelector(`#sim-pop-${i}`);
    const pts = document.querySelector(`#sim-pts-${i}`);
    const isImp = i === scenario.imposter;

    if (seat) {
      seat.classList.toggle('is-imposter', isImp);
      seat.classList.toggle('is-winner', false);
      seat.classList.toggle('is-targeted', false);
    }
    if (word) word.textContent = isImp ? scenario.odd : scenario.common;
    if (clue) clue.textContent = scenario.clues[i];
    if (pts) pts.textContent = String(simScores[i]);
    if (pop) {
      const gained = scenario.caught ? (isImp ? 0 : 20) : (isImp ? 60 : 0);
      pop.textContent = gained ? `+${gained}` : '0';
      pop.classList.toggle('is-big', gained === 60);
      pop.classList.toggle('is-zero', gained === 0);
    }
  }
}

function applySimPhase(phase, fromUser = false) {
  const arena = simEl();
  if (!arena) return;

  const scenario = SIM_SCENARIOS[simScenarioIdx % SIM_SCENARIOS.length];
  simPhase = phase;
  arena.dataset.phase = phase;
  arena.dataset.outcome = scenario.caught ? 'caught' : 'escaped';

  const status = document.querySelector('#sim-status');
  if (status) status.textContent = SIM_STATUS[phase] || 'LIVE PREVIEW';

  document.querySelectorAll('.sim-phase-btn').forEach(btn => {
    const active = btn.dataset.simPhase === phase;
    btn.classList.toggle('is-active', active);
    btn.setAttribute('aria-selected', String(active));
  });

  // Update vote target highlights + SVG arrows
  const voteCounts = [0, 0, 0, 0];
  for (const t of scenario.votes) voteCounts[t]++;
  const maxV = Math.max(...voteCounts);

  for (let i = 0; i < 4; i++) {
    const seat = document.querySelector(`[data-sim-card="${i}"]`);
    if (!seat) continue;
    seat.classList.toggle('is-targeted', phase === 'vote' && voteCounts[i] === maxV && maxV > 1);
    const isImp = i === scenario.imposter;
    const isWinner = phase === 'reveal' && (scenario.caught ? !isImp : isImp);
    seat.classList.toggle('is-winner', isWinner);
  }

  const svg = document.querySelector('#sim-beams');
  if (phase === 'vote') {
    window.requestAnimationFrame(() => drawSimBeams(scenario));
  } else if (svg) {
    svg.innerHTML = '';
  }

  // Reveal verdict + live score update + mini confetti
  const vTitle = document.querySelector('#sim-verdict-title');
  const vSub = document.querySelector('#sim-verdict-sub');
  if (vTitle) vTitle.textContent = scenario.caught ? 'CAUGHT!' : 'ESCAPED!';
  if (vSub) vSub.textContent = scenario.caught ? '+20 pts each' : '+60 to imposter';

  if (phase === 'reveal' && simScoredRound !== simScenarioIdx) {
    simScoredRound = simScenarioIdx;
    for (let i = 0; i < 4; i++) {
      const isImp = i === scenario.imposter;
      const gained = scenario.caught ? (isImp ? 0 : 20) : (isImp ? 60 : 0);
      simScores[i] += gained;
      const pts = document.querySelector(`#sim-pts-${i}`);
      if (pts) pts.textContent = String(simScores[i]);
    }
    if (!reduced) {
      const rect = arena.getBoundingClientRect();
      if (rect.width > 0) {
        burst(rect.left + rect.width / 2, rect.top + rect.height / 2, {
          count: scenario.caught ? 28 : 22,
          colors: scenario.caught ? ['#e3fa9f', '#9aebc9', '#f8f5ff'] : ['#ffaeb9', '#c1a9ff', '#e3fa9f'],
          speed: 240,
          gravity: 240,
          shapes: ['confetti', 'star', 'dot'],
          size: 4.5,
          life: 0.9,
        });
      }
    }
  } else if (phase === 'deal' && fromUser) {
    populateSimScenario(scenario);
  }
}

function scheduleNextSim() {
  if (simTimer) { window.clearTimeout(simTimer); simTimer = 0; }
  if (reduced || !simEl()) return;
  simTimer = window.setTimeout(() => {
    if (!simEl()) return;
    const idx = SIM_PHASES.indexOf(simPhase);
    if (idx === SIM_PHASES.length - 1) {
      simScenarioIdx = (simScenarioIdx + 1) % SIM_SCENARIOS.length;
      if (simScenarioIdx === 0) simScores = [0, 0, 0, 0];
      simScoredRound = -1;
      populateSimScenario(SIM_SCENARIOS[simScenarioIdx]);
      applySimPhase('deal');
    } else {
      applySimPhase(SIM_PHASES[idx + 1]);
    }
    scheduleNextSim();
  }, SIM_DURATIONS[simPhase] || 2200);
}

export function setSimPhase(phase, fromUser = false) {
  if (!SIM_PHASES.includes(phase) || !simEl()) return;
  if (phase === 'reveal' && fromUser) simScoredRound = -1;
  applySimPhase(phase, fromUser);
  scheduleNextSim();
}

export function startSim() {
  const arena = simEl();
  if (!arena) return;
  populateSimScenario(SIM_SCENARIOS[simScenarioIdx % SIM_SCENARIOS.length]);
  applySimPhase(reduced ? 'clue' : 'deal');
  scheduleNextSim();
}

export function stopSim() {
  if (simTimer) {
    window.clearTimeout(simTimer);
    simTimer = 0;
  }
}

export function initMotion() {
  bgCanvas = document.querySelector('#fx-canvas');
  fxCanvas = document.querySelector('#burst-canvas');
  sceneOverlay = document.querySelector('#scene-fx');

  if (bgCanvas) bgCtx = bgCanvas.getContext('2d');
  if (fxCanvas) fxCtx = fxCanvas.getContext('2d');
  if (sceneOverlay) {
    sceneOverlay.addEventListener('click', () => dismissTransition());
  }

  resize();
  seedAmbient();

  window.addEventListener('resize', () => {
    resize();
    seedAmbient();
    if (simPhase === 'vote' && simEl()) {
      drawSimBeams(SIM_SCENARIOS[simScenarioIdx % SIM_SCENARIOS.length]);
    }
  }, { passive: true });
  document.addEventListener('pointerdown', handlePointerDown, { passive: true });
  document.addEventListener('pointermove', handleTiltMove, { passive: true });
  document.addEventListener('pointerup', handlePointerUp, { passive: true });
  document.addEventListener('pointercancel', handlePointerUp, { passive: true });
  document.addEventListener('touchstart', handleTouchStart, { passive: true });
  document.addEventListener('touchmove', handleTouchMove, { passive: true });
  document.addEventListener('touchend', handleTouchEnd, { passive: true });
  document.addEventListener('touchcancel', handleTouchEnd, { passive: true });
  document.addEventListener('pointerleave', handlePointerLeave, { passive: true });
  document.addEventListener('click', handleGlobalClick, { passive: true });
  document.addEventListener('visibilitychange', () => {
    if (document.hidden) {
      if (rafId) { cancelAnimationFrame(rafId); rafId = 0; }
      stopSim();
    } else if (!reduced) {
      startLoop();
      if (simEl()) scheduleNextSim();
    }
  });

  if (!reduced) startLoop();
  startSim();
}

