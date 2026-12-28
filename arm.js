// Take-apart 3D viewers. Each <figure class="mv" data-model="..."> on the page becomes one: my real CAD, drawn as lines,
// then filled in. A button takes it apart, dragging turns it, and you can zoom and move around freely. With data-set="a,b,c"
// and .mv-tabs, one viewer switches between several models. Nothing is drawn unless something is moving.
import * as THREE from './vendor/three.module.min.js';

const VERSION = '5';                                   // bump when a .bin/.json/texture changes, so browsers never mix old and new files
const reduced = matchMedia('(prefers-reduced-motion: reduce)'), touch = matchMedia('(pointer: coarse)');
const MODELS = { fire: { yaw: -0.62, el: 0.36 }, arm: { yaw: 0.6, el: 0.22 }, manu: { yaw: 0.5, el: 0.5 }, hand: { yaw: 0.75, el: 0.5 } };   // resting view, radians
const MAX_ZOOM = 10;

const clamp01 = v => Math.min(1, Math.max(0, v));
const lerp = (a, b, t) => a + (b - a) * t;
const ease = t => t * t * (3 - 2 * t);
const easeOut = t => 1 - Math.pow(1 - t, 4);

// ---------- materials ----------
// Fresnel rim: warm on red parts, cool on dark ones, so silhouettes read on a black page.
function rimmed(mat) {
  mat.onBeforeCompile = sh => {
    sh.fragmentShader = sh.fragmentShader.replace('#include <opaque_fragment>', `
      float rimF = pow(1.0 - clamp(dot(normalize(normal), normalize(vViewPosition)), 0.0, 1.0), 2.4);
      vec3 rimC = mix(vec3(0.72, 0.78, 0.92), vec3(1.0, 0.45, 0.33), step(0.12, vColor.r - vColor.b));
      rimF *= mix(0.35, 1.0, smoothstep(0.02, 0.25, dot(vColor.rgb, vec3(0.3, 0.59, 0.11))));
      outgoingLight += rimC * rimF * 0.5;
      #include <opaque_fragment>`);
  };
  return mat;
}
// Wood: procedural plywood grain (bands along the length, warped by noise) on top of the tan vertex colour.
function wooden(mat) {
  const rim = rimmed(mat).onBeforeCompile;
  mat.onBeforeCompile = sh => {
    rim(sh);
    sh.vertexShader = sh.vertexShader.replace('#include <common>', '#include <common>\nvarying vec3 vWp;').replace('#include <begin_vertex>', '#include <begin_vertex>\nvWp = position;');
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
  };
  mat.customProgramCacheKey = () => 'wood';
  return mat;
}

