// Take-apart 3D viewers. Each <figure class="mv" data-model="..."> on the page becomes one: my real CAD, drawn as lines,
// then filled in. A button takes it apart, dragging turns it, and (on the firetruck) labels open a close-up of a part.
// Nothing here listens to scrolling, and nothing is drawn unless something is moving.
import * as THREE from './vendor/three.module.min.js';

const VERSION = '3';                                   // bump when a .bin/.json changes, so browsers never mix old and new files
const reduced = matchMedia('(prefers-reduced-motion: reduce)');

// yaw/el: resting view in radians. labels: part = name in the model file, at = nudge of the dot from the part's centre,
// yaw/el/fit = close-up view (fit = how much of the frame the part fills), clear = how far everything above it lifts out of the way.
const MODELS = {
  fire: {
    yaw: -0.62, el: 0.36,
    labels: [
      { part: 'stepper28', name: 'Ladder stepper', text: 'A 28BYJ-48 motor. Its flat-sided shaft slots into the ladder and raises it.', yaw: 2.5, el: 0.3, fit: 0.62 },
      { part: 'truck_body', at: [0.5, 0.1, 0.7], name: 'Printed body', text: 'Modeled in OnShape and 3D printed. It is the chassis that holds everything else.', yaw: -0.5, el: 0.3, fit: 0.8 },
      { part: 'esp32', name: 'ESP32', text: 'Takes input from a PS5 controller over Bluetooth. I wrote the code in Arduino IDE.', yaw: -0.5, el: 0.8, fit: 0.6, clear: 3.2 },
      { part: 'pcb', at: [0.62, 0, 0.1], name: 'Control board', text: 'My KiCad board for power, motors, lights and sound. Hand soldered, down to the 0402 parts.', yaw: -0.35, el: 0.95, fit: 0.86, clear: 3.2 },
      { part: 'tt_rear_1', name: 'Gear motors', text: 'Two geared DC motors, one for each rear wheel.', yaw: -0.5, el: 0.35, fit: 0.6 },
    ],
  },
  arm: { yaw: 0.6, el: 0.22, labels: [] },
  manu: { yaw: 0.5, el: 0.5, labels: [] },
};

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
async function loadModel(id, clip, onTexture) {
  const get = ext => fetch(`${id}.${ext}?v=${VERSION}`).then(r => { if (!r.ok) throw new Error(`${id}.${ext}: ${r.status}`); return r; });
  const [meta, buf] = await Promise.all([get('json').then(r => r.json()), get('bin').then(r => r.arrayBuffer())]);
  const base = { flatShading: true, clippingPlanes: [clip], polygonOffset: true, polygonOffsetFactor: 1, polygonOffsetUnits: 1 };
  const solid = rimmed(new THREE.MeshStandardMaterial({ ...base, vertexColors: true, roughness: 0.48 }));
  const wood = wooden(new THREE.MeshStandardMaterial({ ...base, vertexColors: true, roughness: 0.78 }));
  const glass = new THREE.MeshStandardMaterial({ ...base, color: 0xaab8c8, roughness: 0.1, transparent: true, opacity: 0.16, depthWrite: false });
  const green = new THREE.MeshStandardMaterial({ ...base, color: 0x0d3821, roughness: 0.6 });
  // Depth only: while the model is just lines, this hides the edges that are behind something.
  const depth = new THREE.MeshBasicMaterial({ colorWrite: false, polygonOffset: true, polygonOffsetFactor: 1, polygonOffsetUnits: 1 });
  const edge = new THREE.LineBasicMaterial({ color: 0x3a3a3a });
  const loader = new THREE.TextureLoader();
  const rig = new THREE.Group(), parts = [], ghosts = [];
  const ghost = (grp, g) => { const m = new THREE.Mesh(g, depth); m.renderOrder = -1; grp.add(m); ghosts.push(m); };

  for (const p of meta.parts) {
    const grp = new THREE.Group(); let lo, hi;
    if (p.bd) {                                        // flat PCB: box + textured faces
      const b = p.bd, w = b.x1 - b.x0, dd = b.z1 - b.z0, t = b.y1 - b.y0, cx = (b.x0 + b.x1) / 2, cz = (b.z0 + b.z1) / 2;
      const g = new THREE.BoxGeometry(w, t * 0.98, dd); g.translate(cx, (b.y0 + b.y1) / 2, cz);
      grp.add(new THREE.Mesh(g, green), new THREE.LineSegments(new THREE.EdgesGeometry(g), edge)); ghost(grp, g);
      for (const [file, s] of [[b.tex, 1], [b.bot, -1]]) {
        const pg = new THREE.PlaneGeometry(w, dd); pg.rotateX(-Math.PI / 2 * s);
        const tex = loader.load(`${file}?v=${VERSION}`, onTexture); tex.colorSpace = THREE.SRGBColorSpace; tex.anisotropy = 4;
        const mt = new THREE.MeshStandardMaterial({ map: tex, roughness: 0.55, clippingPlanes: [clip] });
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
      if (p.big || p.g) grp.add(new THREE.LineSegments(new THREE.EdgesGeometry(g, 32), edge));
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
  return { meta, rig, parts, ghosts, edge, fit, top: bb[0].max.y, bottom: bb[0].min.y };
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

const FOV = 28, TAN = Math.tan(THREE.MathUtils.degToRad(FOV / 2));

// ---------- one viewer ----------
export async function mount(el) {
  const id = el.dataset.model, def = MODELS[id];
  const stage = el.querySelector('.mv-stage'), btn = el.querySelector('.mv-toggle'), btnText = btn.querySelector('.t-text-swap'), note = el.querySelector('.mv-note');
  const canvas = document.createElement('canvas'); canvas.setAttribute('aria-hidden', 'true');
  const renderer = new THREE.WebGLRenderer({ canvas, antialias: true, alpha: true });   // throws without WebGL: the caller shows a still
  renderer.setClearColor(0x000000, 0); renderer.localClippingEnabled = true;
  const scene = new THREE.Scene(), cam = new THREE.PerspectiveCamera(FOV, 1, 0.1, 120), spin = new THREE.Group(); scene.add(spin);
  scene.add(new THREE.HemisphereLight(0xe6ebff, 0x2a2a30, 1.25));
  for (const [c, i, ...p] of [[0xfff4ea, 2.7, 5, 8, 6], [0xcfdcff, 2.2, -6, 3, -6], [0xb4c4ff, 0.9, -5, 2, 5]]) { const l = new THREE.DirectionalLight(c, i); l.position.set(...p); scene.add(l); }

  const clip = new THREE.Plane(new THREE.Vector3(0, -1, 0), -1e3);
  let raf = 0;
  const M = await loadModel(id, clip, () => invalidate());
  spin.add(M.rig);

  // state
  let p = 0, pGoal = 0, yaw = def.yaw, yawGoal = def.yaw, tilt = 0, tiltGoal = 0;
  let focus = null, fb = 0, fbGoal = 0, fYaw = 0, fYawGoal = 0, intro = -1, last = 0, W = 1, H = 1;
  const look = new THREE.Vector3(), v = new THREE.Vector3(), c = new THREE.Vector3(), UP = new THREE.Vector3(0, 1, 0);

  // ----- labels -----
  const svg = document.createElementNS('http://www.w3.org/2000/svg', 'svg'); svg.setAttribute('class', 'mv-lines'); svg.setAttribute('aria-hidden', 'true');
  const list = document.createElement('div'); list.className = 'mv-labels'; list.hidden = true;
  const labels = def.labels.map((d, i) => {
    const part = M.parts.find(q => q.name === d.part); if (!part) return null;
    const b = document.createElement('button'); b.type = 'button'; b.className = 'mv-label'; b.textContent = d.name; b.style.setProperty('--i', i);
    const line = document.createElementNS(svg.namespaceURI, 'polyline'), dot = document.createElementNS(svg.namespaceURI, 'circle');
    line.setAttribute('pathLength', '1'); dot.setAttribute('r', '4'); [line, dot].forEach(n => n.style.setProperty('--i', i)); svg.append(line, dot);
    b.addEventListener('click', () => focusOn(L)); list.append(b);
    const L = { d, part, at: new THREE.Vector3(...(d.at || [0, 0, 0])), b, line, dot, x: 0, y: 0, left: false, w: 0, h: 0 };
    return L;
  }).filter(Boolean);
  stage.append(canvas); if (labels.length) stage.append(svg, list);

  const worldOf = (q, out) => {                        // where a part's centre is right now
    out.copy(q.m).add(q.grp.position).add(M.rig.position); return out.applyAxisAngle(UP, spin.rotation.y);
  };
  function anchor(L) {
    worldOf(L.part, v); v.add(c.copy(L.at).applyAxisAngle(UP, spin.rotation.y)).project(cam);
    L.x = (v.x * 0.5 + 0.5) * W; L.y = (0.5 - v.y * 0.5) * H;
  }
  const narrow = () => labels.length > 0 && W < 520;   // phones: model moves left, all labels go in one column on the right
  function assignSides() {                             // otherwise the leftmost dots get the left column
    labels.forEach(anchor);
    const s = [...labels].sort((a, b) => a.x - b.x), n = narrow() ? 0 : Math.floor(s.length / 2);
    s.forEach((L, i) => { L.left = i < n; L.w = L.b.offsetWidth; L.h = L.b.offsetHeight; });
  }
  function placeLabels() {
    labels.forEach(anchor);
    for (const left of [true, false]) {
      const col = labels.filter(L => L.left === left).sort((a, b) => a.y - b.y); if (!col.length) continue;
      const gap = 10; let y = 0;
      col.forEach(L => { L.ty = Math.max(y, L.y - L.h / 2); y = L.ty + L.h + gap; });
      let max = H; [...col].reverse().forEach(L => { L.ty = Math.min(L.ty, max - L.h); max = L.ty - gap; });
      col.forEach(L => {
        const x = left ? 0 : W - L.w, ex = left ? L.w : W - L.w, my = L.ty + L.h / 2, k = left ? 14 : -14;
        L.b.style.transform = `translate(${x.toFixed(1)}px, ${L.ty.toFixed(1)}px)`;
        L.line.setAttribute('points', `${ex.toFixed(1)},${my.toFixed(1)} ${(ex + k).toFixed(1)},${my.toFixed(1)} ${L.x.toFixed(1)},${L.y.toFixed(1)}`);
        L.dot.setAttribute('cx', L.x.toFixed(1)); L.dot.setAttribute('cy', L.y.toFixed(1));
      });
    }
  }
  let labelsOn = false;
  function showLabels(on) {
    if (!labels.length || on === labelsOn) return; labelsOn = on;
    if (on) { list.hidden = false; assignSides(); placeLabels(); void list.offsetWidth; }
    stage.classList.toggle('labelled', on);
    if (!on) list.hidden = true;
  }

  // ----- actions -----
  function say(text, name) {
    note.replaceChildren(); if (name) { const b = document.createElement('b'); b.textContent = name + '. '; note.append(b); } note.append(text);
  }
  function sync() {
    swapText(btnText, focus ? 'Back' : pGoal ? 'Put it together' : 'Take it apart');
    if (focus) say(focus.d.text, focus.d.name);
    else say(pGoal && labels.length ? 'Pick a label for a closer look.' : 'Drag to turn it.');
  }
  function focusOn(L) { focus = L; fbGoal = 1; fYaw = yaw; fYawGoal = yaw + Math.atan2(Math.sin(L.d.yaw - yaw), Math.cos(L.d.yaw - yaw)); tiltGoal = 0; sync(); btn.focus({ preventScroll: true }); invalidate(); }
  let returning = null;
  function unfocus() { returning = focus; fbGoal = 0; focus = null; sync(); invalidate(); }
  btn.addEventListener('click', () => {
    if (focus) return unfocus();
    pGoal = pGoal ? 0 : 1; sync(); invalidate();
  });
  el.addEventListener('keydown', e => { if (e.key === 'Escape' && focus) { unfocus(); btn.focus({ preventScroll: true }); } });
  const turn = a => { if (focus) fYawGoal += a; else yawGoal += a; invalidate(); };
  stage.addEventListener('keydown', e => {
    if (e.target !== stage || (e.key !== 'ArrowLeft' && e.key !== 'ArrowRight')) return;
    e.preventDefault(); turn(e.key === 'ArrowLeft' ? -0.35 : 0.35);
  });
  let drag = null;                                     // sideways drag turns it; on touch, vertical swipes stay with the page (touch-action)
  stage.addEventListener('pointerdown', e => { if (e.button || e.target.closest('.mv-label')) return; drag = { x: e.clientX, y: e.clientY, id: e.pointerId }; stage.setPointerCapture(e.pointerId); stage.classList.add('dragging'); });
  stage.addEventListener('pointermove', e => {
    if (!drag || e.pointerId !== drag.id) return;
    turn((e.clientX - drag.x) / Math.max(240, W) * 4); if (e.pointerType === 'mouse') tiltGoal = Math.min(0.5, Math.max(-0.3, tiltGoal + (e.clientY - drag.y) / H * 1.6));
    drag.x = e.clientX; drag.y = e.clientY;
  });
  const drop = () => { if (!drag) return; drag = null; stage.classList.remove('dragging'); if (labelsOn) { assignSides(); invalidate(); } };
  stage.addEventListener('pointerup', drop); stage.addEventListener('pointercancel', drop);

  // ----- drawing -----
  const dist = (h, r, fv, fh) => Math.max(h / (2 * TAN * fv), r / (TAN * cam.aspect * fh));
  const endY = q => q.m.y + (q.way ? q.way[q.way.length - 1][2] : q.d.y);
  function draw() {
    const open = focus || returning, gap = open && open.d.clear ? ease(fb) * open.d.clear : 0, above = gap ? endY(open.part) + 0.05 : Infinity;
    const lift = (q, pos) => { if (endY(q) > above) pos.y += gap; return pos; };
    M.parts.forEach(q => {
      const pos = q.grp.position;
      if (q.pi < 0) return lift(q, offsetOf(q, progress(q, p), pos));
      const par = M.parts[q.pi];                       // small parts ride on their parent and pop off it
      lift(par, offsetOf(par, progress(par, p), pos)).addScaledVector(q.x, ease(clamp01((p - (q.o >= 0 ? q.o : 0.02)) / 0.4)));
    });
    const [a, b] = M.fit, e = ease(clamp01(p * 1.15)), f = ease(fb), L = focus || returning;
    M.rig.position.set(-lerp(a.c.x, b.c.x, e), 0, -lerp(a.c.z, b.c.z, e));
    const ya = f && L ? lerp(yaw, fYaw, f) : yaw; spin.rotation.y = ya;
    look.set(0, lerp(a.c.y, b.c.y, e), 0);
    let R = lerp(dist(a.h, a.r, 0.8, 0.94), dist(b.h * Math.cos(def.el) + 2 * b.r * Math.sin(def.el), b.r, 0.95, 1.1), e), el = def.el + tilt;
    if (f && L) {
      worldOf(L.part, v); const r = L.part.lo.distanceTo(L.part.hi) / 2;
      look.lerp(v, f); R = lerp(R, r / (TAN * L.d.fit), f); el = lerp(el, L.d.el + tilt, f);
    }
    cam.position.set(0, look.y + R * Math.sin(el), look.z + R * Math.cos(el)); cam.position.x = look.x;
    const side = narrow() ? 0.15 * e * (1 - f) * 2 * TAN * R * cam.aspect : 0; look.x += side; cam.position.x += side; cam.lookAt(look); cam.updateMatrixWorld();
    renderer.render(scene, cam);
    if (labelsOn) placeLabels();
  }
  const LIGHT = new THREE.Color(0xd4d4d4), DARK = new THREE.Color(0x3a3a3a);
  function setIntro(t) {                               // 0 = lines only, 1 = finished
    clip.constant = t >= 1 ? 1e3 : lerp(M.bottom - 0.02, M.top + 0.05, t);
    M.edge.color.lerpColors(LIGHT, DARK, clamp01((t - 0.55) / 0.45)); M.ghosts.forEach(g => { g.visible = t < 1; });
  }
  const toward = (x, goal, step) => x < goal ? Math.min(goal, x + step) : Math.max(goal, x - step);
  function frame(now) {
    raf = 0; const dt = last ? Math.min(0.25, (now - last) / 1000) : 1 / 60, snap = reduced.matches; last = now;
    if (intro >= 0 && intro < 1) { intro = snap ? 1 : Math.min(1, intro + dt / 0.9); setIntro(easeOut(intro)); if (intro === 1) setIntro(1); }
    p = snap ? pGoal : toward(p, pGoal, dt / 1.5); fb = snap ? fbGoal : toward(fb, fbGoal, dt / 0.7);
    const k = snap ? 1 : 1 - Math.exp(-dt * 12);
    yaw += (yawGoal - yaw) * k; tilt += (tiltGoal - tilt) * k; fYaw += (fYawGoal - fYaw) * k;
    if (!fb && !focus) returning = null;
    draw(); showLabels(pGoal === 1 && p > 0.97 && !focus && fb < 0.02);
    const busy = p !== pGoal || fb !== fbGoal || (intro >= 0 && intro < 1) || Math.abs(yawGoal - yaw) + Math.abs(tiltGoal - tilt) + Math.abs(fYawGoal - fYaw) > 0.0005;
    if (busy) invalidate(); else last = 0;
  }
  function invalidate() { if (!raf && W > 1) raf = requestAnimationFrame(frame); }
  function size() {
    const r = stage.getBoundingClientRect(); if (r.width < 2) return;
    W = r.width; H = r.height; renderer.setPixelRatio(Math.min(devicePixelRatio || 1, 2)); renderer.setSize(W, H, false);
    cam.aspect = W / H; cam.updateProjectionMatrix(); svg.setAttribute('viewBox', `0 0 ${W} ${H}`); if (labelsOn) assignSides(); draw(); invalidate();
  }
  canvas.addEventListener('webglcontextlost', () => { cancelAnimationFrame(raf); showLabels(false); el.classList.remove('live'); el.classList.add('is-still'); });

  setIntro(0); new ResizeObserver(size).observe(stage); size();
  el.classList.add('live'); sync();                    // the canvas takes over from the line drawing in the same pose
  intro = 0; invalidate();
  // Used only by tools/ to export the line drawings and stills: el.mvSnap(0) = lines, el.mvSnap(1) = finished.
  el.mvSnap = t => { intro = 1; setIntro(t); draw(); return canvas.toDataURL('image/png'); };
}
