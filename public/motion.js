// Zero-dependency 2D-3D gaming animation & particle FX engine.
// Renders subtle 3D-projected floating tabletop geometry + burst confetti,
// shockwave ripples, pointer-driven 3D tilt, and micro screen-shake.

const REDUCED_QUERY = window.matchMedia('(prefers-reduced-motion: reduce)');
const PALETTE = ['#c1a9ff', '#e3fa9f', '#ffaeb9', '#9aebc9', '#f8f5ff'];

let reduced = REDUCED_QUERY.matches;
REDUCED_QUERY.addEventListener?.('change', event => {
  reduced = event.matches;
  if (reduced) clearCanvas();
  else startLoop();
});

let canvas = null;
let ctx = null;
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

function rand(min, max) {
  return min + Math.random() * (max - min);
}

function pick(list) {
  return list[(Math.random() * list.length) | 0];
}

function clearCanvas() {
  if (!ctx) return;
  ctx.setTransform(1, 0, 0, 1, 0, 0);
  ctx.clearRect(0, 0, canvas.width, canvas.height);
}

function resize() {
  if (!canvas) return;
  dpr = Math.min(window.devicePixelRatio || 1, 2);
  width = window.innerWidth;
  height = window.innerHeight;
  canvas.width = Math.floor(width * dpr);
  canvas.height = Math.floor(height * dpr);
  canvas.style.width = width + 'px';
  canvas.style.height = height + 'px';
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

function drawRoundedRect(x, y, w, h, r) {
  ctx.beginPath();
  ctx.moveTo(x + r, y);
  ctx.arcTo(x + w, y, x + w, y + h, r);
  ctx.arcTo(x + w, y + h, x, y + h, r);
  ctx.arcTo(x, y + h, x, y, r);
  ctx.arcTo(x, y, x + w, y, r);
  ctx.closePath();
}

function drawAmbient(dt, now) {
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

    ctx.save();
    ctx.translate(px, py);
    ctx.rotate(item.rotZ);
    ctx.globalAlpha = item.alpha * twinkle;

    if (item.kind === 'card') {
      const sx = Math.abs(scaleX) < 0.14 ? 0.14 * Math.sign(scaleX || 1) : scaleX;
      ctx.scale(sx, 0.88 + 0.12 * scaleY);
      const w = item.size;
      const h = item.size * 1.38;
      drawRoundedRect(-w / 2, -h / 2, w, h, 4);
      ctx.strokeStyle = item.color;
      ctx.lineWidth = 1.25;
      ctx.stroke();
      ctx.fillStyle = item.color;
      ctx.globalAlpha *= 0.25;
      ctx.fill();
      // Subtle inner card frame
      ctx.globalAlpha = item.alpha * 0.7;
      drawRoundedRect(-w / 2 + 3.5, -h / 2 + 3.5, w - 7, h - 7, 2);
      ctx.stroke();
    } else if (item.kind === 'ring') {
      ctx.scale(1, Math.max(0.28, Math.abs(scaleY)));
      ctx.beginPath();
      ctx.arc(0, 0, item.size, 0, Math.PI * 2);
      ctx.strokeStyle = item.color;
      ctx.lineWidth = 1.1;
      ctx.stroke();
    } else if (item.kind === 'diamond') {
      ctx.scale(Math.max(0.25, Math.abs(scaleX)), 1);
      const s = item.size;
      ctx.beginPath();
      ctx.moveTo(0, -s);
      ctx.lineTo(s * 0.72, 0);
      ctx.lineTo(0, s);
      ctx.lineTo(-s * 0.72, 0);
      ctx.closePath();
      ctx.fillStyle = item.color;
      ctx.fill();
    } else {
      ctx.fillStyle = item.color;
      ctx.beginPath();
      ctx.arc(0, 0, item.size, 0, Math.PI * 2);
      ctx.fill();
    }
    ctx.restore();
  }
}

function drawRipples(dt) {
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
    ctx.save();
    ctx.globalAlpha = (1 - t) * 0.52;
    ctx.strokeStyle = r.color;
    ctx.lineWidth = 2.4 * (1 - t * 0.65);
    ctx.beginPath();
    ctx.arc(r.x, r.y, radius, 0, Math.PI * 2);
    ctx.stroke();
    ctx.restore();
  }
}

function drawParticles(dt) {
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

    ctx.save();
    ctx.translate(p.x, p.y);
    ctx.rotate(p.rotZ);
    ctx.globalAlpha = Math.max(0, alpha * p.opacity);
    ctx.fillStyle = p.color;

    if (p.shape === 'confetti') {
      ctx.scale(Math.cos(p.rotY), Math.cos(p.rotX) || 0.2);
      ctx.fillRect(-p.size, -p.size * 0.52, p.size * 2, p.size * 1.04);
    } else if (p.shape === 'star') {
      const s = p.size * (1 - t * 0.35);
      ctx.beginPath();
      for (let k = 0; k < 4; k++) {
        const a = (k * Math.PI) / 2;
        ctx.lineTo(Math.cos(a) * s, Math.sin(a) * s);
        const b = a + Math.PI / 4;
        ctx.lineTo(Math.cos(b) * s * 0.34, Math.sin(b) * s * 0.34);
      }
      ctx.closePath();
      ctx.fill();
    } else if (p.shape === 'card') {
      ctx.scale(Math.cos(p.rotY), 1);
      drawRoundedRect(-p.size * 0.65, -p.size * 0.9, p.size * 1.3, p.size * 1.8, 2);
      ctx.fill();
    } else {
      ctx.beginPath();
      ctx.arc(0, 0, p.size * (1 - t * 0.5), 0, Math.PI * 2);
      ctx.fill();
    }
    ctx.restore();
  }
}

