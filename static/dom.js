// Small DOM, SVG, format and chart helpers for the page. Browser global NfftDom.
(function (root) {
  'use strict';

  const SVG_NS = 'http://www.w3.org/2000/svg';

  /**
   * @param {Element} node
   * @param {Record<string, any>} attrs
   * @param {boolean} svg
   */
  function setAttrs(node, attrs, svg) {
    for (const [key, value] of Object.entries(attrs || {})) {
      if (value === undefined || value === null || value === false) continue;
      if (key === 'text') node.textContent = String(value);
      else if (key === 'class') node.setAttribute('class', String(value));
      else if (key === 'dataset') Object.assign(/** @type {HTMLElement} */ (node).dataset, value);
      else if (key.startsWith('on') && typeof value === 'function') node.addEventListener(key.slice(2), value);
      else if (key === 'style') throw new Error('inline styles are blocked by the page CSP');
      else if (!svg && key in node && typeof value !== 'string') /** @type {any} */ (node)[key] = value;
      else node.setAttribute(key, value === true ? '' : String(value));
    }
  }

  /**
   * @param {string} tag
   * @param {Record<string, any>} [attrs]
   * @param {...any} children
   */
  function el(tag, attrs, ...children) {
    const node = document.createElement(tag);
    setAttrs(node, attrs || {}, false);
    append(node, children);
    return node;
  }

  /**
   * @param {string} tag
   * @param {Record<string, any>} [attrs]
   * @param {...any} children
   */
  function svg(tag, attrs, ...children) {
    const node = document.createElementNS(SVG_NS, tag);
    setAttrs(node, attrs || {}, true);
    append(node, children);
    return node;
  }

  /**
   * @param {Node} node
   * @param {any[]} children
   */
  function append(node, children) {
    for (const child of children.flat()) {
      if (child === null || child === undefined || child === false) continue;
      node.appendChild(typeof child === 'string' || typeof child === 'number' ? document.createTextNode(String(child)) : child);
    }
  }

  /**
   * @param {Element | null} node
   * @param {...any} children
   */
  function fill(node, ...children) {
    if (!node) return;
    node.replaceChildren();
    append(node, children);
  }

  /**
   * @param {number} ms
   */
  function duration(ms) {
    if (!Number.isFinite(ms) || ms <= 0) return '0 min';
    const minutes = Math.round(ms / 60000);
    if (minutes < 60) return `${minutes} min`;
    const h = Math.floor(minutes / 60);
    const m = minutes % 60;
    return m ? `${h} h ${m} min` : `${h} h`;
  }

  const UNIT_TEXT = { PERCENT: '%', PERCENT_RH: '%RH', DEG_C: '°C', DEG_F: '°F', PA: 'Pa', 'IN_H2O': 'inH₂O', 'M3-PER-SEC': 'm³/s', 'FT3-PER-MIN': 'cfm', 'L-PER-SEC': 'L/s', UNITLESS: '' };

  /**
   * QUDT local name to a short display unit.
   * @param {string | null | undefined} unit
   */
  function unitText(unit) {
    if (!unit) return '';
    const local = String(unit).replace(/^unit:/, '');
    return Object.prototype.hasOwnProperty.call(UNIT_TEXT, local) ? /** @type {Record<string, string>} */ (UNIT_TEXT)[local] : local;
  }

  /**
   * @param {any} value
   * @param {string | null | undefined} unit
   */
  function valueText(value, unit) {
    if (value === true) return 'on';
    if (value === false) return 'off';
    if (value === null || value === undefined) return 'none';
    const u = unitText(unit);
    return u ? `${value} ${u}` : String(value);
  }

  // Chart themes: Open-FDD's theme.js (static/vendor/open-fdd/theme.js, v5.0.22) registers ofdd-light and ofdd-dark
  // when the page loads, so both apps draw charts from one theme table. This file only picks the active one.
  /** @type {Map<Element, any>} */
  const charts = new Map();

  function themeName() {
    return document.documentElement.dataset.theme === 'dark' ? 'dark' : 'light';
  }

  /**
   * @param {string} name
   */
  function cssVar(name) {
    return getComputedStyle(document.documentElement).getPropertyValue(name).trim();
  }

  /**
   * Draw an ECharts option into a host element with the Open-FDD theme (SVG renderer). Returns false when ECharts is
   * not loaded.
   * @param {HTMLElement | null} host
   * @param {any} option
   */
  function chart(host, option) {
    const ec = /** @type {any} */ (root).echarts;
    if (!host || !ec) return false;
    const theme = `ofdd-${themeName()}`;
    let entry = charts.get(host);
    if (!entry || entry.theme !== theme) {
      if (entry) entry.instance.dispose();
      entry = { theme, instance: ec.init(host, theme, { renderer: 'svg' }) };
      charts.set(host, entry);
    }
    entry.instance.setOption(option, true);
    host.classList.add('rendered');
    return true;
  }

  root.addEventListener('resize', () => {
    for (const entry of charts.values()) entry.instance.resize();
  });

  root.NfftDom = { el, svg, fill, duration, unitText, valueText, chart, cssVar, themeName };
})(globalThis);
