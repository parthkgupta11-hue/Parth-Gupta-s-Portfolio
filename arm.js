// Hero background: the robotic arm (geometry exported from OnShape) as a fixed, slowly turning 3D layer
// that pulls itself apart as the page scrolls. Falls back to the plain page if WebGL is unavailable.
import * as THREE from './vendor/three.module.min.js';

const bg = document.querySelector('.arm-bg');
const canvas = bg.querySelector('canvas');
const tagBox = bg.querySelector('.arm-tags');
const hudBar = bg.querySelector('.arm-hud-bar i');
const hudNum = bg.querySelector('.arm-hud-n');
const view = bg.closest('.view');
const still = matchMedia('(prefers-reduced-motion: reduce)').matches;

const RED = 0xe8201a;
const BLACK_IDS = new Set([0, 6, 7, 8, 9, 13, 14, 15, 16, 19]);   // servo bodies and horns; anything under 25 mm is hardware
// Explode vectors in mm (x, y up, z) for the big parts, keyed by OnShape body index.
const DISP = {
  10: [0, 0, 0], 1: [0, 70, 0], 7: [-70, 120, -95], 8: [70, 120, 95],
  4: [80, 170, 35], 12: [-80, 170, -35], 6: [40, 190, 125],
  2: [0, 280, 0], 9: [135, 290, 0], 11: [10, 370, -30], 3: [20, 370, -60], 5: [60, 370, 10], 0: [10, 480, -10],
};
// Callouts shown when fully apart.
const TAGS = { 10: 'Base plate', 1: 'Turntable', 7: 'MG995 servo', 4: 'Shoulder link', 2: 'Forearm', 11: 'Gripper', 0: 'MG90 servo' };

const ease = t => t * t * (3 - 2 * t);
const clamp01 = v => Math.min(1, Math.max(0, v));
const lerp = (a, b, t) => a + (b - a) * t;

const renderer = new THREE.WebGLRenderer({ canvas, antialias: true, alpha: true, powerPreference: 'high-performance' });
renderer.setClearColor(0x000000, 0);

const [meta, buf] = await Promise.all([
  fetch('arm.json').then(r => r.json()),
  fetch('arm.bin').then(r => r.arrayBuffer()),
]);
const S = meta.s;

const scene = new THREE.Scene();
scene.fog = new THREE.Fog(0x0a0a0a, 11, 30);
const cam = new THREE.PerspectiveCamera(28, 1.6, 0.1, 80);

// Light: warm key, hard red rim from behind, cool fill. The rim is what lifts the black servos off the page.
scene.add(new THREE.HemisphereLight(0xdfe6ff, 0x1a0a0a, 0.9));
const key = new THREE.DirectionalLight(0xfff1e6, 2.6); key.position.set(5, 8, 6); scene.add(key);
const rimL = new THREE.DirectionalLight(0xff3a2a, 3.2); rimL.position.set(-6, 3, -6); scene.add(rimL);
const fill = new THREE.DirectionalLight(0x9db4ff, 0.9); fill.position.set(-5, 2, 5); scene.add(fill);

// Fresnel rim added to the standard shader so silhouettes glow.
function rimmed(mat, color, power, amt) {
  mat.onBeforeCompile = sh => {
    sh.uniforms.rimC = { value: new THREE.Color(color) };
    sh.fragmentShader = sh.fragmentShader
      .replace('#include <common>', '#include <common>\nuniform vec3 rimC;')
      .replace('#include <opaque_fragment>', `float rimF = pow(1.0 - clamp(dot(normalize(normal), normalize(vViewPosition)), 0.0, 1.0), ${power.toFixed(1)});
        outgoingLight += rimC * rimF * ${amt.toFixed(2)};
        #include <opaque_fragment>`);
  };
  return mat;
}
const redMat = rimmed(new THREE.MeshStandardMaterial({ color: RED, roughness: 0.48, flatShading: true }), 0xff7a5a, 2.5, 0.55);
const blkMat = rimmed(new THREE.MeshStandardMaterial({ color: 0x1c1c1c, roughness: 0.45, flatShading: true }), 0xbfc8d8, 2.2, 0.7);
const redEdge = new THREE.LineBasicMaterial({ color: 0x5a0b08 });
const blkEdge = new THREE.LineBasicMaterial({ color: 0x6f6f6f });

