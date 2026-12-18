// Scroll-driven exploded view of the robotic arm (geometry exported from OnShape).
// Loaded as a module by index.html once the hero is on screen; falls back to the photo if WebGL is missing.
import * as THREE from './vendor/three.module.min.js';

const frame = document.querySelector('.arm-frame');
const stage = frame.querySelector('.arm-stage');
const canvas = stage.querySelector('canvas');
const grid = frame.closest('.hero-grid');
const view = frame.closest('.view');

const RED = 0xe8201a, BLACK = 0x161616;
const BLACK_IDS = new Set([0, 6, 7, 8, 9, 13, 14, 15, 16, 19]);   // servo bodies + horns (screws are small and black too)
// Explode vectors in mm (x, y up, z) for the large parts, keyed by OnShape body index.
const DISP = {
  10: [0, 0, 0],        // base plate
  1: [0, 60, 0],        // turntable ring and servo cradles
  7: [-58, 110, -81],   // base servo
  8: [58, 110, 81],     // shoulder servo
  4: [70, 150, 30],     // shoulder link
  12: [-70, 150, -30],  // shoulder link
  6: [30, 170, 110],    // elbow servo
  2: [0, 250, 0],       // forearm
  9: [120, 260, 0],     // wrist servo
  11: [10, 330, -30],   // gripper body
  3: [15, 330, -50],    // jaw
  5: [50, 330, 10],    // jaw
  0: [10, 430, -10],    // gripper servo
};

const ease = t => t * t * (3 - 2 * t);
const clamp01 = v => Math.min(1, Math.max(0, v));

const renderer = new THREE.WebGLRenderer({ canvas, antialias: true, alpha: true, powerPreference: 'low-power' });
renderer.setPixelRatio(Math.min(window.devicePixelRatio || 1, 2));

const [meta, buf] = await Promise.all([
  fetch('arm.json').then(r => r.json()),
  fetch('arm.bin').then(r => r.arrayBuffer()),
]);
const S = meta.s;

const scene = new THREE.Scene();
const cam = new THREE.PerspectiveCamera(30, 1.25, 0.1, 100);
scene.add(new THREE.HemisphereLight(0xffffff, 0x555555, 1.5));
const key = new THREE.DirectionalLight(0xffffff, 2.2); key.position.set(4, 7, 5); scene.add(key);
const rim = new THREE.DirectionalLight(0xffffff, 1.1); rim.position.set(-5, 3, -4); scene.add(rim);

const redMat = new THREE.MeshStandardMaterial({ color: RED, roughness: 0.5, metalness: 0, flatShading: true });
const blkMat = new THREE.MeshStandardMaterial({ color: 0x1f1f1f, roughness: 0.5, metalness: 0, flatShading: true });
const redEdge = new THREE.LineBasicMaterial({ color: 0x6b0f0b });
const blkEdge = new THREE.LineBasicMaterial({ color: 0x7a7a7a });

const parts = [];
meta.p.forEach(p => {
  const v = new Int16Array(buf, p.vo, p.nv * 3);
  const pos = new Float32Array(p.nv * 3);
  for (let a = 0; a < p.nv; a++) for (let b = 0; b < 3; b++) pos[a * 3 + b] = v[a * 3 + b] / 32767 * p.h[b] + p.c[b];
  const g = new THREE.BufferGeometry();
  g.setAttribute('position', new THREE.BufferAttribute(pos, 3));
  g.setIndex(new THREE.BufferAttribute(new Uint16Array(buf, p.io, p.nt * 3), 1));
  const black = BLACK_IDS.has(p.i) || Math.max(...p.size) < 25;
  const mesh = new THREE.Mesh(g, black ? blkMat : redMat);
  const edges = new THREE.LineSegments(new THREE.EdgesGeometry(g, 32), black ? blkEdge : redEdge);
  const grp = new THREE.Group(); grp.add(mesh, edges); scene.add(grp);
  parts.push({ id: p.i, grp, big: !!DISP[p.i], c: new THREE.Vector3(p.ctr[0], p.ctr[1], p.ctr[2]).multiplyScalar(S), d: new THREE.Vector3(), parent: null, extra: new THREE.Vector3() });
});

// Hardware rides with the nearest big part, then pops out a little further so it reads as removed.
const bigs = parts.filter(p => p.big);
bigs.forEach(p => { p.d.fromArray(DISP[p.id]).multiplyScalar(S); });
parts.filter(p => !p.big).forEach(p => {
  let best = null, bd = 1e9;
  bigs.forEach(b => { const d = b.c.distanceTo(p.c); if (d < bd) { bd = d; best = b; } });
  p.parent = best;
  p.extra.copy(p.c).sub(best.c).normalize().multiplyScalar(0.5);
});
// Stagger: lower parts start first.
const ys = parts.map(p => p.big ? p.c.y : p.parent.c.y);
const y0 = Math.min(...ys), y1 = Math.max(...ys);
parts.forEach(p => { p.delay = 0.28 * ((p.big ? p.c.y : p.parent.c.y) - y0) / (y1 - y0); });