// ---------- model file -> parts ----------
// Each model has three clipping planes: solid parts show on one side of `fill`, pale lines on the other side (`rest`), and
// nothing shows beyond `reach`. Moving them draws a model in, fills it, or wipes it away.
const breathe = () => window.scheduler && scheduler.yield ? scheduler.yield() : new Promise(r => setTimeout(r));
async function loadModel(id, onTexture) {
  const fill = new THREE.Plane(), rest = new THREE.Plane(), reach = new THREE.Plane();
  const get = ext => fetch(`${id}.${ext}?v=${VERSION}`).then(r => { if (!r.ok) throw new Error(`${id}.${ext}: ${r.status}`); return r; });
  const [meta, buf] = await Promise.all([get('json').then(r => r.json()), get('bin').then(r => r.arrayBuffer())]);
  const base = { flatShading: true, clippingPlanes: [fill], polygonOffset: true, polygonOffsetFactor: 1, polygonOffsetUnits: 1 };
  const solid = rimmed(new THREE.MeshStandardMaterial({ ...base, vertexColors: true, roughness: 0.48 }));
  const wood = wooden(new THREE.MeshStandardMaterial({ ...base, vertexColors: true, roughness: 0.78 }));
  const glass = new THREE.MeshStandardMaterial({ ...base, color: 0xaab8c8, roughness: 0.1, transparent: true, opacity: 0.16, depthWrite: false });
  const green = new THREE.MeshStandardMaterial({ ...base, color: 0x0d3821, roughness: 0.6 });
  // Depth only: while the model is just lines, this hides the edges that are behind something.
  const depth = new THREE.MeshBasicMaterial({ colorWrite: false, clippingPlanes: [reach], polygonOffset: true, polygonOffsetFactor: 1, polygonOffsetUnits: 1 });
  const edge = new THREE.LineBasicMaterial({ color: 0x3a3a3a, clippingPlanes: [fill] }), pale = new THREE.LineBasicMaterial({ color: 0xd4d4d4, clippingPlanes: [rest, reach] });
  const loader = new THREE.TextureLoader();
  const rig = new THREE.Group(), parts = [], ghosts = [], pictures = [];    // ghosts: only drawn while some of the model is just lines
  const lines = (grp, g, angle) => { const e = new THREE.EdgesGeometry(g, angle), l = new THREE.LineSegments(e, pale); grp.add(new THREE.LineSegments(e, edge), l); ghosts.push(l); };
  const ghost = (grp, g) => { const m = new THREE.Mesh(g, depth); m.renderOrder = -1; grp.add(m); ghosts.push(m); };

  let t0 = performance.now();
  for (const p of meta.parts) {
    if (performance.now() - t0 > 8) { await breathe(); t0 = performance.now(); }    // build in short slices so the page never freezes
    const grp = new THREE.Group(); let lo, hi;
    if (p.bd) {                                        // flat PCB: box + textured faces
      const b = p.bd, w = b.x1 - b.x0, dd = b.z1 - b.z0, t = b.y1 - b.y0, cx = (b.x0 + b.x1) / 2, cz = (b.z0 + b.z1) / 2;
      const g = new THREE.BoxGeometry(w, t * 0.98, dd); g.translate(cx, (b.y0 + b.y1) / 2, cz);
      grp.add(new THREE.Mesh(g, b.col ? Object.assign(green.clone(), { color: new THREE.Color(b.col) }) : green)); lines(grp, g); ghost(grp, g);
      for (const [file, s] of [[b.tex, 1], [b.bot, -1]]) {
        const pg = new THREE.PlaneGeometry(w, dd); pg.rotateX(-Math.PI / 2 * s);
        let done; pictures.push(new Promise(r => { done = r; }));
        const tex = loader.load(`${file}?v=${VERSION}`, () => { done(); onTexture(); }, undefined, done); tex.colorSpace = THREE.SRGBColorSpace; tex.anisotropy = 8;
        const mt = new THREE.MeshStandardMaterial({ map: tex, roughness: 0.55, clippingPlanes: [fill] });
        const pl = new THREE.Mesh(pg, mt); pl.position.set(cx, s > 0 ? b.y1 + 0.002 : b.y0 - 0.002, cz);
        if (s < 0) { pl.scale.x = -1; mt.side = THREE.DoubleSide; }
        grp.add(pl);
      }
      lo = [b.x0, b.y0, b.z0]; hi = [b.x1, b.y1, b.z1];
    } else {
      const v = new Int16Array(buf, p.vo, p.nv * 3), cc = new Uint8Array(buf, p.co, p.nv * 3);
      const pos = new Float32Array(p.nv * 3), col = new Float32Array(p.nv * 3), c3 = new THREE.Color();
      for (let a = 0; a < p.nv; a++) {
        for (let k = 0; k < 3; k++) pos[a * 3 + k] = v[a * 3 + k] / 32767 * p.h[k] + p.c[k];
        c3.setRGB(cc[a * 3] / 255, cc[a * 3 + 1] / 255, cc[a * 3 + 2] / 255, THREE.SRGBColorSpace); c3.toArray(col, a * 3);
      }
      const g = new THREE.BufferGeometry();
      g.setAttribute('position', new THREE.BufferAttribute(pos, 3)); g.setAttribute('color', new THREE.BufferAttribute(col, 3));
      g.setIndex(new THREE.BufferAttribute(new Uint16Array(buf, p.io, p.nt * 3), 1));
      grp.add(new THREE.Mesh(g, p.g ? glass : p.w ? wood : solid));
      if (p.big || p.g) lines(grp, g, 32);
      if (!p.g) ghost(grp, g);
      lo = p.c.map((c, k) => c - p.h[k]); hi = p.c.map((c, k) => c + p.h[k]);
    }
    rig.add(grp);
    parts.push({
      name: p.name, grp, o: typeof p.o === 'number' ? Math.min(0.6, Math.max(0, p.o)) : -1, pi: p.p === undefined ? -1 : p.p,
      way: Array.isArray(p.dm) && p.dm.length > 1 ? p.dm.map(w => w.map(Number)) : null,
      m: new THREE.Vector3(...p.m), d: new THREE.Vector3(...(p.d || [0, 0, 0])), x: new THREE.Vector3(...(p.x || [0, 0, 0])),
      lo: new THREE.Vector3(...lo), hi: new THREE.Vector3(...hi),
    });
  }
  // without its own start time, a part leaves in height order: lower parts first
  const root = p => (p.pi >= 0 ? parts[p.pi] : p), ys = parts.map(p => root(p).m.y), y0 = Math.min(...ys), y1 = Math.max(...ys);
  parts.forEach(p => { p.delay = 0.12 + 0.28 * ((root(p).m.y - y0) / Math.max(1e-6, y1 - y0)); });

  // framing, assembled and apart
  const bb = [new THREE.Box3(), new THREE.Box3()], tmp = new THREE.Box3();
  parts.forEach(p => {
    const r = root(p), ends = r.way ? r.way.map(w => new THREE.Vector3(w[1], w[2], w[3])) : [r.d.clone()];
    bb[0].union(tmp.set(p.lo, p.hi));
    ends.forEach(e => { if (p.pi >= 0) e.add(p.x); bb[1].union(tmp.set(p.lo.clone().add(e), p.hi.clone().add(e))); });
  });
  const fit = bb.map(b => {
    const c = b.getCenter(new THREE.Vector3());
    const r = Math.max(...[b.min.x, b.max.x].flatMap(x => [b.min.z, b.max.z].map(z => Math.hypot(x - c.x, z - c.z))));
    return { c, r, h: b.max.y - b.min.y };
  });
  const spin = new THREE.Group(); spin.add(rig); spin.visible = false;
  return { meta, rig, spin, parts, ghosts, pictures, fill, rest, reach, fit, top: bb[0].max.y, bottom: bb[0].min.y };
}

