/**
 * Download IDF control for the simulator dashboard. Shown only for the EnergyPlus co-sim engine; the IDF comes from
 * the co-sim worker through the admin hook (action cosim_model), because the page's CSP allows connect-src 'self' only.
 * gate() is pure and decides what is shown; mount() builds the control. The hash shown is the SHA-256 the admin hook
 * computed over the bytes and checked against the worker's.
 */
(function (root, factory) {
  if (typeof module === 'object' && module.exports) module.exports = factory();
  else /** @type {any} */ (root).NfIdfDownload = factory();
}(typeof self !== 'undefined' ? self : this, function () {
  'use strict';

  /** Why the button is not offered, by admin code. */
  const NOTES = Object.freeze({
    js: 'IDF download needs the EnergyPlus co-sim engine; the JS teaching plant has no IDF.',
    fake: 'IDF download needs the EnergyPlus co-sim engine; the fake co-sim is a test double with no model.',
    external: 'IDF download needs a service that reports a live EnergyPlus engine.',
    unknown: 'Simulator engine not reported yet; IDF download waits for it.',
    no_cosim_url: 'IDF download is off: the cosimUrl app option is empty.',
    worker_lacks_model_download: 'The co-sim worker does not offer model download (no model_download capability).',
    no_capabilities: 'The co-sim worker did not report its capabilities.',
    worker_unreachable: 'The co-sim worker did not answer.',
    idf_sha256_mismatch: 'The IDF bytes do not match the SHA-256 the worker reported; not offered.',
    idf_sha256_not_reported: 'The worker did not report the IDF SHA-256; not offered.',
    idf_too_large: 'The IDF is larger than the admin hook relays.',
    demo_no_worker: 'Demo mode has no co-sim worker, so there is no IDF to download.',
  });

  /** @param {any} code @returns {string|undefined} */
  const noteOf = (code) => /** @type {Record<string, string>} */ (NOTES)[String(code)];

  /**
   * @param {string} engineKind overview-model engine kind
   * @param {any} info admin cosim_model op info answer, or null while it loads
   * @returns {{ show: boolean, enabled: boolean, note: string, version: string|null, sha256: string|null }}
   */
  function gate(engineKind, info) {
    const none = { version: null, sha256: null };
    if (engineKind !== 'energyplus') return { show: false, enabled: false, note: noteOf(engineKind) || NOTES.unknown, ...none };
    if (!info) return { show: true, enabled: false, note: 'Checking the co-sim worker for the model IDF...', ...none };
    if (!info.ok) return { show: true, enabled: false, note: noteOf(info.code) || `IDF not available (${String(info.code || 'error')}).`, ...none };
    return { show: true, enabled: true, note: '', version: info.energyplus_version || null, sha256: info.sha256 || null };
  }

  /** @type {Map<string, any>} admin info answers per model id, so a re-render does not ask again */
  const cache = new Map();

  /**
   * @param {{ el: (tag: string, attrs?: any, ...kids: any[]) => HTMLElement }} d
   * @param {any} api page api (cosimModel)
   * @param {{ kind: string, model?: string } | null} engine
   * @param {() => void} [rerender]
   */
  function mount(d, api, engine, rerender) {
    const kind = engine ? engine.kind : 'unknown';
    const model = engine && engine.model ? String(engine.model) : '';
    if (kind === 'energyplus' && model && !cache.has(model) && api && api.cosimModel) {
      cache.set(model, null);
      Promise.resolve(api.cosimModel('info', { model })).then((r) => { cache.set(model, r); if (rerender) rerender(); },
        (err) => { cache.set(model, { ok: false, code: String((err && err.message) || err) }); if (rerender) rerender(); });
    }
    const g = gate(kind, model ? cache.get(model) : (kind === 'energyplus' ? { ok: false, code: 'model id not reported' } : null));
    if (!g.show) return d.el('span', { class: 'muted idf-note', text: ` ${g.note}` });
    const btn = /** @type {HTMLButtonElement} */ (d.el('button', { type: 'button', class: 'btn idf-btn', text: 'Download IDF', title: g.enabled ? `SHA-256 ${g.sha256}` : g.note }));
    btn.disabled = !g.enabled;
    btn.addEventListener('click', async () => {
      btn.disabled = true;
      try {
        const r = await api.cosimModel('idf', { model });
        if (!r || !r.ok || typeof r.text !== 'string') throw new Error(noteOf(r && r.code) || 'IDF download failed');
        if (r.sha256 !== g.sha256) throw new Error('The IDF changed on the worker since the hash was shown; reload.');
        const url = URL.createObjectURL(new Blob([r.text], { type: 'text/plain' }));
        const a = /** @type {HTMLAnchorElement} */ (d.el('a', { href: url, download: `${model}.idf` }));
        document.body.appendChild(a);
        a.click();
        a.remove();
        setTimeout(() => URL.revokeObjectURL(url), 1000);
      } catch (err) {
        btn.title = String((err && /** @type {any} */ (err).message) || err);
      } finally {
        btn.disabled = false;
      }
    });
    const meta = g.enabled ? `EnergyPlus ${g.version || 'version not reported'} · SHA-256 ${String(g.sha256).slice(0, 12)}...` : g.note;
    return d.el('span', { class: 'idf' }, btn, d.el('span', { class: 'muted idf-meta', title: g.sha256 || '', text: ` ${meta}` }));
  }

  return { gate, mount, NOTES };
}));
