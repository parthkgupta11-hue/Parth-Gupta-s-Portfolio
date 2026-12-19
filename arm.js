// Hero background: four of my CAD models as one scroll-driven 3D world.
// Each model assembles out of scattered parts, turns on a turntable, pulls itself apart (screws first),
// then flies past the camera as the next one assembles. After the last, the page itself takes over.
import * as THREE from './vendor/three.module.min.js';

const bg = document.querySelector('.arm-bg');
const canvas = bg.querySelector('canvas');
const hudName = bg.querySelector('.arm-hud-l');
const hudBar = bg.querySelector('.arm-hud-bar i');
const hudNum = bg.querySelector('.arm-hud-n');
const view = bg.closest('.view');
const chaps = [...document.querySelectorAll('.chap')];
const still = matchMedia('(prefers-reduced-motion: reduce)').matches;
const small = () => innerWidth < 900;

// Chapters. el = camera elevation (radians); az = resting azimuth.
const DEFS = [
  { id: 'arm', file: 'arm', name: 'Robotic arm', el: 0.2, hold: 0.45, glow: [232, 32, 26] },
  { id: 'manu', file: 'manu', name: 'Manufacturing prototype', el: 0.34, hold: 0.3, glow: [226, 150, 40] },
  { id: 'fire', file: 'fire', name: 'RC firetruck', el: 0.5, hold: 0.3, glow: [40, 130, 255] },
];
// Split screen: all three models share one timeline, side by side. They hold assembled, explode together (slightly staggered
// left to right) and reassemble.
const HOLD = 0.75, E = 1.1, REST = 0.35, STAG = 0;
const total = HOLD + E + REST + STAG * (DEFS.length - 1);
document.documentElement.style.setProperty('--run', total.toFixed(2));

const ease = t => t * t * (3 - 2 * t);
const clamp01 = v => Math.min(1, Math.max(0, v));
const lerp = (a, b, t) => a + (b - a) * t;

const renderer = new THREE.WebGLRenderer({ canvas, antialias: true, alpha: true, powerPreference: 'high-performance' });
renderer.setClearColor(0x000000, 0); renderer.autoClear = false;
const scene = new THREE.Scene();
scene.fog = new THREE.Fog(0x0a0a0a, 14, 34);
const cam = new THREE.PerspectiveCamera(28, 1.6, 0.1, 90);

scene.add(new THREE.HemisphereLight(0xdfe6ff, 0x1a0a0a, 0.9));
const key = new THREE.DirectionalLight(0xfff1e6, 2.6); key.position.set(5, 8, 6); scene.add(key);
const rimL = new THREE.DirectionalLight(0xff3a2a, 3.2); rimL.position.set(-6, 3, -6); scene.add(rimL);
const fill = new THREE.DirectionalLight(0x9db4ff, 0.9); fill.position.set(-5, 2, 5); scene.add(fill);

