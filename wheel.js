// Photo wheel: the photos sit around a drum that turns by itself, one photo at a time. It stops while you point at it, drag
// it, or tab into it, when it is off screen, and for good when you press pause or prefer reduced motion.
(function () {
  var motion = window.matchMedia('(prefers-reduced-motion: reduce)'), PHOTO = 3400, CLIP = 8000;
  var ease = function (t) { return t < 0.5 ? 4 * t * t * t : 1 - Math.pow(-2 * t + 2, 3) / 2; }, out = function (t) { return 1 - Math.pow(1 - t, 4); };
  var icon = function (d) { return '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.5" stroke-linecap="square" aria-hidden="true"><path d="' + d + '"/></svg>'; };

  document.querySelectorAll('.wheel').forEach(function (el) {
    var stage = el.querySelector('.w-stage'), drum = el.querySelector('.w-drum'), real = [].slice.call(drum.children), n = real.length;
    for (var copies = 1; n * copies < 6; copies++) real.forEach(function (li) { drum.appendChild(li.cloneNode(true)); });   // enough photos to go all the way round
    var items = [].slice.call(drum.children), N = items.length, step = 360 / N, ar = parseFloat(el.dataset.ar) || 1;
    var pos = 0, anim = null, raf = 0, timer = 0, width = 0, playing = !motion.matches, hover = false, seen = false, drag = null, moved = false, hold = 0, centre = -1, front = -1;

    var bar = document.createElement('div'); bar.className = 'w-bar';
    bar.innerHTML = '<p class="w-cap"><span class="t-text-swap"></span></p><p class="w-n"></p>';
    var button = function (label, d, fn) { var b = document.createElement('button'); b.type = 'button'; b.setAttribute('aria-label', label); b.innerHTML = icon(d); b.addEventListener('click', fn); bar.appendChild(b); return b; };
    button('Previous photo', 'M15 5l-7 7 7 7', function () { go(-1, true); });
    var pp = button('', '', function () { playing = !playing; hold = 0; paint(); plan(); });
    button('Next photo', 'M9 5l7 7-7 7', function () { go(1, true); });
    el.appendChild(bar); el.classList.add('live');
    var cap = bar.querySelector('.t-text-swap'), num = bar.querySelector('.w-n'), capTimer = 0;
    function paint() { pp.setAttribute('aria-label', playing ? 'Stop the wheel' : 'Turn the wheel by itself'); pp.innerHTML = icon(playing ? 'M8 5v14M16 5v14' : 'M8 5l10 7-10 7z'); }
    paint();

    function say(text) {
      clearTimeout(capTimer); if (motion.matches || !cap.textContent) { cap.textContent = text; return; }
      cap.classList.add('is-exit'); capTimer = setTimeout(function () { cap.textContent = text; cap.classList.remove('is-exit'); cap.classList.add('is-enter-start'); void cap.offsetWidth; cap.classList.remove('is-enter-start'); }, 150);
    }
    function layout() {
      var W = stage.clientWidth, H = stage.clientHeight; if (W < 2) return;
      width = Math.min(W * 0.72, (H - 24) * ar); var R = width / 2 / Math.tan(Math.PI / N) * 1.05 + 8;
      drum.style.width = width + 'px'; drum.style.height = width / ar + 'px'; drum.dataset.r = R;
      items.forEach(function (li, i) { li.style.transform = 'rotateY(' + i * step + 'deg) translateZ(' + R + 'px)'; }); draw();
    }
    function draw() {
      drum.style.transform = 'translate(-50%, -50%) translateZ(' + -drum.dataset.r + 'px) rotateY(' + -pos * step + 'deg)';
      items.forEach(function (li, i) { var d = Math.abs(((i - pos) % N + N * 1.5) % N - N / 2); li.style.setProperty('--dim', Math.min(0.72, d * 0.5).toFixed(3)); li.style.visibility = d * step > 88 ? 'hidden' : 'visible'; });
      var c = ((Math.round(pos) % N) + N) % N; if (c !== front) { front = c; say(items[c].dataset.cap); num.textContent = (c % n + 1) + ' / ' + n; }
    }
    function settle() {                                // the photo in front is the only one you can click or tab to
      var c = ((Math.round(pos) % N) + N) % N; pos = c; draw(); if (c !== centre) {
        centre = c; items.forEach(function (li, i) { li.inert = i !== c; });
      }
      clips(); plan();
    }
    function clips() { items.forEach(function (li, i) { var v = li.querySelector('video'); if (!v) return; if (i === centre && seen && playing && !motion.matches) { v.muted = true; var q = v.play(); if (q) q.catch(function () {}); } else v.pause(); }); }
    function frame(t) {
      raf = 0; if (!anim) return; if (!anim.t0) anim.t0 = t; var f = Math.min(1, (t - anim.t0) / anim.ms); pos = anim.from + (anim.to - anim.from) * anim.ease(f); draw();
      if (f < 1) raf = requestAnimationFrame(frame); else { anim = null; settle(); }
    }
    function turnTo(to, ms, e) { clearTimeout(timer); if (motion.matches) { pos = to; anim = null; settle(); return; } anim = { from: pos, to: to, ms: ms, ease: e, t0: 0 }; if (!raf) raf = requestAnimationFrame(frame); }
    function go(d, byHand) { if (byHand) { hold = Date.now() + 6000; bar.querySelector('.w-cap').setAttribute('aria-live', 'polite'); } turnTo(Math.round(anim ? anim.to : pos) + d, byHand ? 550 : 1000, byHand ? out : ease); }
    function plan() {
      clearTimeout(timer); if (!playing || !seen || hover || drag || anim || document.hidden || el.matches(':focus-within') && el.querySelector(':focus-visible') || document.querySelector('dialog[open]')) return;
      timer = setTimeout(function () { go(1, false); }, Math.max(items[centre] && items[centre].querySelector('video') ? CLIP : PHOTO, hold - Date.now()));
    }

    el.addEventListener('pointerenter', function (e) { if (e.pointerType === 'mouse') { hover = true; clearTimeout(timer); } });
    el.addEventListener('pointerleave', function () { hover = false; plan(); });
    el.addEventListener('focusin', plan); el.addEventListener('focusout', function () { setTimeout(plan, 0); }); document.addEventListener('visibilitychange', plan);
    document.getElementById('viewer').addEventListener('close', plan);
    stage.addEventListener('pointerdown', function (e) { if (e.button) return; moved = false; drag = { x: e.clientX, at: pos, id: e.pointerId, v: 0, px: e.clientX, t: e.timeStamp }; clearTimeout(timer); });
    stage.addEventListener('pointermove', function (e) {
      if (!drag || e.pointerId !== drag.id) return; var dx = e.clientX - drag.x;
      if (!moved && Math.abs(dx) < 7) return; if (!moved) { moved = true; anim = null; stage.setPointerCapture(e.pointerId); stage.classList.add('dragging'); drag.at = pos; drag.x = e.clientX; dx = 0; }
      var dt = Math.max(1, e.timeStamp - drag.t); drag.v = 0.7 * drag.v + 0.3 * (e.clientX - drag.px) / dt; drag.px = e.clientX; drag.t = e.timeStamp; pos = drag.at - dx / width; draw();
    });
    function drop(e) { if (!drag || e.pointerId !== drag.id) return; var v = drag.v; drag = null; stage.classList.remove('dragging'); if (moved) { hold = Date.now() + 5000; turnTo(Math.round(pos - v * 220 / width), 550, out); } else plan(); }
    stage.addEventListener('pointerup', drop); stage.addEventListener('pointercancel', drop);
    stage.addEventListener('dragstart', function (e) { e.preventDefault(); });
    stage.addEventListener('click', function (e) {     // a drag is not a click; a click beside the front photo brings that side round
      if (moved) { e.preventDefault(); e.stopPropagation(); moved = false; return; }
      if (e.target.closest('.shot')) return; var r = stage.getBoundingClientRect(), x = e.clientX - r.left - r.width / 2; if (Math.abs(x) > width / 2) go(x > 0 ? 1 : -1, true);
    }, true);
    new ResizeObserver(layout).observe(stage);
    if ('IntersectionObserver' in window) new IntersectionObserver(function (es) { seen = es[es.length - 1].isIntersecting; clips(); plan(); }, { threshold: 0.4 }).observe(stage); else seen = true;
    motion.addEventListener && motion.addEventListener('change', function () { playing = !motion.matches; paint(); clips(); plan(); });
    layout(); settle();
  });
})();