const spin = new THREE.Group(); scene.add(spin);        // turntable
const rig = new THREE.Group(); spin.add(rig);            // parts, offset so the base centre sits on the spin axis
const parts = [];
meta.p.forEach(p => {
  const v = new Int16Array(buf, p.vo, p.nv * 3);
  const pos = new Float32Array(p.nv * 3);
  for (let a = 0; a < p.nv; a++) for (let b = 0; b < 3; b++) pos[a * 3 + b] = v[a * 3 + b] / 32767 * p.h[b] + p.c[b];
  const g = new THREE.BufferGeometry();
  g.setAttribute('position', new THREE.BufferAttribute(pos, 3));
  g.setIndex(new THREE.BufferAttribute(new Uint16Array(buf, p.io, p.nt * 3), 1));
  const black = BLACK_IDS.has(p.i) || Math.max(...p.size) < 25;
  const grp = new THREE.Group();
  grp.add(new THREE.Mesh(g, black ? blkMat : redMat), new THREE.LineSegments(new THREE.EdgesGeometry(g, 32), black ? blkEdge : redEdge));
  rig.add(grp);
  parts.push({ id: p.i, grp, big: !!DISP[p.i], c: new THREE.Vector3(...p.ctr).multiplyScalar(S), d: new THREE.Vector3(), parent: null, extra: new THREE.Vector3() });
});
const base = parts.find(q => q.id === 10);
const pivot = new THREE.Vector3(base.c.x, 0, base.c.z);
rig.position.set(-pivot.x, 0, -pivot.z);

const bigs = parts.filter(p => p.big);
bigs.forEach(p => p.d.fromArray(DISP[p.id]).multiplyScalar(S));
parts.filter(p => !p.big).forEach(p => {
  let best = null, bd = 1e9;
  bigs.forEach(b => { const d = b.c.distanceTo(p.c); if (d < bd) { bd = d; best = b; } });
  p.parent = best;
  p.extra.copy(p.c).sub(best.c).normalize().multiplyScalar(0.55);
});
const ys = parts.map(p => (p.big ? p : p.parent).c.y), y0 = Math.min(...ys), y1 = Math.max(...ys);
parts.forEach(p => { p.delay = 0.3 * ((p.big ? p : p.parent).c.y - y0) / (y1 - y0); });
parts.forEach(p => { p.pi = p.big ? -1 : parts.indexOf(p.parent); });

// Floor: polar grid that fades into the fog, plus a hard red ring where the base sits.
(function floor() {
  const pts = [], R = 9, seg = 96;
  for (let r = 1; r <= R; r++) for (let i = 0; i < seg; i++) {
    const a0 = i / seg * Math.PI * 2, a1 = (i + 1) / seg * Math.PI * 2;
    pts.push(Math.cos(a0) * r, 0, Math.sin(a0) * r, Math.cos(a1) * r, 0, Math.sin(a1) * r);
  }
  for (let i = 0; i < 36; i++) { const a = i / 36 * Math.PI * 2; pts.push(0, 0, 0, Math.cos(a) * R, 0, Math.sin(a) * R); }
  const g = new THREE.BufferGeometry(); g.setAttribute('position', new THREE.Float32BufferAttribute(pts, 3));
  const f = new THREE.LineSegments(g, new THREE.LineBasicMaterial({ color: 0x4a4a4a, transparent: true, opacity: 0.55 }));
  f.position.y = -0.02; scene.add(f);
  const ring = []; for (let i = 0; i < 128; i++) { const a0 = i / 128 * Math.PI * 2, a1 = (i + 1) / 128 * Math.PI * 2; ring.push(Math.cos(a0) * 1.6, 0, Math.sin(a0) * 1.6, Math.cos(a1) * 1.6, 0, Math.sin(a1) * 1.6); }
  const rg = new THREE.BufferGeometry(); rg.setAttribute('position', new THREE.Float32BufferAttribute(ring, 3));
  const rr = new THREE.LineSegments(rg, new THREE.LineBasicMaterial({ color: RED })); rr.position.y = -0.01; scene.add(rr);
})();

// Centre axis, dashed, like a CAD centreline.
const axisGeo = new THREE.BufferGeometry().setFromPoints([new THREE.Vector3(0, -0.2, 0), new THREE.Vector3(0, 9, 0)]);
const axis = new THREE.Line(axisGeo, new THREE.LineDashedMaterial({ color: 0xbdbdbd, dashSize: 0.12, gapSize: 0.1, transparent: true, opacity: 0 }));
axis.computeLineDistances(); scene.add(axis);

// Dust: a few drifting square-ish motes for depth.
const dustN = 160, dustPos = new Float32Array(dustN * 3), dustSeed = [];
for (let i = 0; i < dustN; i++) { dustPos[i * 3] = (Math.random() - 0.5) * 16; dustPos[i * 3 + 1] = Math.random() * 9; dustPos[i * 3 + 2] = (Math.random() - 0.5) * 16; dustSeed.push(Math.random() * 6.28); }
const dustGeo = new THREE.BufferGeometry(); dustGeo.setAttribute('position', new THREE.BufferAttribute(dustPos, 3));
const dust = new THREE.Points(dustGeo, new THREE.PointsMaterial({ color: 0xff6a55, size: 0.045, transparent: true, opacity: 0.55, depthWrite: false })); scene.add(dust);