// Fresnel rim: warm on red parts, cool on dark ones, so silhouettes read on a black page.
function rimmed(mat) {
  mat.onBeforeCompile = sh => {
    sh.fragmentShader = sh.fragmentShader.replace('#include <opaque_fragment>', `
      float rimF = pow(1.0 - clamp(dot(normalize(normal), normalize(vViewPosition)), 0.0, 1.0), 2.4);
      #ifdef USE_COLOR
        vec3 rimC = mix(vec3(0.72, 0.78, 0.92), vec3(1.0, 0.45, 0.33), step(0.12, vColor.r - vColor.b));
      #else
        vec3 rimC = vec3(0.7, 0.8, 0.95);
      #endif
      #ifdef USE_COLOR
        rimF *= mix(0.2, 1.0, smoothstep(0.02, 0.25, dot(vColor.rgb, vec3(0.3, 0.59, 0.11))));
      #endif
      outgoingLight += rimC * rimF * 0.6;
      #include <opaque_fragment>`);
  };
  return mat;
}
const matSolid = rimmed(new THREE.MeshStandardMaterial({ vertexColors: true, roughness: 0.48, flatShading: true }));
// wood: procedural plywood grain (bands along the length, warped by noise) on top of the tan vertex colour
const matWood = rimmed(new THREE.MeshStandardMaterial({ vertexColors: true, roughness: 0.78, flatShading: true }));
{ const rim = matWood.onBeforeCompile;
  matWood.onBeforeCompile = sh => {
    rim(sh);
    sh.vertexShader = sh.vertexShader.replace('#include <common>', `#include <common>
varying vec3 vWp;`).replace('#include <begin_vertex>', `#include <begin_vertex>
vWp = position;`);
    sh.fragmentShader = sh.fragmentShader.replace('#include <common>', `#include <common>
      varying vec3 vWp;
      float h31(vec3 p) { p = fract(p * 0.3183099 + 0.1); p *= 17.0; return fract(p.x * p.y * p.z * (p.x + p.y + p.z)); }
      float vn(vec3 x) { vec3 i = floor(x), f = fract(x); f = f * f * (3.0 - 2.0 * f);
        return mix(mix(mix(h31(i), h31(i + vec3(1,0,0)), f.x), mix(h31(i + vec3(0,1,0)), h31(i + vec3(1,1,0)), f.x), f.y),
                   mix(mix(h31(i + vec3(0,0,1)), h31(i + vec3(1,0,1)), f.x), mix(h31(i + vec3(0,1,1)), h31(i + vec3(1,1,1)), f.x), f.y), f.z); }`)
      .replace('#include <color_fragment>', `#include <color_fragment>
      { vec3 q = vWp * vec3(2.2, 60.0, 2.2);
        float n = vn(q) * 0.65 + vn(q * vec3(2.3, 2.1, 2.3) + 7.0) * 0.35;
        float ring = 0.5 + 0.5 * sin(vWp.y * 150.0 + n * 7.0 + (vWp.x + vWp.z) * 3.0);
        float pores = vn(vWp * vec3(40.0, 260.0, 40.0));
        diffuseColor.rgb *= 0.74 + 0.26 * ring - 0.10 * pores + 0.06; }`);
  }; }
const matGlass = new THREE.MeshStandardMaterial({ color: 0xaab8c8, roughness: 0.1, transparent: true, opacity: 0.16, depthWrite: false, flatShading: true });
const edgeMat = new THREE.LineBasicMaterial({ color: 0x3a3a3a });
const edgeGlass = new THREE.LineBasicMaterial({ color: 0x9fb0c0, transparent: true, opacity: 0.55 });
const texLoader = new THREE.TextureLoader();

