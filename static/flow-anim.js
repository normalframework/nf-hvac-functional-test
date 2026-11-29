// Flow animation for the Airside and Waterside schematics, plain DOM and SVG, CSP safe (attributes only, no inline
// style). Particles ride SVG paths: speed follows the flow fraction, colour follows the fluid temperature. Fans and
// pumps spin with their speed, damper blades and valve stems stroke toward their position. State (particle phase,
// rotor angle, blade angle) is kept per key, so a re-render every poll continues the motion instead of restarting.
// Reduced motion (OS setting or the page's) draws particles in place and does not animate. Browser global NfftFlowAnim.
(function (root) {
  'use strict';

  const g = /** @type {any} */ (root);
  const NS = 'http://www.w3.org/2000/svg';

  /** Temperature to colour: cold blue through neutral to hot red, over [lo, hi] °C. @param {number|null} t @param {number} lo @param {number} hi */
  function tempColor(t, lo = 10, hi = 35) {
    if (t === null || t === undefined || !Number.isFinite(t)) return '#9aa3b5';
    const f = Math.max(0, Math.min(1, (t - lo) / (hi - lo)));
    const hue = Math.round(215 - 215 * f);
    const sat = 70 + Math.round(20 * Math.abs(f - 0.5) * 2);
    return `hsl(${hue}, ${sat}%, ${f > 0.4 && f < 0.6 ? 62 : 56}%)`;
  }

  /** Hot-water colour: amber when cool, red when hot (35 to 75 °C by default). @param {number|null} t */
  function waterColor(t, lo = 35, hi = 75) {
    if (t === null || t === undefined || !Number.isFinite(t)) return '#9aa3b5';
    const f = Math.max(0, Math.min(1, (t - lo) / (hi - lo)));
    return `hsl(${Math.round(52 - 50 * f)}, 90%, ${Math.round(62 - 8 * f)}%)`;
  }

  const reduced = () => {
    try {
      if (root.document && root.document.documentElement.getAttribute('data-reduced-motion') === 'true') return true;
      return Boolean(root.matchMedia && root.matchMedia('(prefers-reduced-motion: reduce)').matches);
    } catch {
      return false;
    }
  };

  /** Shared memory across renders, keyed by stream / rotor / blade id. */
  /** @type {Map<string, number>} */
  const phase = new Map();
  /** @type {Map<string, number>} */
  const angle = new Map();

  /**
   * One animation engine per SVG. Call stream/rotor/blade while building the SVG, then start().
   */
  function engine() {
    /** @type {{ key: string, path: SVGPathElement, dots: SVGCircleElement[], speed: number, len: number, spacing: number }[]} */
    const streams = [];
    /** @type {{ key: string, el: Element, cx: number, cy: number, rps: number }[]} */
    const rotors = [];
    /** @type {{ key: string, el: Element, cx: number, cy: number, target: number }[]} */
    const blades = [];
    let raf = 0;
    let last = 0;
    let running = false;

    /**
     * Particles along a path.
     * @param {string} key stable id
     * @param {SVGPathElement} path the duct or pipe centreline (already in the SVG)
     * @param {SVGGElement} layer where the dots go
     * @param {{ frac: number, color: string, r?: number, spacing?: number, max?: number }} o frac 0..1+ of design flow
     */
    function stream(key, path, layer, o) {
      const frac = Math.max(0, Number(o.frac) || 0);
      const spacing = o.spacing || 26;
      let len = 0;
      try { len = path.getTotalLength(); } catch { len = 0; }
      if (!len) return;
      const n = Math.max(2, Math.min(o.max || 60, Math.floor(len / spacing)));
      /** @type {SVGCircleElement[]} */
      const dots = [];
      for (let i = 0; i < n; i += 1) {
        const c = /** @type {SVGCircleElement} */ (root.document.createElementNS(NS, 'circle'));
        c.setAttribute('r', String(o.r || 2.6));
        c.setAttribute('fill', o.color);
        c.setAttribute('class', `fa-dot${frac < 0.02 ? ' still' : ''}`);
        layer.appendChild(c);
        dots.push(c);
      }
      // Pixels per second: a floor so a trickle is still visible, then proportional to the flow.
      const speed = frac < 0.02 ? 0 : 12 + 110 * Math.min(1.3, frac);
      streams.push({ key, path, dots, speed, len, spacing: len / n });
      place(streams[streams.length - 1]);
    }

    /** @param {{ key: string, path: SVGPathElement, dots: SVGCircleElement[], len: number, spacing: number }} s */
    function place(s) {
      const off = phase.get(s.key) || 0;
      s.dots.forEach((c, i) => {
        const at = (off + i * s.spacing) % s.len;
        const p = s.path.getPointAtLength(at);
        c.setAttribute('cx', p.x.toFixed(1));
        c.setAttribute('cy', p.y.toFixed(1));
      });
    }

    /** A fan or pump rotor. rps: revolutions per second. @param {string} key @param {Element} el @param {number} cx @param {number} cy @param {number} rps */
    function rotor(key, el, cx, cy, rps) {
      rotors.push({ key, el, cx, cy, rps: Math.max(0, rps) });
      el.setAttribute('transform', `rotate(${(angle.get(key) || 0).toFixed(1)} ${cx} ${cy})`);
    }

    /** A damper blade or valve stem, rotated to `target` degrees (eased). @param {string} key @param {Element} el @param {number} cx @param {number} cy @param {number} target */
    function blade(key, el, cx, cy, target) {
      const from = angle.has(key) ? /** @type {number} */ (angle.get(key)) : target;
      blades.push({ key, el, cx, cy, target });
      el.setAttribute('transform', `rotate(${from.toFixed(1)} ${cx} ${cy})`);
      if (!angle.has(key)) angle.set(key, target);
    }

    /** @param {number} now */
    function frame(now) {
      if (!running) return;
      const dt = last ? Math.min(0.1, (now - last) / 1000) : 0;
      last = now;
      for (const s of streams) {
        if (!s.speed) continue;
        phase.set(s.key, ((phase.get(s.key) || 0) + s.speed * dt) % s.len);
        place(s);
      }
      for (const r of rotors) {
        if (!r.rps) continue;
        const a = ((angle.get(r.key) || 0) + 360 * r.rps * dt) % 360;
        angle.set(r.key, a);
        r.el.setAttribute('transform', `rotate(${a.toFixed(1)} ${r.cx} ${r.cy})`);
      }
      for (const b of blades) {
        const cur = angle.has(b.key) ? /** @type {number} */ (angle.get(b.key)) : b.target;
        if (Math.abs(cur - b.target) < 0.2) continue;
        const a = cur + (b.target - cur) * Math.min(1, dt * 1.6);
        angle.set(b.key, a);
        b.el.setAttribute('transform', `rotate(${a.toFixed(1)} ${b.cx} ${b.cy})`);
      }
      raf = root.requestAnimationFrame(frame);
    }

    return {
      stream,
      rotor,
      blade,
      start() {
        if (running || reduced() || !root.requestAnimationFrame) {
          for (const b of blades) { angle.set(b.key, b.target); b.el.setAttribute('transform', `rotate(${b.target} ${b.cx} ${b.cy})`); }
          return;
        }
        running = true;
        last = 0;
        raf = root.requestAnimationFrame(frame);
      },
      stop() {
        running = false;
        if (raf && root.cancelAnimationFrame) root.cancelAnimationFrame(raf);
        raf = 0;
      },
      counts: () => ({ streams: streams.length, dots: streams.reduce((t, s) => t + s.dots.length, 0), rotors: rotors.length, blades: blades.length }),
    };
  }

  g.NfftFlowAnim = { engine, tempColor, waterColor, reduced };
})(globalThis);