// ---------- explode path ----------
const progress = (q, p) => q.o >= 0 ? ease(clamp01((p - q.o) / (1 - q.o))) : ease(clamp01((p * 1.35 - q.delay) / 0.65));
function offsetOf(q, t, out) {                         // straight line, or through the part's waypoints if it has them
  if (!q.way) return out.copy(q.d).multiplyScalar(t);
  let a = [0, 0, 0, 0];
  for (const b of q.way) {
    if (t <= b[0]) { const f = (t - a[0]) / Math.max(1e-6, b[0] - a[0]); return out.set(lerp(a[1], b[1], f), lerp(a[2], b[2], f), lerp(a[3], b[3], f)); }
    a = b;
  }
  return out.set(a[1], a[2], a[3]);
}

// Text states swap, adapted from transitions.dev (free to use on a site).
function swapText(el, text) {
  if (el.dataset.next === text || (!el.dataset.next && el.textContent === text)) return;
  el.dataset.next = text;
  if (reduced.matches) { el.textContent = text; return; }
  el.classList.add('is-exit');
  clearTimeout(el._swap);
  el._swap = setTimeout(() => {
    el.textContent = text; el.classList.remove('is-exit'); el.classList.add('is-enter-start');
    void el.offsetWidth; el.classList.remove('is-enter-start');
  }, 150);
}

// Stretchy pill: the light pill reaches for the chosen tab with its front edge, then pulls its back edge after it. It is a
// light copy of the whole row, cut to the pill's shape, so the text is always readable on both sides of the edge.
function pillTabs(bar) {
  const tabs = [...bar.querySelectorAll('button')], pill = document.createElement('div'); pill.className = 'mv-pill'; pill.setAttribute('aria-hidden', 'true');
  tabs.forEach(t => { const c = document.createElement('span'); c.textContent = t.textContent; pill.append(c); }); bar.append(pill); bar.classList.add('live');
  const on = () => tabs.find(t => t.getAttribute('aria-pressed') === 'true'); let at = tabs.indexOf(on());
  function set(jump) {
    const t = on(), i = tabs.indexOf(t); if (!t.offsetWidth) return;
    bar.dataset.to = jump ? '' : i > at ? 'right' : 'left';
    pill.style.setProperty('--l', t.offsetLeft + 'px'); pill.style.setProperty('--r', bar.clientWidth - t.offsetLeft - t.offsetWidth + 'px');
    if (!jump && i !== at && !reduced.matches && pill.animate) pill.animate({ '--v': ['4px', `${5 + Math.min(2, Math.abs(i - at)) * 2}px`, '4px'] }, { duration: 480, easing: 'ease-in-out' });
    at = i;
  }
  new MutationObserver(() => set(false)).observe(bar, { attributes: true, attributeFilter: ['aria-pressed'], subtree: true });
  new ResizeObserver(() => set(true)).observe(bar); set(true);
  bar.addEventListener('pointermove', e => {           // you can also drag the pill along
    if (!(e.buttons & 1)) return; const t = tabs.find(b => { const r = b.getBoundingClientRect(); return e.clientX >= r.left && e.clientX < r.right; }); if (t && t !== on()) t.click();
  });
}