// Stage: polar floor grid, red ring, dashed axis, dust.
let dustMat;
function makeStage() {
  const stage = new THREE.Group(); let gridMat, ringMat;
  const pts = [], R = 10, seg = 96;
  for (let r = 1; r <= R; r++) for (let i = 0; i < seg; i++) {
    const a0 = i / seg * Math.PI * 2, a1 = (i + 1) / seg * Math.PI * 2;
    pts.push(Math.cos(a0) * r, 0, Math.sin(a0) * r, Math.cos(a1) * r, 0, Math.sin(a1) * r);
  }
  for (let i = 0; i < 36; i++) { const a = i / 36 * Math.PI * 2; pts.push(0, 0, 0, Math.cos(a) * R, 0, Math.sin(a) * R); }
  const g = new THREE.BufferGeometry(); g.setAttribute('position', new THREE.Float32BufferAttribute(pts, 3));
  gridMat = new THREE.LineBasicMaterial({ color: 0x4a4a4a, transparent: true, opacity: 0.2 }); stage.add(new THREE.LineSegments(g, gridMat));
  const ring = []; for (let i = 0; i < 128; i++) { const a0 = i / 128 * Math.PI * 2, a1 = (i + 1) / 128 * Math.PI * 2; ring.push(Math.cos(a0) * 1.7, 0.01, Math.sin(a0) * 1.7, Math.cos(a1) * 1.7, 0.01, Math.sin(a1) * 1.7); }
  const rg = new THREE.BufferGeometry(); rg.setAttribute('position', new THREE.Float32BufferAttribute(ring, 3));
  ringMat = new THREE.LineBasicMaterial({ color: 0xe8201a }); stage.add(new THREE.LineSegments(rg, ringMat));
  scene.add(stage); return { stage, gridMat, ringMat };
}
const stages = DEFS.map(makeStage), cams = DEFS.map(() => new THREE.PerspectiveCamera(28, 1, 0.1, 90));
const axis = new THREE.Line(new THREE.BufferGeometry().setFromPoints([new THREE.Vector3(0, -3, 0), new THREE.Vector3(0, 12, 0)]), new THREE.LineDashedMaterial({ color: 0xbdbdbd, dashSize: 0.12, gapSize: 0.1, transparent: true, opacity: 0 }));
axis.computeLineDistances();
const dustN = 220, dustPos = new Float32Array(dustN * 3), dustSeed = [];
for (let i = 0; i < dustN; i++) { dustPos[i * 3] = (Math.random() - 0.5) * 18; dustPos[i * 3 + 1] = Math.random() * 12 - 2; dustPos[i * 3 + 2] = (Math.random() - 0.5) * 18; dustSeed.push(Math.random() * 6.28); }
const dustGeo = new THREE.BufferGeometry(); dustGeo.setAttribute('position', new THREE.BufferAttribute(dustPos, 3));
dustMat = new THREE.PointsMaterial({ color: 0xd0d8e8, size: 0.11, transparent: true, opacity: 0.8, depthWrite: false, fog: false }); const dustPts = new THREE.Points(dustGeo, dustMat); scene.add(dustPts);

// ---------- models ----------
const models = DEFS.map(d => ({ def: d, ready: false }));
function seeded(i) { const x = Math.sin(i * 127.1 + 311.7) * 43758.5453; return x - Math.floor(x); }