// Dashed-style trail from each part's home to where it ends up.
const trailGeo = new THREE.BufferGeometry();
trailGeo.setAttribute('position', new THREE.BufferAttribute(new Float32Array(parts.length * 6), 3));
const trail = new THREE.LineSegments(trailGeo, new THREE.LineBasicMaterial({ color: 0x8a8a8a, transparent: true, opacity: 0.7 }));
trail.frustumCulled = false; scene.add(trail);

const look = new THREE.Vector3();
let lastKey = '', prog = 0, px = 0, py = 0;
function draw(p, ax, ay) {
  const k = p.toFixed(4) + ax.toFixed(3) + ay.toFixed(3);
  if (k === lastKey) return; lastKey = k;
  const tp = parts.map(q => ease(clamp01((p * 1.28 - q.delay) / 0.72)));
  const tr = trailGeo.attributes.position.array;
  parts.forEach((q, n) => {
    const t = tp[n];
    if (q.big) q.grp.position.copy(q.d).multiplyScalar(t);
    else {
      const pt = tp[parts.indexOf(q.parent)];
      q.grp.position.copy(q.parent.d).multiplyScalar(pt).addScaledVector(q.extra, ease(clamp01((p - 0.05) / 0.6)));
    }
    tr[n * 6] = q.c.x; tr[n * 6 + 1] = q.c.y; tr[n * 6 + 2] = q.c.z;
    const m = q.big ? 1 : 0;   // trails for the big parts only
    tr[n * 6 + 3] = q.c.x + m * q.grp.position.x; tr[n * 6 + 4] = q.c.y + m * q.grp.position.y; tr[n * 6 + 5] = q.c.z + m * q.grp.position.z;
  });
  trailGeo.attributes.position.needsUpdate = true;
  trail.material.opacity = 0.75 * clamp01(p * 5);
  const e = ease(p);
  const az = 0.7 + 0.55 * e + ax * 0.22, el = 0.34 + 0.06 * e + ay * 0.08, R = 6.9 + 7.4 * e;
  look.set(0.55, 1.25 + 2.3 * e, 0.5);
  cam.position.set(look.x + R * Math.cos(el) * Math.sin(az), look.y + R * Math.sin(el), look.z + R * Math.cos(el) * Math.cos(az));
  cam.lookAt(look);
  renderer.render(scene, cam);
}

function size() {
  const w = stage.clientWidth, h = stage.clientHeight;
  if (!w || !h) return false;
  renderer.setSize(w, h, false); cam.aspect = w / h; cam.updateProjectionMatrix(); lastKey = ''; return true;
}

const pinMQ = matchMedia('(min-width: 900px) and (prefers-reduced-motion: no-preference)');
function progress() {
  const vh = window.innerHeight, r = frame.getBoundingClientRect();
  if (pinMQ.matches) {
    const g = grid.getBoundingClientRect(), top = parseFloat(getComputedStyle(frame).top) || 0;
    const travel = g.height - r.height - (parseFloat(getComputedStyle(grid).paddingTop) || 0);
    return clamp01((top - g.top) / Math.max(1, travel));
  }
  return clamp01((vh * 0.65 - r.top) / (vh * 0.75));
}

let visible = false, raf = 0;
function tick() {
  raf = 0;
  if (!visible || view.hidden) return;
  if (!stage.clientWidth) return;
  prog += (progress() - prog) * 0.35; if (Math.abs(progress() - prog) < 0.0005) prog = progress(); else raf = requestAnimationFrame(tick);
  px += (tx - px) * 0.12; py += (ty - py) * 0.12; if (Math.abs(tx - px) > 0.002 || Math.abs(ty - py) > 0.002) raf = raf || requestAnimationFrame(tick);
  draw(prog, px, py);
}
function kick() { if (!raf) raf = requestAnimationFrame(tick); }
let tx = 0, ty = 0;
frame.addEventListener('pointermove', e => {
  if (e.pointerType === 'touch') return;
  const r = stage.getBoundingClientRect(); tx = (e.clientX - r.left) / r.width - 0.5; ty = (e.clientY - r.top) / r.height - 0.5; kick();
});
frame.addEventListener('pointerleave', () => { tx = ty = 0; kick(); });
addEventListener('scroll', kick, { passive: true });
addEventListener('resize', () => { if (size()) kick(); });
new IntersectionObserver(es => { visible = es[0].isIntersecting; if (visible) { size(); kick(); } }).observe(stage);
if (size()) { prog = progress(); draw(prog, 0, 0); }
frame.classList.add('live');
