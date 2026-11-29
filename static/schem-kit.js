// Drawing kit for the Airside and Waterside schematics: everything sits on a 10 px grid, ducts and pipes are
// orthogonal polylines (a diagonal or an off-grid vertex throws), every pipe is drawn as an outline layer under a fill
// layer so tees and elbows join cleanly, and equipment icons are flat with ports on exact grid points. Labels carry a
// halo so they never fight a line. No inline styles; sizes and colours come from app.css. Browser global NfftSchem.
(function (root) {
  'use strict';

  const g = /** @type {any} */ (root);
  const G = 10;
  /** Stroke sizes by medium: trunk, branch and stub. The widths themselves live in app.css (.fa-p-o / .fa-p-i). */
  const SIZES = ['trunk', 'branch', 'stub'];

  /** @param {number} v */
  const snap = (v) => Math.round(v / G) * G;
  const onGrid = (/** @type {number} */ v) => Math.abs(v / G - Math.round(v / G)) < 1e-9;

  /**
   * Throws unless every vertex is on the grid and every segment is horizontal or vertical.
   * @param {[number, number][]} pts
   */
  function assertOrtho(pts) {
    if (!Array.isArray(pts) || pts.length < 2) throw new Error('a pipe needs two points');
    for (let i = 0; i < pts.length; i += 1) {
      if (!onGrid(pts[i][0]) || !onGrid(pts[i][1])) throw new Error(`off-grid vertex ${pts[i]}`);
      if (i && pts[i][0] !== pts[i - 1][0] && pts[i][1] !== pts[i - 1][1]) throw new Error(`diagonal segment ${pts[i - 1]} to ${pts[i]}`);
    }
  }
  const pathOf = (/** @type {[number, number][]} */ pts) => pts.map((p, i) => `${i ? 'L' : 'M'} ${p[0]} ${p[1]}`).join(' ');

  /**
   * @param {(tag: string, attrs?: any, ...kids: any[]) => any} s NfftDom.svg
   */
  function create(s) {
    const outer = s('g', { class: 'fa-pipes-out' });
    const inner = s('g', { class: 'fa-pipes-in' });
    const joints = s('g', { class: 'fa-joints' });
    /** @type {{ d: string, kind: string, size: string }[]} */
    const pipes = [];

    return {
      layers: { outer, inner, joints },
      pipes,
      /**
       * An orthogonal duct or pipe. Returns the path text for the particle guide.
       * @param {'duct'|'hws'|'hwr'} kind @param {'trunk'|'branch'|'stub'} size @param {[number, number][]} pts
       */
      pipe(kind, size, pts) {
        assertOrtho(pts);
        const d = pathOf(pts);
        outer.appendChild(s('path', { d, class: `fa-p-o ${kind} ${size}` }));
        inner.appendChild(s('path', { d, class: `fa-p-i ${kind} ${size}` }));
        pipes.push({ d, kind, size });
        return d;
      },
      /** A tee marker where a branch meets a trunk. @param {number} x @param {number} y @param {string} kind */
      tee(x, y, kind) {
        joints.appendChild(s('rect', { x: x - 2, y: y - 2, width: 4, height: 4, class: `fa-tee ${kind}` }));
      },
      /** Layers in drawing order: outlines, fills, tees. */
      pipeLayers() { return [outer, inner, joints]; },
    };
  }

  /** Label with a halo. @param {any} s @param {number} x @param {number} y @param {string} text @param {string} [cls] @param {'start'|'middle'|'end'} [anchor] */
  function label(s, x, y, text, cls, anchor) {
    return s('text', { x, y, class: `fa-lbl ${cls || ''}`, 'text-anchor': anchor || 'middle', text });
  }

  /** Reading chip: key above value, centred on (x, y), 80 x 30. @param {any} s @param {number} x @param {number} y @param {string} k @param {string} v @param {boolean} [hot] */
  function badge(s, x, y, k, v, hot) {
    return s('g', { class: `fa-badge${hot ? ' hot' : ''}` },
      s('rect', { x: x - 40, y: y - 15, width: 80, height: 30, rx: 5 }),
      s('text', { x, y: y - 3, 'text-anchor': 'middle', class: 'fa-badge-k', text: k }),
      s('text', { x, y: y + 11, 'text-anchor': 'middle', class: 'fa-badge-v', text: v }));
  }

  /** Angle for a blade or disc: 0 degrees open (along the flow), 90 shut. @param {number|null} pos */
  const angleFor = (pos) => (pos === null || pos === undefined ? 45 : 90 - 0.9 * Math.max(0, Math.min(100, pos)));

  /**
   * Damper: a frame on the duct with blades that stroke. Horizontal flow: frame 20 wide (along the flow) by 40 across;
   * vertical flow: 40 by 20. Ports are the middle of the two ends of the frame. Blades are along the flow when open.
   * @param {any} s @param {number} x @param {number} y centre @param {number|null} pos percent open @param {boolean} vertical flow runs up and down
   * @param {{ n?: number, len?: number, across?: number }} [o]
   */
  function damper(s, x, y, pos, vertical, o) {
    const n = (o && o.n) || 3;
    const across = (o && o.across) || 40;
    const along = 20;
    const len = (o && o.len) || 12;
    const w = vertical ? across : along;
    const h = vertical ? along : across;
    const kids = [s('rect', { x: x - w / 2, y: y - h / 2, width: w, height: h, rx: 2, class: 'fa-frame' })];
    /** @type {[Element, number, number][]} */
    const blades = [];
    for (let i = 0; i < n; i += 1) {
      const at = -across / 2 + (across * (i + 0.5)) / n;
      const bx = vertical ? x + at : x;
      const by = vertical ? y : y + at;
      const bl = vertical
        ? s('line', { x1: bx, y1: by - len / 2, x2: bx, y2: by + len / 2, class: 'fa-blade' })
        : s('line', { x1: bx - len / 2, y1: by, x2: bx + len / 2, y2: by, class: 'fa-blade' });
      kids.push(bl);
      blades.push([bl, bx, by]);
    }
    const ports = vertical ? { a: [x, y - along / 2], b: [x, y + along / 2] } : { a: [x - along / 2, y], b: [x + along / 2, y] };
    return { el: s('g', { class: 'fa-damper' }, ...kids), blades, target: angleFor(pos), ports };
  }

  /**
   * Butterfly valve: a 20 px body on the pipe with a disc that strokes (along the flow open, across shut).
   * Ports are the middle of its two sides.
   * @param {any} s @param {number} x @param {number} y centre @param {number|null} pos percent open @param {boolean} vertical pipe runs up and down @param {string} [cls]
   */
  function valve(s, x, y, pos, vertical, cls) {
    const disc = vertical
      ? s('line', { x1: x, y1: y - 6, x2: x, y2: y + 6, class: 'fa-disc' })
      : s('line', { x1: x - 6, y1: y, x2: x + 6, y2: y, class: 'fa-disc' });
    const body = vertical
      ? s('rect', { x: x - 10, y: y - 10, width: 20, height: 20, rx: 3, class: 'fa-vbody' })
      : s('rect', { x: x - 10, y: y - 10, width: 20, height: 20, rx: 3, class: 'fa-vbody' });
    const ports = vertical ? { a: [x, y - 10], b: [x, y + 10] } : { a: [x - 10, y], b: [x + 10, y] };
    return { el: s('g', { class: `fa-valve ${cls || ''}` }, body, disc), disc, target: angleFor(pos), ports, cx: x, cy: y };
  }

  /**
   * One floor of terminals laid out left to right: a closed group takes one node slot of width nodeW, an open group
   * one slot of width pitch per box. Returns each slot's left edge, width, centre and (open) box centres.
   * @param {{ key: string, label: string, boxes: any[] }[]} groups @param {(key: string) => boolean} isOpen
   * @param {number} x0 left edge @param {number} pitch box pitch @param {number} nodeW closed group width
   */
  function groupRow(groups, isOpen, x0, pitch, nodeW) {
    let x = x0;
    const slots = groups.map((gr) => {
      const open = isOpen(gr.key);
      const w = open ? gr.boxes.length * pitch : nodeW;
      const slot = { ...gr, open, x, w, cx: x + w / 2, xs: open ? gr.boxes.map((/** @type {any} */ _b, /** @type {number} */ i) => x + pitch * i + pitch / 2) : [] };
      x += w;
      return slot;
    });
    const firstCx = slots.length ? (slots[0].open ? slots[0].xs[0] : slots[0].cx) : x0;
    const last = slots[slots.length - 1];
    const lastCx = last ? (last.open ? last.xs[last.xs.length - 1] : last.cx) : x0;
    return { slots, end: x, firstCx, lastCx };
  }

  /**
   * Status chips: one 10 px square per terminal, `perRow` to a row, each with its own class and tooltip.
   * @param {any} s @param {number} x @param {number} y @param {{ cls: string, title: string }[]} items @param {number} perRow
   */
  function chips(s, x, y, items, perRow) {
    return s('g', { class: 'fa-chips' }, ...items.map((it, i) => s('rect', { x: x + (i % perRow) * 12, y: y + Math.floor(i / perRow) * 12, width: 10, height: 10, rx: 2, class: `fa-chip ${it.cls}` }, s('title', { text: it.title }))));
  }

  /**
   * A clickable SVG group (mouse, touch and keyboard): role button, focusable, Enter or Space acts like a click.
   * @param {any} s @param {string} cls @param {string} label @param {() => void} act @param {...any} kids
   */
  function hit(s, cls, label, act, ...kids) {
    return s('g', {
      class: `fa-hit ${cls || ''}`, role: 'button', tabindex: '0', 'aria-label': label,
      onclick: (/** @type {Event} */ e) => { e.stopPropagation(); act(); },
      onkeydown: (/** @type {KeyboardEvent} */ e) => { if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); act(); } },
    }, s('title', { text: label }), ...kids);
  }

  g.NfftSchem = { G, SIZES, snap, assertOrtho, pathOf, create, label, badge, damper, valve, angleFor, groupRow, chips, hit };
})(globalThis);