async function loadModel(M) {
  const [meta, buf] = await Promise.all([fetch(M.def.file + '.json').then(r => r.json()), fetch(M.def.file + '.bin').then(r => r.arrayBuffer())]);
  M.meta = meta;
  M.spin = new THREE.Group(); M.rig = new THREE.Group(); M.spin.add(M.rig); scene.add(M.spin);
  M.parts = [];
  meta.parts.forEach((p, i) => {
    const grp = new THREE.Group();
    const part = { grp, big: !!p.big, o: typeof p.o === 'number' ? Math.min(0.6, Math.max(0, p.o)) : -1, dm: Array.isArray(p.dm) && p.dm.length > 1 ? p.dm.map(w => w.map(Number)) : null, m: new THREE.Vector3(...p.m), d: new THREE.Vector3(...(p.d || [0, 0, 0])), x: new THREE.Vector3(...(p.x || [0, 0, 0])), pi: p.p === undefined ? -1 : p.p, glass: !!p.g };
    let lo, hi;
    if (p.bd) {                                           // flat PCB: box + textured faces
      const b = p.bd, w = b.x1 - b.x0, dd = b.z1 - b.z0, t = b.y1 - b.y0;
      const body = new THREE.Mesh(new THREE.BoxGeometry(w, t * 0.98, dd), new THREE.MeshStandardMaterial({ color: 0x0d3821, roughness: 0.6 }));
      body.position.set((b.x0 + b.x1) / 2, (b.y0 + b.y1) / 2, (b.z0 + b.z1) / 2); grp.add(body);
      [['top', b.tex, 1], ['bot', b.bot, -1]].forEach(([k, file, s]) => {
        const g = new THREE.PlaneGeometry(w, dd); g.rotateX(-Math.PI / 2 * s);
        const tex = texLoader.load(file); tex.colorSpace = THREE.SRGBColorSpace; tex.anisotropy = 4;
        const mt = new THREE.MeshStandardMaterial({ map: tex, roughness: 0.55 });
        const pl = new THREE.Mesh(g, mt);
        pl.position.set((b.x0 + b.x1) / 2, s > 0 ? b.y1 + 0.002 : b.y0 - 0.002, (b.z0 + b.z1) / 2);
        if (s < 0) { pl.scale.x = -1; pl.material.side = THREE.DoubleSide; }
        grp.add(pl);
      });
      lo = [b.x0, b.y0, b.z0]; hi = [b.x1, b.y1, b.z1];
    } else {
      const v = new Int16Array(buf, p.vo, p.nv * 3), cc = new Uint8Array(buf, p.co, p.nv * 3);
      const pos = new Float32Array(p.nv * 3), col = new Float32Array(p.nv * 3);
      for (let a = 0; a < p.nv; a++) for (let b = 0; b < 3; b++) { pos[a * 3 + b] = v[a * 3 + b] / 32767 * p.h[b] + p.c[b]; }
      const c3 = new THREE.Color();
      for (let a = 0; a < p.nv; a++) { c3.setRGB(cc[a * 3] / 255, cc[a * 3 + 1] / 255, cc[a * 3 + 2] / 255, THREE.SRGBColorSpace); col[a * 3] = c3.r; col[a * 3 + 1] = c3.g; col[a * 3 + 2] = c3.b; }
      const g = new THREE.BufferGeometry();
      g.setAttribute('position', new THREE.BufferAttribute(pos, 3)); g.setAttribute('color', new THREE.BufferAttribute(col, 3));
      g.setIndex(new THREE.BufferAttribute(new Uint16Array(buf, p.io, p.nt * 3), 1));
      grp.add(new THREE.Mesh(g, part.glass ? matGlass : (p.w ? matWood : matSolid)));
      if (part.big || part.glass) grp.add(new THREE.LineSegments(new THREE.EdgesGeometry(g, 32), part.glass ? edgeGlass : edgeMat));
      lo = [p.c[0] - p.h[0], p.c[1] - p.h[1], p.c[2] - p.h[2]]; hi = [p.c[0] + p.h[0], p.c[1] + p.h[1], p.c[2] + p.h[2]];
    }
    part.lo = new THREE.Vector3(...lo); part.hi = new THREE.Vector3(...hi);
    // scatter vector for arriving: random direction, bigger for bigger parts' distance from centre
    const r1 = seeded(i * 3 + 1) - 0.5, r2 = seeded(i * 3 + 2) - 0.5, r3 = seeded(i * 3 + 3) - 0.5;
    part.sc = new THREE.Vector3(r1 * 14, r2 * 10, r3 * 12);
    M.rig.add(grp); M.parts.push(part);
  });
  // timing: lower parts leave first; hardware (small) rides with its parent but pops out earlier
  const base = p => (p.pi >= 0 ? M.parts[p.pi] : p);
  const ys = M.parts.map(p => base(p).m.y), y0 = Math.min(...ys), y1 = Math.max(...ys);
  M.parts.forEach(p => { p.delay = 0.12 + 0.28 * ((base(p).m.y - y0) / Math.max(1e-6, y1 - y0)); p.rd = seeded(p.m.x * 91 + p.m.z * 17 + p.m.y * 5); });
  // framing: assembled and exploded extents; the rig is centred on the bounding-box centre so every model sits mid-screen
  const bb0 = new THREE.Box3(), bb1 = new THREE.Box3(), tmp = new THREE.Box3();
  const disps = M.parts.map(p => { const base = p.pi >= 0 ? M.parts[p.pi] : p; const a = [(p.pi >= 0 ? base.d.clone().add(p.x) : p.d.clone())];
    if (base.dm) base.dm.forEach(w => a.push(new THREE.Vector3(w[1], w[2], w[3]).add(p.pi >= 0 ? p.x : new THREE.Vector3()))); return a; });
  M.parts.forEach((p, i) => { bb0.union(tmp.set(p.lo, p.hi)); disps[i].forEach(dv => bb1.union(tmp.set(p.lo.clone().add(dv), p.hi.clone().add(dv)))); });
  const c0 = bb0.getCenter(new THREE.Vector3()), c1 = bb1.getCenter(new THREE.Vector3());
  const rad = (bb, c) => Math.max(...[bb.min.x, bb.max.x].flatMap(x => [bb.min.z, bb.max.z].map(z => Math.hypot(x - c.x, z - c.z))));
  M.c0 = c0; M.c1 = c1;
  M.fit = { y0: [bb0.min.y, bb0.max.y], y1: [bb1.min.y, bb1.max.y], r0: rad(bb0, c0), r1: rad(bb1, c1) };
  M.spin.visible = false;
  M.ready = true;
}

