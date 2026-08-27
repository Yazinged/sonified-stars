// ui.js — DOM wiring: opening, top bar, hover preview, detail panel, tray,
// cluster/sweep bars, search, settings, how-it-works, capture, toasts, keyboard, touch.
import { sampleCurve } from './lightcurve.js';

const $ = (id) => document.getElementById(id);
const fmtFeh = (v) => (v === null || v === undefined ? '—' : `${v < 0 ? '−' : ''}${Math.abs(v).toFixed(2)}`);

export function createUI({ actions, state, settings, clock, engine, renderer, mapping, cluster, sweep, TEST }) {
  const el = {
    intro: $('intro'), btnEnter: $('btnEnter'), btnHowIntro: $('btnHowIntro'), loadStatus: $('loadStatus'), introLine: $('introLine'),
    btnPlay: $('btnPlay'), btnSweep: $('btnSweep'), btnCluster: $('btnCluster'), btnScience: $('btnScience'), btnSearch: $('btnSearch'), btnSettings: $('btnSettings'), btnShot: $('btnShot'), btnHow: $('btnHow'),
    tooltip: $('tooltip'), tipId: $('tipId'), tipType: $('tipType'), tipPeriod: $('tipPeriod'), tipAmp: $('tipAmp'), tipFeh: $('tipFeh'), tipCurve: $('tipCurve'),
    detail: $('detail'), btnDetailClose: $('btnDetailClose'), detailId: $('detailId'), detailType: $('detailType'), detailPeriod: $('detailPeriod'), detailAmp: $('detailAmp'), detailFeh: $('detailFeh'),
    detailCurve: $('detailCurve'), detailPhase: $('detailPhase'), detailState: $('detailState'), mapPitch: $('mapPitch'), mapIntensity: $('mapIntensity'), mapTimbre: $('mapTimbre'), mapCycle: $('mapCycle'), detailWave: $('detailWave'),
    btnDetailAdd: $('btnDetailAdd'), btnDetailSolo: $('btnDetailSolo'), btnDetailMute: $('btnDetailMute'), btnDetailFly: $('btnDetailFly'),
    tray: $('tray'), trayCount: $('trayCount'), chips: $('chips'), btnRandom: $('btnRandom'), btnPresets: $('btnPresets'), presetMenu: $('presetMenu'), btnReplay: $('btnReplay'), btnClear: $('btnClear'),
    clusterBar: $('clusterBar'), clusterHeard: $('clusterHeard'), btnClusterStop: $('btnClusterStop'),
    sweepBar: $('sweepBar'), sweepProgress: $('sweepProgress'), sweepReadout: $('sweepReadout'), btnSweepStop: $('btnSweepStop'),
    search: $('search'), searchInput: $('searchInput'), searchResults: $('searchResults'),
    settings: $('settings'), masterVol: $('masterVol'), masterVolVal: $('masterVolVal'), metalHarm: $('metalHarm'),
    how: $('how'), btnHowClose: $('btnHowClose'), capture: $('capture'), btnCaptureClose: $('btnCaptureClose'), captureImg: $('captureImg'), captureSummary: $('captureSummary'), captureDownload: $('captureDownload'), btnCaptureCopy: $('btnCaptureCopy'),
    toasts: $('toasts'), announce: $('announce'), canvas: $('field'),
  };
  const missing = Object.entries(el).filter(([, v]) => !v).map(([k]) => k);
  if (missing.length) console.warn('UI: missing elements', missing);

  const tipCtx = el.tipCurve.getContext('2d'); const dCtx = el.detailCurve.getContext('2d'); const wCtx = el.detailWave.getContext('2d');
  const coarse = window.matchMedia && window.matchMedia('(pointer: coarse)').matches;
  let searchIdx = -1; let searchList = [];

  // ---------- helpers ----------
  function toast(msg, warn = false, ms = 3800) {
    const t = document.createElement('div'); t.className = `toast${warn ? ' is-warn' : ''}`; t.textContent = msg; el.toasts.appendChild(t);
    requestAnimationFrame(() => t.classList.add('is-on'));
    setTimeout(() => { t.classList.remove('is-on'); setTimeout(() => t.remove(), 300); }, ms);
  }
  function announce(msg) { el.announce.textContent = ''; setTimeout(() => { el.announce.textContent = msg; }, 30); }
  function setPressed(btn, on) { btn.setAttribute('aria-pressed', on ? 'true' : 'false'); }
  function segSync(container, attr, value) { container.querySelectorAll(`[data-${attr}]`).forEach((b) => setPressed(b, b.dataset[attr] === String(value))); }
  function closePopovers(except) {
    for (const p of [el.search, el.settings]) if (p !== except) { p.hidden = true; }
    setPressed(el.btnSearch, false); el.btnSearch.setAttribute('aria-expanded', 'false');
    setPressed(el.btnSettings, false); el.btnSettings.setAttribute('aria-expanded', 'false');
    el.presetMenu.hidden = true; el.btnPresets.setAttribute('aria-expanded', 'false');
  }
  function togglePopover(p, btn) {
    const open = p.hidden; closePopovers(p); p.hidden = !open; setPressed(btn, open); btn.setAttribute('aria-expanded', open ? 'true' : 'false');
    return open;
  }

  // ---------- opening ----------
  function setLoadStatus(txt) { el.loadStatus.textContent = txt; }
  function enableEnter() { el.btnEnter.disabled = false; }
  function onEntered() {
    el.intro.classList.add('is-hiding'); setTimeout(() => { el.intro.hidden = true; }, 800);
    el.tray.hidden = false; syncSelection();
    setTimeout(() => { el.introLine.classList.add('is-on'); }, 500);
    setTimeout(() => { el.introLine.classList.remove('is-on'); }, TEST ? 1200 : 5200);
    el.btnSweep.focus({ preventScroll: true }); el.btnSweep.blur();
  }
  el.btnEnter.addEventListener('click', () => actions.enter());
  el.btnHowIntro.addEventListener('click', () => openHow());

  // ---------- top bar ----------
  el.btnPlay.addEventListener('click', () => actions.togglePause());
  el.btnSweep.addEventListener('click', () => actions.toggleSweep());
  el.btnCluster.addEventListener('click', () => actions.toggleCluster());
  el.btnScience.addEventListener('click', () => actions.toggleScience());
  el.btnSearch.addEventListener('click', () => { if (togglePopover(el.search, el.btnSearch)) { el.searchInput.value = ''; renderSearch([]); el.searchInput.focus(); } });
  el.btnSettings.addEventListener('click', () => togglePopover(el.settings, el.btnSettings));
  el.btnShot.addEventListener('click', () => capture());
  el.btnHow.addEventListener('click', () => openHow());
  function syncTop() {
    setPressed(el.btnScience, state.science);
    el.btnPlay.setAttribute('aria-label', state.paused ? 'Play' : 'Pause'); el.btnPlay.title = state.paused ? 'Play (Space)' : 'Pause (Space)';
    setPressed(el.btnPlay, state.paused);
  }
  function syncMode() {
    const m = state.mode;
    setPressed(el.btnCluster, m === 'cluster'); setPressed(el.btnSweep, m === 'sweep');
    el.clusterBar.hidden = m !== 'cluster'; el.sweepBar.hidden = m !== 'sweep';
    requestAnimationFrame(() => { el.clusterBar.classList.toggle('is-on', m === 'cluster'); el.sweepBar.classList.toggle('is-on', m === 'sweep'); });
    el.tray.hidden = m !== 'free' || !state.entered;
    if (m === 'cluster') { closeDetailOnly(); announce('Play the cluster: the whole population, up to 16 voices cycling through period bins.'); }
    if (m === 'sweep') announce('Sweep: scanning the population from short to long periods.');
  }

  // ---------- cluster & sweep bars ----------
  el.clusterBar.addEventListener('click', (e) => {
    const b = e.target.closest('button'); if (!b) return;
    if (b.dataset.density) { cluster.setOption('density', b.dataset.density); segSync(el.clusterBar, 'density', b.dataset.density); }
    if (b.dataset.ctime) { cluster.setOption('time', b.dataset.ctime); segSync(el.clusterBar, 'ctime', b.dataset.ctime); }
    if (b.dataset.cspace) { cluster.setOption('space', b.dataset.cspace); segSync(el.clusterBar, 'cspace', b.dataset.cspace); }
  });
  el.btnClusterStop.addEventListener('click', () => actions.stopCluster());
  el.btnSweepStop.addEventListener('click', () => actions.stopSweep());

  // ---------- settings ----------
  el.masterVol.addEventListener('input', () => { const v = +el.masterVol.value; el.masterVolVal.textContent = String(v); actions.setMaster(v / 100); });
  el.settings.addEventListener('click', (e) => {
    const b = e.target.closest('button'); if (!b) return;
    if (b.dataset.pitch) { actions.setQuantize(b.dataset.pitch === 'quantized'); segSync(el.settings, 'pitch', b.dataset.pitch); }
    if (b.dataset.tscale) { actions.setTimeScale(+b.dataset.tscale); segSync(el.settings, 'tscale', b.dataset.tscale); }
    if (b.dataset.space) { actions.setSpace(b.dataset.space); segSync(el.settings, 'space', b.dataset.space); }
  });
  el.metalHarm.addEventListener('change', () => { actions.setMetalHarmonics(el.metalHarm.checked); if (el.metalHarm.checked) toast('Metallicity harmonics on — an artistic mapping: [Fe/H] nudges filter brightness. Metallicity has no sound.'); });

  // ---------- how it works / capture ----------
  function openHow() { el.how.hidden = false; requestAnimationFrame(() => el.how.classList.remove('is-hiding')); el.btnHow.setAttribute('aria-expanded', 'true'); el.btnHowClose.focus(); }
  function closeHow() { el.how.classList.add('is-hiding'); el.btnHow.setAttribute('aria-expanded', 'false'); setTimeout(() => { el.how.hidden = true; }, 400); }
  el.btnHowClose.addEventListener('click', closeHow);
  el.how.addEventListener('click', (e) => { if (e.target === el.how) closeHow(); });
  function capture() {
    try {
      const { dataURL, summary } = actions.capture();
      el.captureImg.src = dataURL; el.captureSummary.textContent = summary; el.captureDownload.href = dataURL;
      el.capture.hidden = false; requestAnimationFrame(() => el.capture.classList.remove('is-hiding'));
    } catch (e) { toast('Could not capture the field in this browser.', true); }
  }
  function closeCapture() { el.capture.classList.add('is-hiding'); setTimeout(() => { el.capture.hidden = true; }, 400); }
  el.btnCaptureClose.addEventListener('click', closeCapture);
  el.capture.addEventListener('click', (e) => { if (e.target === el.capture) closeCapture(); });
  el.btnCaptureCopy.addEventListener('click', async () => {
    try { await navigator.clipboard.writeText(el.captureSummary.textContent); toast('Summary copied.'); } catch (e) { toast('Clipboard unavailable — the summary is shown above.', true); }
  });

  // ---------- search ----------
  function renderSearch(list) {
    searchList = list; searchIdx = list.length ? 0 : -1; el.searchResults.innerHTML = '';
    if (!el.searchInput.value.trim()) { const li = document.createElement('li'); li.className = 'search-empty'; li.textContent = 'Try S0042, RRc, or a Gaia source id'; el.searchResults.appendChild(li); return; }
    if (!list.length) { const li = document.createElement('li'); li.className = 'search-empty'; li.textContent = 'No matching stars'; el.searchResults.appendChild(li); return; }
    list.slice(0, 8).forEach((s, i) => {
      const li = document.createElement('li'); li.setAttribute('role', 'option'); li.setAttribute('aria-selected', i === 0 ? 'true' : 'false');
      li.innerHTML = `<span class="mono">${s.id}</span><span class="sub">${s.subtype} · ${s.period.toFixed(3)} d · ${s.amplitude.toFixed(2)} mag</span>`;
      li.addEventListener('click', () => chooseSearch(s)); el.searchResults.appendChild(li);
    });
    if (list.length > 8) { const li = document.createElement('li'); li.className = 'search-empty'; li.textContent = `${list.length - 8} more — keep typing`; el.searchResults.appendChild(li); }
  }
  function chooseSearch(s) { closePopovers(); actions.flyTo(s); actions.addVoice(s, { focus: true }); }
  el.searchInput.addEventListener('input', () => renderSearch(actions.search(el.searchInput.value)));
  el.searchInput.addEventListener('keydown', (e) => {
    if (e.key === 'ArrowDown' || e.key === 'ArrowUp') { e.preventDefault(); if (!searchList.length) return; searchIdx = (searchIdx + (e.key === 'ArrowDown' ? 1 : -1) + Math.min(8, searchList.length)) % Math.min(8, searchList.length); el.searchResults.querySelectorAll('[role=option]').forEach((li, i) => li.setAttribute('aria-selected', i === searchIdx ? 'true' : 'false')); }
    else if (e.key === 'Enter') { if (searchIdx >= 0 && searchList[searchIdx]) chooseSearch(searchList[searchIdx]); }
    else if (e.key === 'Escape') { closePopovers(); el.btnSearch.focus(); }
    e.stopPropagation();
  });

  // ---------- tray ----------
  el.btnRandom.addEventListener('click', () => actions.randomConstellation());
  el.btnReplay.addEventListener('click', () => actions.replay());
  el.btnClear.addEventListener('click', () => actions.clearAll({ announce: 'Cleared: all voices stopped.' }));
  el.btnPresets.addEventListener('click', () => { const open = el.presetMenu.hidden; closePopovers(); el.presetMenu.hidden = !open; el.btnPresets.setAttribute('aria-expanded', open ? 'true' : 'false'); });
  el.presetMenu.addEventListener('click', (e) => { const b = e.target.closest('[data-preset]'); if (!b) return; el.presetMenu.hidden = true; el.btnPresets.setAttribute('aria-expanded', 'false'); actions.applyPreset(b.dataset.preset); });
  function syncSelection() {
    const sel = state.selected; el.trayCount.textContent = String(sel.length);
    el.tray.classList.toggle('is-empty', sel.length === 0);
    el.chips.innerHTML = '';
    for (const s of sel) {
      const c = document.createElement('div'); c.className = `chip${s === state.focus ? ' is-focus' : ''}${s._muted ? ' is-muted' : ''}${s._solo ? ' is-solo' : ''}`; c.setAttribute('role', 'listitem');
      const col = chipColor(s);
      c.innerHTML = `<span class="chip-dot" style="background:${col};color:${col}"></span><button class="chip-id" type="button" title="Show ${s.id}">${s.id}</button><span class="chip-type">${s.subtype}</span>` +
        `<button class="chip-ctl" type="button" data-act="mute" aria-pressed="${s._muted ? 'true' : 'false'}" title="Mute">M</button><button class="chip-ctl" type="button" data-act="solo" aria-pressed="${s._solo ? 'true' : 'false'}" title="Solo">S</button><button class="chip-ctl is-x" type="button" data-act="remove" title="Remove" aria-label="Remove ${s.id}">×</button>`;
      c.querySelector('.chip-id').addEventListener('click', () => actions.focusStar(s));
      c.addEventListener('click', (e) => { const b = e.target.closest('[data-act]'); if (!b) return; if (b.dataset.act === 'mute') actions.setMute(s, !s._muted); if (b.dataset.act === 'solo') actions.setSolo(s, !s._solo); if (b.dataset.act === 'remove') actions.removeVoice(s); });
      el.chips.appendChild(c);
    }
    if (!sel.length && state.entered) { const h = document.createElement('span'); h.className = 'tray-hint'; h.textContent = coarse ? 'Tap a star to hear it.' : 'Click a star to hear it · R for a random constellation · C to play the cluster'; el.chips.appendChild(h); el.tray.classList.remove('is-empty'); }
    syncDetailButtons();
  }
  function chipColor(s) { const t = mapping.fehNorm(s); const poor = [150, 190, 255]; const mid = [236, 239, 246]; const rich = [255, 208, 148]; const c = t < 0.5 ? poor.map((v, i) => v + (mid[i] - v) * t * 2) : mid.map((v, i) => v + (rich[i] - v) * (t - 0.5) * 2); return `rgb(${c.map(Math.round).join(',')})`; }

  // ---------- detail panel ----------
  function closeDetailOnly() { if (state.focus) actions.closeDetail(); }
  el.btnDetailClose.addEventListener('click', () => actions.closeDetail());
  el.btnDetailAdd.addEventListener('click', () => { const s = state.focus; if (!s) return; if (state.selected.includes(s)) actions.removeVoice(s); else actions.addVoice(s); });
  el.btnDetailSolo.addEventListener('click', () => { const s = state.focus; if (s && state.selected.includes(s)) actions.setSolo(s, !s._solo); });
  el.btnDetailMute.addEventListener('click', () => { const s = state.focus; if (s && state.selected.includes(s)) actions.setMute(s, !s._muted); });
  el.btnDetailFly.addEventListener('click', () => { const s = state.focus; if (!s) return; if (renderer.cam.tzoom > 1.5) renderer.resetCamera(); else actions.flyTo(s); });
  function syncDetailButtons() {
    const s = state.focus; if (!s) return; const inSel = state.selected.includes(s);
    el.btnDetailAdd.textContent = inSel ? 'Remove voice' : (state.selected.length >= 8 ? 'Constellation full' : 'Add voice');
    el.btnDetailAdd.classList.toggle('btn-ghost', inSel); el.btnDetailAdd.disabled = !inSel && state.selected.length >= 8;
    el.btnDetailSolo.disabled = !inSel; el.btnDetailMute.disabled = !inSel;
    setPressed(el.btnDetailSolo, !!s._solo); setPressed(el.btnDetailMute, !!s._muted);
    el.btnDetailFly.textContent = renderer.cam.tzoom > 1.5 ? 'Zoom out' : 'Fly to';
  }
  function syncDetail() {
    const s = state.focus; document.body.classList.toggle('detail-open', !!s);
    if (!s) { el.detail.classList.remove('is-on'); setTimeout(() => { if (!state.focus) el.detail.hidden = true; }, 500); syncSelection(); return; }
    el.detail.hidden = false; requestAnimationFrame(() => el.detail.classList.add('is-on'));
    el.detailId.textContent = s.id; el.detailType.textContent = `${s.subtype} · ${s.subtype === 'RRab' ? 'fundamental mode' : 'first overtone'}${s.gaia ? ` · Gaia DR3 ${s.gaia}` : ''}`;
    el.detailPeriod.textContent = `${s.period.toFixed(3)} d`; el.detailAmp.textContent = `${s.amplitude.toFixed(2)} mag`; el.detailFeh.textContent = fmtFeh(s.feh);
    const d = mapping.describe(s);
    el.mapPitch.textContent = d.pitch; el.mapIntensity.textContent = d.intensity; el.mapTimbre.textContent = `${d.timbre}${s.curveSource === 'template' ? ' (template)' : ''}`; el.mapCycle.textContent = d.cycle;
    el.detailCurve.setAttribute('aria-label', `Folded light curve of ${s.id}: rise from minimum to maximum light takes ${Math.round(s.shape.rise * 100)} percent of the cycle. ${d.sentence}`);
    syncSelection();
  }

  // ---------- light-curve drawing ----------
  function drawCurve(x, s, w, h, phase, opts = {}) {
    x.clearRect(0, 0, w, h);
    const padL = opts.mini ? 6 : 46; const padR = 8; const padT = opts.mini ? 6 : 10; const padB = opts.mini ? 6 : 12;
    const pw = w - padL - padR; const ph = h - padT - padB; const curve = s.curve;
    const yOf = (v) => padT + ph * (1 - v);
    if (!opts.mini) {
      x.strokeStyle = 'rgba(168,186,222,0.12)'; x.lineWidth = 1;
      for (const f of [0, 0.5, 1]) { x.beginPath(); x.moveTo(padL + pw * f + 0.5, padT); x.lineTo(padL + pw * f + 0.5, padT + ph); x.stroke(); }
      x.beginPath(); x.moveTo(padL, yOf(0) + 0.5); x.lineTo(padL + pw, yOf(0) + 0.5); x.stroke();
      x.fillStyle = 'rgba(127,140,166,0.9)'; x.font = '9.5px "IBM Plex Mono", Menlo, monospace'; x.textAlign = 'right'; x.textBaseline = 'middle';
      x.fillText('bright', padL - 5, yOf(1) + 2); x.fillText('faint', padL - 5, yOf(0) - 2);
      x.save(); x.translate(9, padT + ph / 2); x.rotate(-Math.PI / 2); x.textAlign = 'center'; x.fillText(`Δ ${s.amplitude.toFixed(2)} mag`, 0, 0); x.restore();
    }
    // curve
    const col = opts.mini ? 'rgba(205,228,255,0.85)' : 'rgba(205,228,255,0.95)';
    x.strokeStyle = col; x.lineWidth = opts.mini ? 1.2 : 1.6; x.lineJoin = 'round'; x.beginPath();
    const N = opts.mini ? 96 : 200;
    for (let i = 0; i <= N; i++) { const f = i / N; const v = sampleCurve(curve, f); const px = padL + pw * f; const py = yOf(v); if (i === 0) x.moveTo(px, py); else x.lineTo(px, py); }
    x.stroke();
    // fill under the curve
    x.lineTo(padL + pw, yOf(0)); x.lineTo(padL, yOf(0)); x.closePath();
    x.fillStyle = 'rgba(169,209,255,0.06)'; x.fill();
    // phase marker
    const mv = sampleCurve(curve, phase); const mx = padL + pw * phase; const my = yOf(mv);
    x.strokeStyle = 'rgba(169,209,255,0.35)'; x.lineWidth = 1; x.beginPath(); x.moveTo(mx + 0.5, padT); x.lineTo(mx + 0.5, padT + ph); x.stroke();
    x.fillStyle = '#fff'; x.beginPath(); x.arc(mx, my, opts.mini ? 2.4 : 3.4, 0, Math.PI * 2); x.fill();
    x.strokeStyle = 'rgba(169,209,255,0.9)'; x.beginPath(); x.arc(mx, my, opts.mini ? 4.5 : 6.5, 0, Math.PI * 2); x.stroke();
  }
  function drawWave() {
    const w = el.detailWave.width; const h = el.detailWave.height; wCtx.clearRect(0, 0, w, h);
    const data = engine.waveform();
    wCtx.lineWidth = 1; wCtx.strokeStyle = data ? 'rgba(169,209,255,0.8)' : 'rgba(168,186,222,0.25)'; wCtx.beginPath();
    if (!data) { wCtx.moveTo(0, h / 2 + 0.5); wCtx.lineTo(w, h / 2 + 0.5); wCtx.stroke(); return; }
    // draw ~2 cycles of the focused voice, trigger at a rising zero crossing for stability
    const v = engine.voiceFor(state.focus && state.focus.id); const hz = v ? v.map.hz : 220; const sr = engine.ctx ? engine.ctx.sampleRate : 48000;
    const span = Math.min(data.length - 2, Math.round((sr / hz) * 2.2));
    let start = 0; for (let i = 1; i < data.length - span; i++) { if (data[i - 1] <= 0 && data[i] > 0) { start = i; break; } }
    let peak = 0.02; for (let i = start; i < start + span; i++) peak = Math.max(peak, Math.abs(data[i]));
    for (let i = 0; i < span; i++) { const px = (i / span) * w; const py = h / 2 - (data[start + i] / peak) * (h / 2 - 2); if (i === 0) wCtx.moveTo(px, py); else wCtx.lineTo(px, py); }
    wCtx.stroke();
  }

  // ---------- hover / pointer ----------
  let lastHoverAt = 0; let pointer = { x: 0, y: 0, down: false, moved: false, sx: 0, sy: 0, id: null, dragging: false };
  function setHover(s, x, y) {
    state.hover = s; document.body.classList.toggle('hovering', !!s);
    if (!s || coarse) { el.tooltip.classList.remove('is-on'); el.tooltip.setAttribute('aria-hidden', 'true'); setTimeout(() => { if (!state.hover) el.tooltip.hidden = true; }, 180); return; }
    el.tooltip.hidden = false; requestAnimationFrame(() => el.tooltip.classList.add('is-on'));
    el.tipId.textContent = s.id; el.tipType.textContent = s.subtype; el.tipPeriod.textContent = `${s.period.toFixed(3)} d`; el.tipAmp.textContent = `${s.amplitude.toFixed(2)} mag`; el.tipFeh.textContent = `${fmtFeh(s.feh)}${s.feh === null ? '' : ' dex'}`;
    placeTooltip(x, y);
  }
  function placeTooltip(x, y) {
    const tw = 200; const th = el.tooltip.offsetHeight || 150; const W = window.innerWidth; const H = window.innerHeight;
    let left = x + 18; let top = y + 14; if (left + tw > W - 12) left = x - tw - 18; if (top + th > H - 12) top = y - th - 14;
    el.tooltip.style.transform = `translate(${Math.round(left)}px, ${Math.round(top)}px)`;
  }
  el.canvas.addEventListener('pointermove', (e) => {
    pointer.x = e.clientX; pointer.y = e.clientY;
    if (pointer.down) {
      const dx = e.clientX - pointer.sx; const dy = e.clientY - pointer.sy;
      if (!pointer.moved && Math.hypot(dx, dy) > 5) { pointer.moved = true; pointer.dragging = true; document.body.classList.add('dragging'); setHover(null); }
      if (pointer.dragging) { renderer.panBy(e.clientX - pointer.lx, e.clientY - pointer.ly); pointer.lx = e.clientX; pointer.ly = e.clientY; }
      return;
    }
    if (!state.entered) return;
    const t = performance.now(); if (t - lastHoverAt < 14) return; lastHoverAt = t;
    const s = renderer.pick(pointer.x, pointer.y, coarse ? 22 : 12);
    if (s !== state.hover) setHover(s, pointer.x, pointer.y); else if (s) placeTooltip(pointer.x, pointer.y);
  });
  el.canvas.addEventListener('pointerleave', () => setHover(null));
  el.canvas.addEventListener('pointerdown', (e) => {
    if (e.button !== 0 && e.pointerType === 'mouse') return;
    pointer.down = true; pointer.moved = false; pointer.dragging = false; pointer.sx = pointer.lx = e.clientX; pointer.sy = pointer.ly = e.clientY; pointer.id = e.pointerId;
    try { el.canvas.setPointerCapture(e.pointerId); } catch (err) { /* ignore */ }
    actions.gesture();
  });
  el.canvas.addEventListener('pointerup', (e) => {
    if (!pointer.down) return; pointer.down = false; document.body.classList.remove('dragging');
    try { el.canvas.releasePointerCapture(e.pointerId); } catch (err) { /* ignore */ }
    if (pointer.dragging) { pointer.dragging = false; return; }
    if (!state.entered) return;
    closePopovers();
    const s = renderer.pick(e.clientX, e.clientY, coarse ? 22 : 12);
    if (s) {
      if (e.ctrlKey || e.metaKey || e.altKey) actions.toggleVoice(s);
      else if (state.mode === 'cluster') { actions.focusStar(s); }
      else actions.addVoice(s, { focus: true });
      if (coarse) setHover(null);
    } else {
      if (state.focus) actions.closeDetail();
      else if (renderer.cam.tzoom > 1.2) { /* keep zoom; second click resets */ }
    }
  });
  el.canvas.addEventListener('pointercancel', () => { pointer.down = false; pointer.dragging = false; document.body.classList.remove('dragging'); });
  el.canvas.addEventListener('dblclick', (e) => { if (!renderer.pick(e.clientX, e.clientY, 12)) renderer.resetCamera(); });
  el.canvas.addEventListener('wheel', (e) => { if (!state.entered) return; e.preventDefault(); renderer.zoomAt(e.clientX, e.clientY, Math.exp(-e.deltaY * 0.0016)); }, { passive: false });
  // pinch zoom (two pointers)
  const touches = new Map(); let pinchDist = 0;
  el.canvas.addEventListener('pointerdown', (e) => { if (e.pointerType === 'touch') { touches.set(e.pointerId, [e.clientX, e.clientY]); if (touches.size === 2) { const [a, b] = [...touches.values()]; pinchDist = Math.hypot(a[0] - b[0], a[1] - b[1]); pointer.dragging = true; } } });
  el.canvas.addEventListener('pointermove', (e) => { if (e.pointerType === 'touch' && touches.has(e.pointerId)) { touches.set(e.pointerId, [e.clientX, e.clientY]); if (touches.size === 2) { const [a, b] = [...touches.values()]; const d = Math.hypot(a[0] - b[0], a[1] - b[1]); if (pinchDist > 0) renderer.zoomAt((a[0] + b[0]) / 2, (a[1] + b[1]) / 2, d / pinchDist); pinchDist = d; } } });
  const endTouch = (e) => { touches.delete(e.pointerId); if (touches.size < 2) pinchDist = 0; };
  el.canvas.addEventListener('pointerup', endTouch); el.canvas.addEventListener('pointercancel', endTouch);

  // ---------- keyboard ----------
  window.addEventListener('keydown', (e) => {
    const tag = (e.target && e.target.tagName) || ''; const typing = tag === 'INPUT' || tag === 'TEXTAREA' || e.target.isContentEditable;
    if (e.key === 'Escape') {
      e.preventDefault();
      if (!el.how.hidden) return closeHow(); if (!el.capture.hidden) return closeCapture();
      if (!el.search.hidden || !el.settings.hidden || !el.presetMenu.hidden) return closePopovers();
      if (state.focus) return actions.closeDetail();
      if (renderer.cam.tzoom > 1.05) return renderer.resetCamera();
      return;
    }
    if (typing) return;
    if (!state.entered) { if (e.key === 'Enter' && !el.btnEnter.disabled) actions.enter(); return; }
    actions.gesture();
    switch (e.key) {
      case ' ': e.preventDefault(); actions.togglePause(); break;
      case 'c': case 'C': actions.toggleCluster(); break;
      case 's': case 'S': actions.toggleScience(); break;
      case 'r': case 'R': actions.randomConstellation(); break;
      case 'w': case 'W': actions.toggleSweep(); break;
      case '/': e.preventDefault(); if (el.search.hidden) { togglePopover(el.search, el.btnSearch); el.searchInput.value = ''; renderSearch([]); } el.searchInput.focus(); break;
      case '?': openHow(); break;
      case 'm': case 'M': engine.setMuted(!engine.muted); toast(engine.muted ? 'Sound muted' : 'Sound on'); break;
      case 'Enter': if (state.hover) actions.addVoice(state.hover); else if (state.focus && !state.selected.includes(state.focus)) actions.addVoice(state.focus); break;
      case 'Delete': case 'Backspace': if (state.focus && state.selected.includes(state.focus)) actions.removeVoice(state.focus); break;
      case 'ArrowLeft': case 'ArrowRight': case 'ArrowUp': case 'ArrowDown': {
        e.preventDefault(); const dir = e.key.replace('Arrow', '').toLowerCase();
        const from = state.focus || state.hover || state.selected[state.selected.length - 1] || nearestToCenter();
        if (!from) break;
        const next = (state.focus || state.hover) ? renderer.nearestInDirection(from, dir) : from;
        if (next) { actions.focusStar(next); announce(`${next.id}, ${next.subtype}, period ${next.period.toFixed(3)} days, amplitude ${next.amplitude.toFixed(2)}. Press Enter to hear it.`); }
        break;
      }
      default: break;
    }
  });
  function nearestToCenter() { const { W, H } = renderer.size; return renderer.pick(W / 2, H / 2, 4000); }

  // ---------- dataset drop-in ----------
  window.addEventListener('dragover', (e) => { e.preventDefault(); });
  window.addEventListener('drop', (e) => { e.preventDefault(); const f = e.dataTransfer && e.dataTransfer.files && e.dataTransfer.files[0]; if (f && /\.(json|csv)$/i.test(f.name)) actions.loadDataset(f); });

  // ---------- global click-away ----------
  document.addEventListener('pointerdown', (e) => {
    if (e.target.closest('.popover') || e.target.closest('#btnSearch') || e.target.closest('#btnSettings') || e.target.closest('.preset-wrap')) return;
    if (!el.search.hidden || !el.settings.hidden || !el.presetMenu.hidden) closePopovers();
  });
  window.addEventListener('resize', () => { if (state.hover) setHover(null); });
  engine.on((type, detail) => { if (type === 'state' && detail === 'interrupted') toast('Audio was interrupted by the system. Click to resume.', true); });

  // ---------- per-frame DOM updates ----------
  let acc = 0; let sweepAcc = 0; let insetAcc = 1;
  // how much of the bottom of the screen is covered by docked UI (tray / cluster / sweep bars / mobile sheet)
  function measureBottomInset() {
    let inset = 0; const H = window.innerHeight; const mobile = window.innerWidth < 760;
    const cands = [el.tray, el.clusterBar, el.sweepBar]; if (mobile && state.focus) cands.push(el.detail);
    for (const e of cands) {
      if (!e || e.hidden) continue;
      if (mobile && e === el.tray && state.focus) continue;   // the tray hides behind the bottom sheet on phones
      const r = e.getBoundingClientRect(); if (r.height > 0) inset = Math.max(inset, H - r.top);
    }
    renderer.setBottomInset(inset);
    return inset;
  }
  function frame(dt) {
    const now = clock.now();
    insetAcc += dt; if (insetAcc > 0.12) { insetAcc = 0; measureBottomInset(); }
    if (state.hover && !el.tooltip.hidden && !coarse) drawCurve(tipCtx, state.hover, el.tipCurve.width, el.tipCurve.height, clock.phase(state.hover, now), { mini: true });
    if (state.focus && !el.detail.hidden) {
      const ph = clock.phase(state.focus, now);
      drawCurve(dCtx, state.focus, el.detailCurve.width, el.detailCurve.height, ph);
      acc += dt; if (acc > 0.08) { acc = 0; el.detailPhase.textContent = `φ ${ph.toFixed(2)}`; const v = engine.voiceFor(state.focus.id); const live = v && !v.releasing && engine.state === 'running' && !state.paused && !(v.muted && !v.solo); el.detailState.textContent = live ? (v.solo ? 'solo' : 'playing') : (v ? (state.paused ? 'paused' : engine.state !== 'running' ? 'audio waiting for a click' : v.muted ? 'muted' : 'silent') : 'silent'); el.detailState.classList.toggle('is-live', !!live); }
      drawWave();
    }
    if (state.mode === 'cluster') { acc += dt; el.clusterHeard.textContent = `${cluster.heard} stars heard · ${Math.floor(cluster.elapsed / 60)}:${String(Math.floor(cluster.elapsed % 60)).padStart(2, '0')}`; }
    if (state.mode === 'sweep') { sweepAcc += dt; if (sweepAcc > 0.1) { sweepAcc = 0; el.sweepProgress.style.width = `${(sweep.progress * 100).toFixed(1)}%`; el.sweepReadout.textContent = `${sweep.periodAt(state.sweep.x).toFixed(3)} d`; } }
  }

  syncTop(); syncMode();
  return { toast, announce, setLoadStatus, enableEnter, onEntered, syncTop, syncMode, syncSelection, syncDetail, frame, openHow, capture, measureBottomInset, elements: el };
}