const FOV = 28, TAN = Math.tan(THREE.MathUtils.degToRad(FOV / 2));

// ---------- one viewer ----------
// Resolves when the first picture can be drawn without a hitch, with a function that starts the animation.
// el.mvLoad goes from 0 to 1 on the way there, for the loading screen.
export async function mount(el) {
  el.mvLoad = 0.3;                                     // the code is here
  const stage = el.querySelector('.mv-stage'), btn = el.querySelector('.mv-toggle'), btnText = btn.querySelector('.t-text-swap'), note = el.querySelector('.mv-note');
  const canvas = document.createElement('canvas'); canvas.setAttribute('aria-hidden', 'true');
  const renderer = new THREE.WebGLRenderer({ canvas, antialias: true, alpha: true });   // throws without WebGL: the caller shows a still
  renderer.setClearColor(0x000000, 0); renderer.localClippingEnabled = true;
  const scene = new THREE.Scene(), cam = new THREE.PerspectiveCamera(FOV, 1, 0.1, 120); renderer.autoClear = false;
  scene.add(new THREE.HemisphereLight(0xe6ebff, 0x2a2a30, 1.25));
  for (const [c, i, ...p] of [[0xfff4ea, 2.7, 5, 8, 6], [0xcfdcff, 2.2, -6, 3, -6], [0xb4c4ff, 0.9, -5, 2, 5]]) { const l = new THREE.DirectionalLight(c, i); l.position.set(...p); scene.add(l); }

  const cache = {}, ready = {};
  const fetchModel = id => cache[id] || (cache[id] = loadModel(id, () => invalidate()).then(m => { scene.add(m.spin); return ready[id] = m; }, e => { delete cache[id]; throw e; }));
  let raf = 0, id = el.dataset.model, def = MODELS[id], M = await fetchModel(id); el.mvLoad = 0.6;

  // p: 0 together, 1 apart. intro: 0 lines only, 1 filled in. old: the model being wiped away, sweep: how far. s = 1 / zoom, ox/oy = what the view is centred on (px).
  let p = 0, pGoal = 0, yaw = def.yaw, yawGoal = yaw, tilt = 0, tiltGoal = 0, intro = 0, held = true, want = id, old = null, sweep = 0, dir = 1, last = 0, W = 1, H = 1;
  let s = 1, sGoal = 1, ox = 0, oy = 0, oxGoal = 0, oyGoal = 0, pivot = null;
  const look = new THREE.Vector3(), v = new THREE.Vector3(), ray = new THREE.Raycaster();

  stage.append(canvas);
  const tools = document.createElement('div'); tools.className = 'mv-tools';
  const icon = d => `<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.5" stroke-linecap="square" aria-hidden="true"><path d="${d}"/></svg>`;
  const tool = (label, d, fn) => { const b = document.createElement('button'); b.type = 'button'; b.setAttribute('aria-label', label); b.title = label; b.innerHTML = icon(d); b.addEventListener('click', fn); tools.append(b); return b; };
  const resetBtn = tool('Reset the view', 'M4 4v6h6M4.6 15a8 8 0 1 0 1-8.2L4 10', () => reset(true));
  tool('Zoom out', 'M5 12h14', () => zoomBy(1 / 1.6)); tool('Zoom in', 'M12 5v14M5 12h14', () => zoomBy(1.6));
  stage.append(tools); resetBtn.hidden = true;

  // ----- view: zoom and move -----
  function bound() {                                   // never lose the model: the view centre stays inside the frame, plus a margin
    const mx = W * (0.5 * (1 - sGoal) + 0.3), my = H * (0.5 * (1 - sGoal) + 0.3);
    oxGoal = Math.min(mx, Math.max(-mx, oxGoal)); oyGoal = Math.min(my, Math.max(-my, oyGoal));
    const moved = sGoal < 0.99 || Math.abs(oxGoal) + Math.abs(oyGoal) > 2; resetBtn.hidden = !moved && Math.abs(tiltGoal) < 0.01;
    stage.classList.toggle('zoomed', sGoal < 0.99);
  }
  function zoomBy(f, x = 0, y = 0) {                   // x, y: the spot that stays put, in px from the stage centre
    const s2 = Math.min(1, Math.max(1 / MAX_ZOOM, sGoal / f)); oxGoal += x * (sGoal - s2); oyGoal += y * (sGoal - s2); sGoal = s2;
    if (s2 === 1) { oxGoal = oyGoal = 0; pivot = null; } bound(); invalidate();
  }
  function pan(dx, dy) { oxGoal -= dx * sGoal; oyGoal -= dy * sGoal; bound(); ox = oxGoal; oy = oyGoal; invalidate(); }
  function reset(turnToo) { sGoal = 1; oxGoal = oyGoal = 0; pivot = null; if (turnToo) { tiltGoal = 0; yawGoal = def.yaw + Math.round((yaw - def.yaw) / (2 * Math.PI)) * 2 * Math.PI; } bound(); invalidate(); }
  const fromCentre = e => { const r = stage.getBoundingClientRect(); return [e.clientX - r.left - W / 2, e.clientY - r.top - H / 2]; };
  function grab() {                                    // zoomed in, the model turns around whatever is in the middle of the view
    if (sGoal > 0.9) { pivot = null; return; }
    ray.setFromCamera({ x: 0, y: 0 }, cam); const hit = ray.intersectObject(M.rig, true).find(h => h.object.isMesh && h.object.visible);
    if (hit) pivot = M.spin.worldToLocal(hit.point.clone()); else if (!pivot) pivot = null;
  }
  const spot = () => { v.copy(pivot).applyMatrix4(M.spin.matrixWorld).project(cam); return [v.x * W * s / 2, -v.y * H * s / 2]; };

  // ----- actions -----
  // Click in, click out: the scroll wheel belongs to the model only after a click on it (the blue frame shows this), and to the
  // page again after a click anywhere else or Escape.
  let inside = false;
  function enter(on) { if (inside === on) return; inside = on; stage.classList.toggle('inside', on); sync(); }
  document.addEventListener('pointerdown', e => { if (inside && !stage.contains(e.target) && !(el.contains(e.target) && e.target.closest('button'))) enter(false); }, true);
  document.addEventListener('keydown', e => { if (e.key === 'Escape') enter(false); });
  const hint = () => touch.matches ? 'Drag to turn, pinch to zoom, two fingers to move.' : inside ? 'Scroll to zoom, right-drag to move. Click outside to exit.' : 'Drag to turn. Click it to zoom with the scroll wheel.';
  function sync() { swapText(btnText, pGoal ? 'Put it together' : 'Take it apart'); swapText(note, hint()); }
  btn.addEventListener('click', () => { pGoal = pGoal ? 0 : 1; reset(false); sync(); invalidate(); });
  const turn = (a, b = 0) => { yawGoal += a; tiltGoal = Math.min(1.5 - def.el, Math.max(-0.45 - def.el, tiltGoal + b)); bound(); invalidate(); };

  // Tabs: a scan line sweeps the way the pill moves. Ahead of it the old model turns back into a drawing, behind it the new
  // one is drawn and filled in. Picking another tab meanwhile hurries the sweep along and goes there next.
  const tabs = [...el.querySelectorAll('.mv-tabs button')], link = el.querySelector('.mv-link'), order = tabs.map(b => b.dataset.model);
  function show(t) {
    const to = t.dataset.model; if (to === want) return; want = to;
    tabs.forEach(b => b.setAttribute('aria-pressed', String(b === t)));
    stage.setAttribute('aria-label', t.dataset.label); if (link) { link.href = t.dataset.href; swapText(link.querySelector('.t-text-swap'), t.dataset.link); }
    fetchModel(to).then(start, () => { if (want !== to) return; want = id; tabs.forEach(b => b.setAttribute('aria-pressed', String(b.dataset.model === id))); note.textContent = 'That model did not load. Check your connection and try again.'; });
  }
  function start() {
    if (held || old || want === id || !ready[want]) return;
    dir = order.indexOf(want) > order.indexOf(id) ? 1 : -1; old = { M, def, yaw, tilt }; intro = 1; sweep = 0;
    id = want; M = ready[id]; def = MODELS[id]; yaw = yawGoal = def.yaw; tilt = tiltGoal = 0; reset(false); invalidate();
  }
  tabs.forEach(t => { t.disabled = false; t.addEventListener('click', () => show(t)); t.addEventListener('pointerenter', () => fetchModel(t.dataset.model).catch(() => {}), { once: true }); });

  // ----- input -----
  stage.addEventListener('keydown', e => {
    if (e.target !== stage || e.ctrlKey || e.metaKey || e.altKey) return; const k = e.key, a = { ArrowLeft: [-1, 0], ArrowRight: [1, 0], ArrowUp: [0, -1], ArrowDown: [0, 1] }[k];
    if (a && e.shiftKey) pan(-a[0] * 60, -a[1] * 60); else if (a && a[0]) turn(a[0] * 0.35);
    else if (k === '+' || k === '=') zoomBy(1.6); else if (k === '-') zoomBy(1 / 1.6); else if (k === '0') reset(true); else return;
    e.preventDefault();
  });
  const fingers = new Map(); let mode = null, pinch = null;
  const two = () => { const [a, b] = [...fingers.values()], r = stage.getBoundingClientRect(); return { d: Math.hypot(a.x - b.x, a.y - b.y), x: (a.x + b.x) / 2 - r.left - W / 2, y: (a.y + b.y) / 2 - r.top - H / 2 }; };
  stage.addEventListener('pointerdown', e => {
    if (e.pointerType !== 'touch') enter(true);
    if (e.target.closest('.mv-tools')) return;
    fingers.set(e.pointerId, { x: e.clientX, y: e.clientY }); stage.setPointerCapture(e.pointerId); stage.classList.add('dragging');
    if (fingers.size === 2) { mode = 'pinch'; pinch = two(); } else if (fingers.size === 1) { mode = e.button === 2 || e.button === 1 || e.shiftKey ? 'pan' : 'turn'; if (e.button === 1) e.preventDefault(); if (mode === 'turn') grab(); }
  });
  stage.addEventListener('pointermove', e => {
    const f = fingers.get(e.pointerId); if (!f) return; const dx = e.clientX - f.x, dy = e.clientY - f.y; f.x = e.clientX; f.y = e.clientY;
    if (mode === 'pinch' && fingers.size >= 2) { const q = two(); zoomBy(q.d / Math.max(1, pinch.d), q.x, q.y); if (sGoal < 0.99) pan(q.x - pinch.x, q.y - pinch.y); s = sGoal; ox = oxGoal; oy = oyGoal; pinch = q; }
    else if (mode === 'pan') pan(dx, dy);
    else if (mode === 'turn') { const k = 4 * Math.max(0.25, sGoal); turn(dx / Math.max(240, W) * k, e.pointerType === 'mouse' || sGoal < 0.99 ? dy / H * k * 0.5 : 0); }
  });
  const drop = e => { if (!fingers.delete(e.pointerId)) return; if (!fingers.size) { mode = null; stage.classList.remove('dragging'); } else if (mode === 'pinch') { mode = 'turn'; grab(); } };
  stage.addEventListener('pointerup', drop); stage.addEventListener('pointercancel', drop); stage.addEventListener('lostpointercapture', drop);
  stage.addEventListener('contextmenu', e => e.preventDefault());
  stage.addEventListener('touchmove', e => { if (e.touches.length > 1) e.preventDefault(); }, { passive: false });   // two fingers: ours, one finger up/down: the page's
  stage.addEventListener('dblclick', e => { if (!e.target.closest('.mv-tools')) zoomBy(2.2, ...fromCentre(e)); });
  // Inside, the wheel never reaches the page, not even when the model is fully zoomed out.
  stage.addEventListener('wheel', e => {
    if (!inside) return;
    e.preventDefault(); const d = e.deltaY * (e.deltaMode === 1 ? 16 : 1) * (e.ctrlKey ? 4 : 1); zoomBy(Math.exp(-Math.max(-240, Math.min(240, d)) * 0.0022), ...fromCentre(e));
  }, { passive: false });

  // ----- drawing -----
  const dist = (h, r, fv, fh) => Math.max(h / (2 * TAN * fv), r / (TAN * Math.min(1, W / H) * fh));   // as in a square, like the still pictures
  function place(M, def, yaw, tilt) {
    M.parts.forEach(q => {
      const pos = q.grp.position;
      if (q.pi < 0) return offsetOf(q, progress(q, p), pos);
      const par = M.parts[q.pi];                       // small parts ride on their parent and pop off it
      offsetOf(par, progress(par, p), pos).addScaledVector(q.x, ease(clamp01((p - (q.o >= 0 ? q.o : 0.02)) / 0.4)));
    });
    const [a, b] = M.fit, e = ease(clamp01(p * 1.15)), el = def.el + tilt;
    M.rig.position.set(-lerp(a.c.x, b.c.x, e), 0, -lerp(a.c.z, b.c.z, e)); M.spin.rotation.y = yaw; M.spin.updateMatrixWorld(true);
    look.set(0, lerp(a.c.y, b.c.y, e), 0);
    const R = lerp(dist(a.h, a.r, 0.8, 0.94), dist(b.h * Math.cos(def.el) + 2 * b.r * Math.sin(def.el), b.r, 0.95, 1.1), e);
    cam.position.set(0, look.y + R * Math.sin(el), R * Math.cos(el)); cam.lookAt(look);
    cam.setViewOffset(W, H, W / 2 + ox - W * s / 2, H / 2 + oy - H * s / 2, W * s, H * s); cam.updateMatrixWorld();
  }
  const ALL = new THREE.Plane(new THREE.Vector3(0, -1, 0), 1e3), cut = new THREE.Plane();
  // The vertical plane you see edge-on at screen position x (-1 left, 1 right), keeping its right (side 1) or left (-1).
  function wall(x, side, out) {
    v.set(side, 0, side * (2 * ox / W + x * s) * TAN * W / H).transformDirection(cam.matrixWorld); return out.setFromNormalAndCoplanarPoint(v, cam.position);
  }
  function paint(M, bare) { M.rest.copy(M.fill).negate(); M.ghosts.forEach(g => { g.visible = bare; }); M.spin.visible = true; renderer.render(scene, cam); M.spin.visible = false; }
  const BAND = 0.3, inOut = t => t < 0.5 ? 4 * t * t * t : 1 - Math.pow(-2 * t + 2, 3) / 2;
  function draw() {
    renderer.clear();
    if (!old) {
      place(M, def, yaw, tilt); M.reach.copy(ALL);
      M.fill.copy(ALL); if (intro < 1) M.fill.constant = lerp(M.bottom - 0.02, M.top + 0.05, easeOut(intro));
      return paint(M, intro < 1);
    }
    const t = inOut(sweep), x = dir * lerp(-1 - BAND, 1 + BAND, t);
    place(old.M, old.def, old.yaw + dir * 0.9 * t, old.tilt); wall(x, dir, old.M.reach); wall(x + dir * BAND, dir, old.M.fill); paint(old.M, true);
    renderer.clearDepth();
    place(M, def, yaw - dir * 0.9 * (1 - t), tilt); wall(x, -dir, M.reach); wall(x - dir * BAND, -dir, M.fill); paint(M, true);
    line.style.transform = `translateX(${((x + 1) / 2 * W).toFixed(1)}px)`;
  }
  const toward = (x, goal, step) => x < goal ? Math.min(goal, x + step) : Math.max(goal, x - step);
  function frame(now) {
    raf = 0; const dt = last ? Math.min(0.25, (now - last) / 1000) : 1 / 60, snap = reduced.matches, k = snap ? 1 : 1 - Math.exp(-dt * 12), dt2 = Math.min(dt, 1 / 30); last = now;   // dt2: after a hitch, carry on instead of jumping ahead
    if (!held) intro = snap ? 1 : Math.min(1, intro + dt2 / 0.9); p = snap ? pGoal : toward(p, pGoal, dt2 / 1.5);
    if (old) { sweep = snap ? 1 : Math.min(1, sweep + dt2 / (want === id ? 1.15 : 0.4)); if (sweep === 1) { old = null; start(); } }
    stage.classList.toggle('scanning', !!old);
    const was = pivot && s < 0.99 && p === pGoal && !old ? spot() : null;
    yaw += (yawGoal - yaw) * k; tilt += (tiltGoal - tilt) * k;
    if (was) { place(M, def, yaw, tilt); const is = spot(), dx = is[0] - was[0], dy = is[1] - was[1]; ox += dx; oy += dy; oxGoal += dx; oyGoal += dy; }
    s += (sGoal - s) * k; ox += (oxGoal - ox) * k; oy += (oyGoal - oy) * k;
    draw();
    const busy = p !== pGoal || !held && intro < 1 || old || Math.abs(yawGoal - yaw) + Math.abs(tiltGoal - tilt) + Math.abs(sGoal - s) > 0.0004 || Math.abs(oxGoal - ox) + Math.abs(oyGoal - oy) > 0.05;
    if (busy) invalidate(); else last = 0;
  }
  function invalidate() { if (!raf && W > 1) raf = requestAnimationFrame(frame); }
  function size() {
    const r = stage.getBoundingClientRect(); if (r.width < 2) return;
    W = r.width; H = r.height; renderer.setPixelRatio(Math.min(devicePixelRatio || 1, 2)); renderer.setSize(W, H, false);
    cam.aspect = W / H; draw(); invalidate();
  }
  canvas.addEventListener('webglcontextlost', () => { cancelAnimationFrame(raf); el.classList.remove('live'); el.classList.add('is-still'); });

  const line = document.createElement('i'); line.className = 'mv-scan'; line.setAttribute('aria-hidden', 'true'); stage.append(line);
  new ResizeObserver(size).observe(stage); size();
  // Drawing a part for the first time is slow, so each one is drawn once, one pixel wide, before it is needed: all at once
  // behind the loading screen, after that only while nothing else is going on.
  let rush = true;
  const idle = () => new Promise(r => (window.requestIdleCallback || (f => setTimeout(f, 50)))(r));
  async function warm(m, def) {
    await Promise.all(m.pictures); let t0 = performance.now();
    for (const q of m.parts) {
      if (rush) { if (performance.now() - t0 > 12) { await breathe(); t0 = performance.now(); } }
      else do await idle(); while (raf || old || W < 2 || document.hidden && await new Promise(r => setTimeout(r, 500, true)));
      if (m === M && !held) return;
      m.parts.forEach(o => { o.grp.visible = o === q; }); m.ghosts.forEach(g => { g.visible = true; }); m.fill.copy(ALL); m.reach.copy(ALL); m.rest.copy(ALL);
      place(m, def, def.yaw, 0); renderer.setScissorTest(true); renderer.setScissor(0, 0, 1, 1);
      m.spin.visible = true; renderer.render(scene, cam); m.spin.visible = false;
      renderer.setScissorTest(false); m.parts.forEach(o => { o.grp.visible = true; }); draw();
    }
  }
  // The graphics card works behind our back: wait until it has really finished.
  const gl = renderer.getContext();
  async function settled() {
    const f = gl.fenceSync(gl.SYNC_GPU_COMMANDS_COMPLETE, 0); gl.flush(); const end = performance.now() + 4000;
    while (f && performance.now() < end) { const r = gl.clientWaitSync(f, 0, 0); if (r === gl.ALREADY_SIGNALED || r === gl.CONDITION_SATISFIED || r === gl.WAIT_FAILED) break; await new Promise(r => setTimeout(r, 16)); }
    gl.deleteSync(f);
  }
  const pause = ms => new Promise(r => setTimeout(r, ms));
  await warm(M, def); el.mvLoad = 0.8;
  for (const t of [0.5, 1, 0]) { intro = t; draw(); await settled(); }          // half filled in, finished, and back to lines
  el.mvLoad = tabs.length ? 0.85 : 1;
  const others = (async () => { for (const n of order) if (n !== id) try { await warm(await fetchModel(n), MODELS[n]); if (held) { draw(); await settled(); el.mvLoad += 0.07; } } catch (e) { /* loads again when its tab is chosen */ } })();
  if (tabs.length) await Promise.race([others, pause(2500)]);                    // the other models too, if that does not take long
  rush = false; el.mvLoad = 1; draw();
  el.classList.add('live'); sync();                    // the canvas takes over from the line drawing in the same pose
  el.querySelectorAll('.mv-tabs').forEach(pillTabs);
  // Used only by tools/ to export the line drawings and stills: el.mvSnap(0) = lines, el.mvSnap(1) = finished.
  el.mvSnap = t => { cancelAnimationFrame(raf); raf = 0; intro = t; yaw = def.yaw; draw(); return canvas.toDataURL('image/png'); };
  // Uncovering the page is heavy work too: start once the page has run smoothly for a quarter second (or after 1.2 s at the latest).
  return () => {
    let t0 = performance.now(), before = t0, calm = 0;
    const look = t => {
      calm = t - before < 28 ? calm + t - before : 0; before = t; if (calm < 250 && t - t0 < 1200) return requestAnimationFrame(look);
      if (held) { held = false; start(); invalidate(); }
    };
    requestAnimationFrame(look);
  };
}