function distFor(h, r, fillV, fillH, asp) {   // distance so height h and half-width r fit
  const vh = 2 * Math.tan(THREE.MathUtils.degToRad(14));
  return Math.max(h / (vh * fillV), (2 * r) / (vh * asp * fillH));
}

// Themed backdrops (CSS layers, one per model) crossfade with the palette sweep.
const uni = bg.querySelector('.bgx-all');
const bgLayers = [...bg.querySelectorAll('.bgx')];
let bgKey = '';
function themeBg(pa, pe) {
  const key = pa + ':' + pe.toFixed(2); if (key === bgKey) return; bgKey = key;
  bgLayers.forEach((el, k) => {
    const w = k === pa ? (pa ? pe : 1) : (k === pa - 1 ? 1 - pe : 0);
    el.style.opacity = w.toFixed(3); el.style.visibility = w > 0.003 ? 'visible' : 'hidden';
  });
}

// ---------- state ----------
let W = 1, H = 1;
function size() {
  W = innerWidth; H = innerHeight;
  renderer.setPixelRatio(Math.min(devicePixelRatio || 1, small() ? 1.5 : 1.75)); renderer.setSize(W, H, false);
  cam.aspect = W / H; cam.updateProjectionMatrix();
}
size(); addEventListener('resize', size);
let mx = 0, my = 0, sx = 0, sy = 0;
addEventListener('pointermove', e => { if (e.pointerType !== 'touch') { mx = e.clientX / innerWidth - 0.5; my = e.clientY / innerHeight - 0.5; } }, { passive: true });

let paused = false;   // idle spin is always on

// Auto-scroll is always on: it glides through the story (about 40 s). Any wheel, touch or key press takes over,
// and it picks up again after a few idle seconds, until the story ends.
let auto = false, ap = 0, resume = 0, sp = 0;
const arm = () => { if (!still && scrollY / innerHeight < total + 0.05) { ap = scrollY; auto = true; } };
['wheel', 'touchstart', 'keydown', 'pointerdown'].forEach(ev => addEventListener(ev, () => { auto = false; clearTimeout(resume); resume = setTimeout(arm, 5000); }, { passive: true }));
setTimeout(arm, 3500);

const look = new THREE.Vector3(), tmpV = new THREE.Vector3();
const t0 = performance.now();
const theme = DEFS[0].glow.slice(); let glowKey = '';
let last = t0, yaw = 0.6, Ss = 0, shown = '';

// explode amount of model k at scroll S (0 -> 1 -> 0)
const easeOut = t => 1 - Math.pow(1 - t, 3);
function eOf(k, S) { const t = clamp01((S - k * STAG - HOLD) / E); return ease(clamp01(Math.min(t, 1 - t) * 2.6)); }
// panel rectangle in CSS px, GL origin bottom-left: three columns on desktop, three rows on phones
function panel(k) {
  const n = DEFS.length;
  if (!small()) { const x0 = Math.round(k * W / n), x1 = Math.round((k + 1) * W / n); return { x: x0, y: 0, w: x1 - x0, h: H }; }
  const y0 = Math.round(k * H / n), y1 = Math.round((k + 1) * H / n); return { x: 0, y: H - y1, w: W, h: y1 - y0 };
}