function tick(now) {
  if (reduced || !ctx) { rafId = 0; return; }
  const dt = Math.min(0.05, Math.max(0.001, (now - (lastTime || now)) / 1000));
  lastTime = now;

  smoothPX += (pointerX - smoothPX) * Math.min(1, dt * 6);
  smoothPY += (pointerY - smoothPY) * Math.min(1, dt * 6);

  ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
  ctx.clearRect(0, 0, width, height);

  drawAmbient(dt, now);
  drawRipples(dt);
  drawParticles(dt);

  rafId = requestAnimationFrame(tick);
}

function startLoop() {
  if (reduced || rafId || !canvas) return;
  lastTime = performance.now();
  rafId = requestAnimationFrame(tick);
}

export function burst(x, y, options = {}) {
  if (reduced || !canvas) return;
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
  if (reduced || !canvas) return;
  ripples.push({ x, y, start: 8, end, color, age: 0, life: 0.52 });
  startLoop();
}

export function confetti(count = 72) {
  if (reduced || !canvas) return;
  const left = { x: width * 0.14, y: height * 0.25 };
  const right = { x: width * 0.86, y: height * 0.25 };
  const center = { x: width * 0.5, y: height * 0.18 };
  const each = Math.ceil(count / 3);
  burst(left.x, left.y, { count: each, angle: -Math.PI * 0.32, spread: 1.0, speed: 460, gravity: 380, life: 1.65, size: 6.5, shapes: ['confetti', 'card', 'star'] });
  burst(right.x, right.y, { count: each, angle: -Math.PI * 0.68, spread: 1.0, speed: 460, gravity: 380, life: 1.65, size: 6.5, shapes: ['confetti', 'card', 'star'] });
  burst(center.x, center.y, { count: each, angle: -Math.PI / 2, spread: 1.8, speed: 340, gravity: 320, life: 1.5, size: 6, shapes: ['confetti', 'star'] });
}

export function screenShake() {
  if (reduced) return;
  const target = document.body;
  target.classList.remove('fx-shake');
  void target.offsetWidth;
  target.classList.add('fx-shake');
  window.setTimeout(() => target.classList.remove('fx-shake'), 380);
}

// Smooth pointer-driven 3D tilt + moving specular light (--mx / --my / --rx / --ry)
let activeTilt = null;

function handleTiltMove(event) {
  if (reduced || event.pointerType === 'touch') return;
  pointerX = event.clientX / Math.max(1, window.innerWidth);
  pointerY = event.clientY / Math.max(1, window.innerHeight);

  const el = event.target?.closest?.('[data-tilt]');
  if (activeTilt && activeTilt !== el) resetTilt(activeTilt);
  if (!el) { activeTilt = null; return; }
  activeTilt = el;

  const rect = el.getBoundingClientRect();
  const px = Math.min(1, Math.max(0, (event.clientX - rect.left) / Math.max(1, rect.width)));
  const py = Math.min(1, Math.max(0, (event.clientY - rect.top) / Math.max(1, rect.height)));
  const maxDeg = Number(el.dataset.tilt) || 8;
  const rx = (0.5 - py) * maxDeg * 2;
  const ry = (px - 0.5) * maxDeg * 2;

  el.classList.add('tilting');
  el.style.setProperty('--mx', (px * 100).toFixed(2) + '%');
  el.style.setProperty('--my', (py * 100).toFixed(2) + '%');
  el.style.setProperty('--rx', rx.toFixed(2) + 'deg');
  el.style.setProperty('--ry', ry.toFixed(2) + 'deg');
}

function resetTilt(el) {
  if (!el) return;
  el.classList.remove('tilting');
  el.style.setProperty('--rx', '0deg');
  el.style.setProperty('--ry', '0deg');
}

function handlePointerLeave() {
  if (activeTilt) {
    resetTilt(activeTilt);
    activeTilt = null;
  }
}

// Subtle hero word-card click 3D spin + spark burst
function handleGlobalClick(event) {
  if (reduced) return;
  const card = event.target?.closest?.('.word-card');
  if (card) {
    card.classList.remove('spin-flip');
    void card.offsetWidth;
    card.classList.add('spin-flip');
    const color = card.classList.contains('card-center') ? '#e3fa9f' : card.classList.contains('card-right') ? '#ffaeb9' : '#c1a9ff';
    burst(event.clientX, event.clientY, { count: 16, colors: [color, '#f8f5ff'], speed: 210, gravity: 210, shapes: ['star', 'dot'], size: 4.5, life: 0.72 });
    ripple(event.clientX, event.clientY, color, 82);
    window.setTimeout(() => card.classList.remove('spin-flip'), 720);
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

export function initMotion() {
  canvas = document.querySelector('#fx-canvas');
  if (!canvas) return;
  ctx = canvas.getContext('2d');
  resize();
  seedAmbient();

  window.addEventListener('resize', () => { resize(); seedAmbient(); }, { passive: true });
  document.addEventListener('pointermove', handleTiltMove, { passive: true });
  document.addEventListener('pointerleave', handlePointerLeave, { passive: true });
  document.addEventListener('click', handleGlobalClick, { passive: true });
  document.addEventListener('visibilitychange', () => {
    if (document.hidden && rafId) {
      cancelAnimationFrame(rafId);
      rafId = 0;
    } else if (!document.hidden && !reduced) {
      startLoop();
    }
  });

  if (!reduced) startLoop();
}