// Callout labels
const tags = Object.keys(TAGS).map(id => {
  const el = document.createElement('div'); el.className = 'arm-tag'; el.textContent = TAGS[id]; tagBox.appendChild(el);
  return { el, part: parts.find(q => q.id === +id) };
});

let W = 1, H = 1, dpr = 1;
function size() {
  W = innerWidth; H = innerHeight; dpr = Math.min(devicePixelRatio || 1, 1.75);
  renderer.setPixelRatio(dpr); renderer.setSize(W, H, false);
  cam.aspect = W / H; cam.updateProjectionMatrix();
}
size(); addEventListener('resize', size);

let mx = 0, my = 0, sx = 0, sy = 0;
addEventListener('pointermove', e => { if (e.pointerType !== 'touch') { mx = e.clientX / innerWidth - 0.5; my = e.clientY / innerHeight - 0.5; } }, { passive: true });

const look = new THREE.Vector3(), tmp = new THREE.Vector3();
const t0 = performance.now();
let last = t0, yaw = 0.5, shownN = -1;

function frame(now) {
  requestAnimationFrame(frame);
  const dt = Math.min(0.05, (now - last) / 1000); last = now;
  if (view.hidden || document.hidden) return;
  const vh = innerHeight, sc = scrollY;
  const fade = 1 - clamp01((sc - vh * 0.95) / (vh * 0.45));
  bg.style.visibility = fade <= 0.01 ? 'hidden' : 'visible';
  if (fade <= 0.01) return;
  bg.style.opacity = fade.toFixed(3);

  const intro = still ? 0 : 1 - ease(clamp01((now - t0 - 500) / 2600));       // starts pulled apart, snaps together
  const p = Math.max(clamp01(sc / (vh * 0.9)), 0.55 * intro);
  const copy = 1 - clamp01((p - 0.12) / 0.45);
  view.style.setProperty('--copy', copy.toFixed(3)); view.classList.toggle('apart', copy < 0.3);
  const e = ease(p);

  const tp = parts.map(q => ease(clamp01((p * 1.3 - q.delay) / 0.7)));
  parts.forEach((q, n) => {
    if (q.big) q.grp.position.copy(q.d).multiplyScalar(tp[n]);
    else q.grp.position.copy(q.parent.d).multiplyScalar(tp[q.pi]).addScaledVector(q.extra, ease(clamp01((p - 0.05) / 0.6)));
  });
  axis.material.opacity = 0.45 * clamp01(p * 3);

  if (!still) yaw += dt * lerp(0.28, 0.5, e);
  sx += (mx - sx) * 0.05; sy += (my - sy) * 0.05;
  spin.rotation.y = yaw + e * 1.1;

  const ce = ease(clamp01(p * 1.5));   // camera leads the parts so nothing clips
  const el = lerp(0.2, 0.3, ce) + sy * 0.1, az = sx * 0.25;
  const R = lerp(9, 17, ce) * (W < 900 ? 1.25 : 1);
  look.set(0, lerp(1.25, 3.7, ce), 0);
  cam.position.set(R * Math.cos(el) * Math.sin(az), look.y + R * Math.sin(el), R * Math.cos(el) * Math.cos(az));
  cam.lookAt(look);
  if (W >= 900) cam.setViewOffset(W, H, -W * 0.19 * (1 - e), 0, W, H); else cam.setViewOffset(W, H, 0, H * 0.08, W, H);

  const da = dustPos; for (let i = 0; i < dustN; i++) { da[i * 3 + 1] += dt * 0.12; if (da[i * 3 + 1] > 9) da[i * 3 + 1] = 0; da[i * 3] += Math.sin(now / 4000 + dustSeed[i]) * dt * 0.05; }
  dustGeo.attributes.position.needsUpdate = true;

  renderer.render(scene, cam);

  // HUD + callouts
  const n = Math.round(p * 100);
  if (n !== shownN) { shownN = n; hudNum.textContent = 'EXPLODE ' + String(n).padStart(3, '0') + '%'; hudBar.style.width = n + '%'; }
  const showTags = W >= 900 && p > 0.8;
  tags.forEach(t => {
    if (!showTags) { t.el.style.opacity = 0; return; }
    tmp.copy(t.part.c); t.part.grp.localToWorld(tmp);
    tmp.project(cam);
    t.el.style.opacity = ((p - 0.8) / 0.2).toFixed(2);
    t.el.style.transform = `translate(${((tmp.x + 1) / 2 * W).toFixed(1)}px, ${((1 - tmp.y) / 2 * H).toFixed(1)}px)`;
  });
}
requestAnimationFrame(frame);
bg.classList.add('live');