// explode offset of a part at (eased) progress t: waypoints if the part has them, else a straight line along its vector
const wp = new THREE.Vector3();
function offsetOf(q, t, out) {
  const w = q.dm;
  if (!w) return out.copy(q.d).multiplyScalar(t);
  if (t <= w[0][0]) return out.set(w[0][1], w[0][2], w[0][3]).multiplyScalar(t / Math.max(1e-6, w[0][0]));
  for (let i = 1; i < w.length; i++) if (t <= w[i][0]) {
    const f = (t - w[i - 1][0]) / Math.max(1e-6, w[i][0] - w[i - 1][0]);
    return out.set(lerp(w[i - 1][1], w[i][1], f), lerp(w[i - 1][2], w[i][2], f), lerp(w[i - 1][3], w[i][3], f));
  }
  const l = w[w.length - 1]; return out.set(l[1], l[2], l[3]);
}
// part progress: own start delay o (0..0.6) if the data gives one, otherwise the built-in height-ordered stagger
const prog = (q, p) => q.o >= 0 ? ease(clamp01((p - q.o) / (1 - q.o))) : ease(clamp01((p * 1.35 - q.delay) / 0.65));

function pose(M, e, spin, k) {
  const g = M.spin, p = clamp01(e);
  M.parts.forEach(q => {
    const pos = q.grp.position;
    if (q.pi < 0) offsetOf(q, prog(q, p), pos);
    else {
      const par = M.parts[q.pi];
      offsetOf(par, prog(par, p), pos).addScaledVector(q.x, ease(clamp01((p - (q.o >= 0 ? q.o : 0.02)) / 0.4)));   // screws and horns leave first
    }
  });
  const c = tmpV.lerpVectors(M.c0, M.c1, ease(p));
  M.rig.position.set(-c.x, 0, -c.z);
  g.rotation.y = yaw + k * 0.9 + spin;
}

function frame(now) {
  requestAnimationFrame(frame);
  const dt = Math.min(0.05, (now - last) / 1000); last = now;
  if (view.hidden || document.hidden) return;
  const vh = innerHeight;
  if (auto) {
    if (scrollY / vh >= total + 0.05) auto = false;
    else {
      if (Math.abs(ap - scrollY) > 3) ap = scrollY;
      sp += (0.28 - sp) * Math.min(1, dt * 1.5);                         // ease in to cruising speed
      ap += vh * sp * dt * (still ? 2 : 1); scrollTo({ top: ap, behavior: 'instant' });
    }
  } else sp = 0;
  const S = auto ? ap / vh : scrollY / vh;          // while gliding, use the exact float position (the page scroll is rounded to whole pixels)
  const fade = 1 - clamp01((S - total) / 0.4);
  bg.style.visibility = fade <= 0.01 ? 'hidden' : 'visible';
  if (fade <= 0.01) return;
  bg.style.opacity = fade.toFixed(3);

  Ss += (S - Ss) * (1 - Math.exp(-dt * 10));                                // scrub smoothing
  const intro = still ? 0 : 1 - ease(clamp01((now - t0 - 400) / 2400));
  if (!still && !paused) yaw += dt * 0.32;
  sx += (mx - sx) * 0.05; sy += (my - sy) * 0.05;

  const da = dustPos; for (let i = 0; i < dustN; i++) { da[i * 3 + 1] += dt * 0.12; if (da[i * 3 + 1] > 10) da[i * 3 + 1] = -3; da[i * 3] += Math.sin(now / 4000 + dustSeed[i]) * dt * 0.05; }
  dustGeo.attributes.position.needsUpdate = true;
  const reveal = still ? 1 : ease(clamp01((Ss - 0.08) / 0.4));          // nothing visible on first load; the designs fade in as you scroll
  canvas.style.opacity = reveal.toFixed(3); if (uni) uni.style.opacity = reveal.toFixed(3);
  dustPts.position.set(-sx * 5, sy * 3 + Ss * 0.9, 0);                      // dust sits behind the models: it moves less / differently, giving depth
  if (uni) uni.style.transform = `translate(${(-sx * 36).toFixed(1)}px, ${(-sy * 22).toFixed(1)}px) scale(1.08)`;
  renderer.setScissorTest(true); renderer.setViewport(0, 0, W, H); renderer.setScissor(0, 0, W, H); renderer.clear();
  models.forEach((M, k) => {
    stages[k].stage.visible = false; if (M.spin) M.spin.visible = false;
  });
  models.forEach((M, k) => {
    if (!M.ready) return;
    const P = panel(k), cm = cams[k], e = eOf(k, Ss), c = DEFS[k].glow.map(v => v / 255), st = stages[k];
    M.s = e;
    if (uni) uni.style.setProperty('--g' + k, (0.09 + 0.13 * e).toFixed(3));
    M.spin.visible = true;
    st.ringMat.color.setRGB(...c); st.gridMat.color.setRGB(0.29 + c[0] * 0.12, 0.29 + c[1] * 0.12, 0.29 + c[2] * 0.12);
    rimL.color.setRGB(...c.map(v => 0.25 + v * 0.75));
    cm.aspect = P.w / P.h; cm.updateProjectionMatrix();
    const ce = ease(clamp01(e * 1.4)), f = M.fit, sm = small(), asp = cm.aspect;
    const R0 = distFor(f.y0[1] - f.y0[0], f.r0, sm ? 0.62 : 0.5, 0.8, asp), R1 = distFor(f.y1[1] - f.y1[0], f.r1, sm ? 0.8 : 0.72, 0.9, asp);
    const R = lerp(R0, R1, ce);
    look.set(0, lerp((f.y0[0] + f.y0[1]) / 2, (f.y1[0] + f.y1[1]) / 2, ce), 0);
    const el = lerp(DEFS[k].el, DEFS[k].el + 0.12, ce) + sy * 0.3, az = sx * 0.7 + Math.sin(Ss * 1.3 + k) * 0.06;   // mouse / scroll parallax
    scene.fog.near = R + 4; scene.fog.far = R + 26;
    cm.position.set(R * Math.cos(el) * Math.sin(az), look.y + R * Math.sin(el), R * Math.cos(el) * Math.cos(az));
    cm.lookAt(look);
    pose(M, e, ease(clamp01((Ss - HOLD) / E)) * Math.PI * 2, k);   // one full turn in the same direction through the whole explode-and-reassemble
    st.stage.position.y = M.meta.fl;
    renderer.setViewport(P.x, P.y, P.w, P.h); renderer.setScissor(P.x, P.y, P.w, P.h);
    renderer.render(scene, cm);
    st.stage.visible = false; M.spin.visible = false;
  });

  // hero copy fades as the arm comes apart; chapter captions follow each model
  view.style.setProperty('--copy', (1 - clamp01((Ss - 0.12) / 0.35)).toFixed(3));
  view.classList.toggle('apart', Ss > 0.3);
}

// load the first model, show it, then fetch the rest in the background
await loadModel(models[0]);
bg.classList.add('live');
requestAnimationFrame(frame);
// Other models load on demand: the next one as soon as the current one is on screen, never all at once.
const loading = new Set();
function want(k) { const M = models[k]; if (!M || M.ready || loading.has(k)) return; loading.add(k); loadModel(M).catch(() => {}); }
setTimeout(() => { want(1); want(2); }, 400);
