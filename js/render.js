// render.js — Canvas 2D star field
//
// Stars are placed at x = log(period), y = amplitude: a Bailey diagram that reads
// as a constellation until science mode reveals the axes. Each star pulses with
// its own reconstructed light curve at a phase taken from the shared clock, so the
// canvas pulse, the light-curve marker and the audio envelope always agree.

import { sampleCurve } from './lightcurve.js';

const Y_MAX = 1.55;                 // amplitude axis top (mag)
const X_TICKS = [0.2, 0.25, 0.3, 0.4, 0.5, 0.6, 0.7, 0.8, 0.9, 1.0];
const Y_TICKS = [0, 0.25, 0.5, 0.75, 1.0, 1.25, 1.5];
const COLOR_STEPS = 24;
const ACCENT = [169, 209, 255]; const GOLD = [242, 207, 150];

const clamp01 = (v) => (v < 0 ? 0 : v > 1 ? 1 : v);
const smooth = (v) => { v = clamp01(v); return v * v * (3 - 2 * v); };
const lerp = (a, b, t) => a + (b - a) * t;
// metallicity palette: metal-poor → cool pale blue, mid → near white, metal-rich → warm pale gold
function fehColor(t) {
  const poor = [150, 190, 255]; const mid = [236, 239, 246]; const rich = [255, 208, 148];
  const c = t < 0.5 ? [0, 1, 2].map((i) => lerp(poor[i], mid[i], t * 2)) : [0, 1, 2].map((i) => lerp(mid[i], rich[i], (t - 0.5) * 2));
  return c.map(Math.round);
}

export function createRenderer({ canvas, clock, mapping, state, settings }) {
  const g = canvas.getContext('2d', { alpha: false });
  let W = 0; let H = 0; let dpr = 1;
  let stars = []; let stats = null;
  const cam = { cx: 0.5, cy: 0.5, zoom: 1, tcx: 0.5, tcy: 0.5, tzoom: 1 };
  let revealStart = null; let reveal = 0;
  let scienceT = 0; let dim = 0.5; let dimTarget = 0.5;
  let breathe = 0;
  const reducedMotion = window.matchMedia && window.matchMedia('(prefers-reduced-motion: reduce)').matches;
  const sprites = []; const crispSprites = [];
  let mstCache = { key: '', edges: [] };
  const isMobile = () => W < 760;

  // ---------- sprites ----------
  function makeSprite(rgb, crisp) {
    const S = 64; const c = document.createElement('canvas'); c.width = S; c.height = S; const x = c.getContext('2d');
    const grd = x.createRadialGradient(S / 2, S / 2, 0, S / 2, S / 2, S / 2);
    const [r, gg, b] = rgb;
    if (crisp) {
      grd.addColorStop(0, 'rgba(255,255,255,1)'); grd.addColorStop(0.22, `rgba(${r},${gg},${b},0.95)`); grd.addColorStop(0.34, `rgba(${r},${gg},${b},0.25)`); grd.addColorStop(0.6, `rgba(${r},${gg},${b},0.04)`); grd.addColorStop(1, `rgba(${r},${gg},${b},0)`);
    } else {
      grd.addColorStop(0, 'rgba(255,255,255,1)'); grd.addColorStop(0.1, `rgba(${r},${gg},${b},0.92)`); grd.addColorStop(0.22, `rgba(${r},${gg},${b},0.34)`); grd.addColorStop(0.5, `rgba(${r},${gg},${b},0.07)`); grd.addColorStop(1, `rgba(${r},${gg},${b},0)`);
    }
    x.fillStyle = grd; x.fillRect(0, 0, S, S); return c;
  }
  for (let i = 0; i < COLOR_STEPS; i++) { const col = fehColor(i / (COLOR_STEPS - 1)); sprites.push(makeSprite(col, false)); crispSprites.push(makeSprite(col, true)); }
  const ringSprite = makeSprite(ACCENT, false); const goldSprite = makeSprite(GOLD, false);

  // ---------- layout ----------
  let bottomInset = 0; let bottomInsetEased = 0;   // UI bars docked at the bottom (tray / cluster / sweep / mobile sheet)
  function pads() {
    const m = isMobile();
    const base = m ? 110 : 96;
    // in science mode keep the x-axis title clear of whatever is docked at the bottom
    const b = Math.max(base, base + (bottomInsetEased + (m ? 46 : 52) - base) * scienceT);
    return { l: m ? 22 : (64 + 24 * scienceT), r: m ? 18 : 56, t: m ? 70 : 74, b };
  }
  // screen-space bounding box of the x-axis title (for tests / layout checks)
  function axisLabelBox() {
    const r = plotRect(); const m = isMobile(); const fs = m ? 11 : 12; const y = r.y + r.h + (m ? 30 : 36);
    const w = fs * 0.55 * 'Period (days)'.length;
    return { left: r.x + r.w / 2 - w / 2, right: r.x + r.w / 2 + w / 2, top: y - fs * 0.7, bottom: y + fs * 0.5 };
  }
  function plotRect() { const p = pads(); return { x: p.l, y: p.t, w: Math.max(50, W - p.l - p.r), h: Math.max(50, H - p.t - p.b) }; }
  function project(s) { return projectNorm(s._x, s._y); }
  function projectNorm(xn, yn) {
    const r = plotRect();
    return { x: r.x + r.w / 2 + (xn - cam.cx) * cam.zoom * r.w, y: r.y + r.h / 2 - (yn - cam.cy) * cam.zoom * r.h };
  }
  function unproject(sx, sy) {
    const r = plotRect();
    return { xn: cam.cx + (sx - r.x - r.w / 2) / (cam.zoom * r.w), yn: cam.cy - (sy - r.y - r.h / 2) / (cam.zoom * r.h) };
  }
  const xNormOfPeriod = (p) => 0.03 + 0.94 * (Math.log(p) - stats.logP.min) / ((stats.logP.max - stats.logP.min) || 1);
  const yNormOfAmp = (a) => a / Y_MAX;

  function setStars(list, st) {
    stars = list; stats = st;
    for (const s of stars) {
      s._x = xNormOfPeriod(s.period); s._y = yNormOfAmp(s.amplitude);
      const an = mapping.ampNorm(s);
      s._r = 1.35 + 2.0 * Math.pow(an, 0.85);
      s._depth = (0.35 + 0.55 * an) * (reducedMotion ? 0.45 : 1);
      s._ci = Math.round(clamp01(mapping.fehNorm(s)) * (COLOR_STEPS - 1));
      s._rev = (s.phase0 * 7.31) % 1;
      s._base = 0.62 + 0.3 * an;
    }
    mstCache = { key: '', edges: [] };
  }

  function resize() {
    dpr = Math.min(2, window.devicePixelRatio || 1);
    W = window.innerWidth; H = window.innerHeight;
    canvas.width = Math.round(W * dpr); canvas.height = Math.round(H * dpr);
    canvas.style.width = `${W}px`; canvas.style.height = `${H}px`;
  }

  // ---------- camera ----------
  function flyTo(star, zoom = 2.4) { cam.tcx = star._x; cam.tcy = star._y; cam.tzoom = zoom; }
  function resetCamera() { cam.tcx = 0.5; cam.tcy = 0.5; cam.tzoom = 1; }
  function zoomAt(sx, sy, factor) {
    const before = unproject(sx, sy);
    cam.tzoom = Math.max(0.7, Math.min(6, cam.tzoom * factor));
    cam.zoom = cam.tzoom;
    const after = unproject(sx, sy);
    cam.tcx += before.xn - after.xn; cam.tcy += before.yn - after.yn; cam.cx = cam.tcx; cam.cy = cam.tcy;
  }
  function panBy(dx, dy) { const r = plotRect(); cam.tcx -= dx / (cam.zoom * r.w); cam.tcy += dy / (cam.zoom * r.h); cam.cx = cam.tcx; cam.cy = cam.tcy; }

  // ---------- picking ----------
  function pick(sx, sy, radius = 11) {
    let best = null; let bd = radius * radius;
    for (const s of stars) {
      const p = project(s); const dx = p.x - sx; const dy = p.y - sy; const d = dx * dx + dy * dy - s._r * s._r * 2;
      if (d < bd) { bd = d; best = s; }
    }
    return best;
  }
  function nearestInDirection(from, dir) {
    const o = project(from); let best = null; let bs = Infinity;
    for (const s of stars) {
      if (s === from) continue; const p = project(s); const dx = p.x - o.x; const dy = p.y - o.y;
      const along = dir === 'right' ? dx : dir === 'left' ? -dx : dir === 'down' ? dy : -dy;
      const across = (dir === 'right' || dir === 'left') ? Math.abs(dy) : Math.abs(dx);
      if (along < 2 || across > along * 1.2) continue;
      const score = along * along + across * across * 2.5; if (score < bs) { bs = score; best = s; }
    }
    return best;
  }

  // ---------- MST of the selection (constellation lines) ----------
  function selectionEdges(sel) {
    const key = sel.map((s) => s.id).join('|');
    if (key === mstCache.key) return mstCache.edges;
    const edges = []; if (sel.length > 1) {
      const inTree = new Set([0]); const pts = sel.map((s) => [s._x, s._y * 0.8]);
      while (inTree.size < sel.length) {
        let best = null; let bd = Infinity;
        for (const i of inTree) for (let j = 0; j < sel.length; j++) {
          if (inTree.has(j)) continue; const dx = pts[i][0] - pts[j][0]; const dy = pts[i][1] - pts[j][1]; const d = dx * dx + dy * dy;
          if (d < bd) { bd = d; best = [i, j]; }
        }
        inTree.add(best[1]); edges.push(best);
      }
    }
    mstCache = { key, edges }; return edges;
  }

  // ---------- drawing ----------
  function drawScene(x, width, height, opts = {}) {
    const now = clock.now(); const tau = clock.tau(now);
    const sel = state.selected; const selSet = new Set(sel.map((s) => s.id));
    const sci = scienceT; const glowK = (1 - 0.55 * sci) * (opts.export ? 1 : 1);
    const forExport = !!opts.export;

    x.fillStyle = '#05070d'; x.fillRect(0, 0, width, height);
    if (sci > 0.01) drawScience(x, sci);

    // connection lines
    if (sel.length > 1) {
      const edges = selectionEdges(sel);
      x.lineWidth = 1; x.lineCap = 'round';
      for (const [i, j] of edges) {
        const a = project(sel[i]); const b = project(sel[j]);
        const va = sampleCurve(sel[i].curve, clock.phaseAtTau(sel[i], tau)); const vb = sampleCurve(sel[j].curve, clock.phaseAtTau(sel[j], tau));
        const al = 0.1 + 0.1 * (va + vb) / 2;
        x.strokeStyle = `rgba(${ACCENT[0]},${ACCENT[1]},${ACCENT[2]},${al.toFixed(3)})`;
        x.beginPath(); x.moveTo(a.x, a.y); x.lineTo(b.x, b.y); x.stroke();
      }
    }

    // stars
    const sprSet = sci > 0.5 ? crispSprites : sprites;
    const sizeK = (8 - 2.2 * sci) * Math.pow(cam.zoom, 0.35);
    const flashes = state.flashes; const clusterActive = state.clusterActive;
    const sweepX = state.sweep && state.sweep.active ? state.sweep.x : null;
    for (const s of stars) {
      const rv = reveal >= 1 ? 1 : smooth((reveal - s._rev * 0.85) / 0.15); if (rv <= 0) continue;
      const p = project(s); if (p.x < -40 || p.x > width + 40 || p.y < -40 || p.y > height + 40) continue;
      const b = sampleCurve(s.curve, clock.phaseAtTau(s, tau));
      const vis = (1 - s._depth) + s._depth * b;
      let alpha = s._base * (0.42 + 0.58 * vis) * rv * dim;
      let r = s._r * (0.78 + 0.4 * vis);
      const selected = selSet.has(s.id);
      let boost = 0;
      if (clusterActive && clusterActive.size) { const w = clusterActive.get(s.id); if (w) boost = Math.max(boost, w.w); }
      if (flashes && flashes.size) { const t0 = flashes.get(s.id); if (t0 !== undefined) { const f = Math.exp(-(now - t0) / 0.7); if (f < 0.02) flashes.delete(s.id); else boost = Math.max(boost, f); } }
      if (sweepX !== null) { const d = Math.abs(s._x - sweepX); if (d < 0.012) boost = Math.max(boost, 1 - d / 0.012); }
      if (boost > 0) { alpha = Math.min(1, alpha + 0.5 * boost); r *= 1 + 0.8 * boost; }
      if (selected) { alpha = Math.min(1, alpha + 0.25); r *= 1.25; }
      const d = r * sizeK * glowK;
      x.globalAlpha = alpha;
      x.drawImage(sprSet[s._ci], p.x - d / 2, p.y - d / 2, d, d);
      if (boost > 0.05) { x.globalAlpha = boost * 0.7 * dim; const dd = d * 2.4; x.drawImage(s === state.focus || selected ? ringSprite : goldSprite, p.x - dd / 2, p.y - dd / 2, dd, dd); }
    }
    x.globalAlpha = 1;

    // selection rings, focus, hover
    for (const s of sel) drawRing(x, s, tau, s === state.focus ? 0.9 : 0.55, false);
    if (state.focus && !selSet.has(state.focus.id)) drawRing(x, state.focus, tau, 0.7, true);
    if (!forExport && state.hover && state.hover !== state.focus) drawRing(x, state.hover, tau, 0.35, true);

    // sweep scanner
    if (sweepX !== null) {
      const sx = projectNorm(sweepX, 0).x;
      const grd = x.createLinearGradient(sx - 36, 0, sx + 36, 0);
      grd.addColorStop(0, 'rgba(169,209,255,0)'); grd.addColorStop(0.5, 'rgba(169,209,255,0.11)'); grd.addColorStop(1, 'rgba(169,209,255,0)');
      x.fillStyle = grd; x.fillRect(sx - 36, 0, 72, height);
      const vg = x.createLinearGradient(0, 0, 0, height);
      vg.addColorStop(0, 'rgba(205,228,255,0)'); vg.addColorStop(0.12, 'rgba(205,228,255,0.7)'); vg.addColorStop(0.88, 'rgba(205,228,255,0.7)'); vg.addColorStop(1, 'rgba(205,228,255,0)');
      x.strokeStyle = vg; x.lineWidth = 1; x.beginPath(); x.moveTo(sx + 0.5, 0); x.lineTo(sx + 0.5, height); x.stroke();
    }

    if (forExport) drawExportChrome(x, width, height, opts);
  }

  function drawRing(x, s, tau, alpha, dashed) {
    const p = project(s); const b = sampleCurve(s.curve, clock.phaseAtTau(s, tau));
    const rr = s._r * 2.6 + 4 + 1.5 * b;
    x.strokeStyle = `rgba(${ACCENT[0]},${ACCENT[1]},${ACCENT[2]},${(alpha * dim).toFixed(3)})`; x.lineWidth = 1;
    if (dashed) x.setLineDash([2, 3]);
    x.beginPath(); x.arc(p.x, p.y, rr, 0, Math.PI * 2); x.stroke();
    if (dashed) x.setLineDash([]);
  }

  function drawScience(x, a) {
    const r = plotRect(); const m = isMobile();
    const ink = (al) => `rgba(168,186,222,${(al * a).toFixed(3)})`;
    x.save();
    x.font = `${m ? 10 : 11}px "IBM Plex Mono", Menlo, Consolas, monospace`; x.textBaseline = 'middle';
    // gridlines + ticks: x (log period)
    x.lineWidth = 1;
    for (const p of X_TICKS) {
      if (p < stats.period.min * 0.97 || p > stats.period.max * 1.03) continue;
      const sx = Math.round(projectNorm(xNormOfPeriod(p), 0).x) + 0.5; if (sx < r.x - 2 || sx > r.x + r.w + 2) continue;
      x.strokeStyle = ink(0.08); x.beginPath(); x.moveTo(sx, r.y); x.lineTo(sx, r.y + r.h); x.stroke();
      x.strokeStyle = ink(0.5); x.beginPath(); x.moveTo(sx, r.y + r.h); x.lineTo(sx, r.y + r.h + 5); x.stroke();
      x.fillStyle = ink(0.8); x.textAlign = 'center'; x.fillText(p.toFixed(p < 0.3 && p !== 0.2 ? 2 : 1), sx, r.y + r.h + 15);
    }
    for (const av of Y_TICKS) {
      const sy = Math.round(projectNorm(0, yNormOfAmp(av)).y) + 0.5; if (sy < r.y - 2 || sy > r.y + r.h + 2) continue;
      x.strokeStyle = ink(0.08); x.beginPath(); x.moveTo(r.x, sy); x.lineTo(r.x + r.w, sy); x.stroke();
      x.strokeStyle = ink(0.5); x.beginPath(); x.moveTo(r.x - 5, sy); x.lineTo(r.x, sy); x.stroke();
      x.fillStyle = ink(0.8); x.textAlign = 'right'; x.fillText(av.toFixed(2), r.x - 9, sy);
    }
    // frame
    x.strokeStyle = ink(0.35); x.strokeRect(r.x + 0.5, r.y + 0.5, r.w, r.h);
    // axis titles
    x.font = `${m ? 11 : 12}px Inter, -apple-system, "Segoe UI", Roboto, sans-serif`; x.fillStyle = ink(0.9);
    x.textAlign = 'center'; x.fillText('Period (days)', r.x + r.w / 2, r.y + r.h + (m ? 30 : 36));
    x.save(); x.translate(m ? 10 : 22, r.y + r.h / 2); x.rotate(-Math.PI / 2); x.fillText('Amplitude (mag)', 0, 0); x.restore();
    // log-axis hint
    x.font = `10px "IBM Plex Mono", Menlo, monospace`; x.fillStyle = ink(0.45); x.textAlign = 'right'; x.fillText('log scale', r.x + r.w, r.y + r.h + (m ? 30 : 36));
    // subtype labels at population centroids
    x.font = `${m ? 12 : 13}px Inter, -apple-system, "Segoe UI", Roboto, sans-serif`;
    const cAb = stats.centroids.RRab; const cC = stats.centroids.RRc;
    if (cAb) { const p = projectNorm(xNormOfPeriod(Math.exp(cAb.logP)), yNormOfAmp(cAb.amp)); x.fillStyle = ink(0.95); x.textAlign = 'left'; x.fillText('RRab', p.x + 56, p.y - 46); x.font = `10px "IBM Plex Mono", Menlo, monospace`; x.fillStyle = ink(0.6); x.fillText(`fundamental mode · n = ${cAb.n}`, p.x + 56, p.y - 32); }
    x.font = `${m ? 12 : 13}px Inter, -apple-system, "Segoe UI", Roboto, sans-serif`;
    if (cC) { const p = projectNorm(xNormOfPeriod(Math.exp(cC.logP)), yNormOfAmp(cC.amp)); x.fillStyle = ink(0.95); x.textAlign = 'right'; x.fillText('RRc', p.x - 34, p.y - 38); x.font = `10px "IBM Plex Mono", Menlo, monospace`; x.fillStyle = ink(0.6); x.fillText(`first overtone · n = ${cC.n}`, p.x - 34, p.y - 24); }
    // [Fe/H] legend
    if (stats.feh) {
      const lw = m ? 90 : 120; const lx = r.x + r.w - lw; const ly = r.y + 12;
      const grd = x.createLinearGradient(lx, 0, lx + lw, 0);
      for (let i = 0; i <= 8; i++) { const c = fehColor(i / 8); grd.addColorStop(i / 8, `rgba(${c[0]},${c[1]},${c[2]},${a})`); }
      x.fillStyle = grd; x.fillRect(lx, ly, lw, 4);
      x.font = `10px "IBM Plex Mono", Menlo, monospace`; x.fillStyle = ink(0.8); x.textAlign = 'left'; x.fillText(stats.feh.p05.toFixed(1), lx, ly + 14); x.textAlign = 'right'; x.fillText(stats.feh.p95.toFixed(1), lx + lw, ly + 14);
      x.textAlign = 'center'; x.fillStyle = ink(0.9); x.fillText('[Fe/H]', lx + lw / 2, ly + 14);
      x.fillStyle = ink(0.55); x.fillText('metal-poor → metal-rich', lx + lw / 2, ly + 27);
    }
    x.restore();
  }

  function drawExportChrome(x, width, height, opts) {
    x.save();
    x.fillStyle = 'rgba(231,235,243,0.9)'; x.font = '500 13px Inter, -apple-system, "Segoe UI", Roboto, sans-serif'; x.textBaseline = 'alphabetic'; x.textAlign = 'left';
    x.fillText('S O N I F I E D   S T A R S', 28, 40);
    x.fillStyle = 'rgba(127,140,166,0.95)'; x.font = '11px Inter, -apple-system, "Segoe UI", Roboto, sans-serif';
    x.fillText('RR Lyrae · Gaia DR3 · period → pitch · amplitude → intensity · shape → timbre', 28, 58);
    if (opts.summary) { x.fillStyle = 'rgba(231,235,243,0.85)'; x.font = '12px "IBM Plex Mono", Menlo, monospace'; x.fillText(opts.summary, 28, height - 30); }
    x.fillStyle = 'rgba(127,140,166,0.8)'; x.font = '10px Inter, -apple-system, "Segoe UI", Roboto, sans-serif'; x.textAlign = 'right';
    x.fillText('x: period (log) · y: amplitude · colour: [Fe/H]  —  a sonification; stars make no sound', width - 28, height - 30);
    x.restore();
  }

  // ---------- frame ----------
  function frame(dt) {
    if (W !== window.innerWidth || H !== window.innerHeight || dpr !== Math.min(2, window.devicePixelRatio || 1)) resize();
    if (!stars.length) { g.fillStyle = '#05070d'; g.fillRect(0, 0, canvas.width, canvas.height); return; }
    // eased state
    const k = reducedMotion ? 1 : 1 - Math.exp(-dt * 4.5);
    const targetSci = state.science ? 1 : 0; scienceT += (targetSci - scienceT) * (reducedMotion ? 1 : 1 - Math.exp(-dt * 3.2));
    if (Math.abs(scienceT - targetSci) < 0.002) scienceT = targetSci;
    dim += (dimTarget - dim) * (1 - Math.exp(-dt * 2.2));
    bottomInsetEased += (bottomInset - bottomInsetEased) * (reducedMotion ? 1 : 1 - Math.exp(-dt * 6));
    if (Math.abs(bottomInset - bottomInsetEased) < 0.5) bottomInsetEased = bottomInset;
    if (revealStart !== null) reveal = Math.min(1, (clock.now() - revealStart) / (reducedMotion ? 0.4 : 3.0));
    // cluster breathing
    if (state.mode === 'cluster' && !reducedMotion) { breathe += dt; cam.tzoom = 1.1 + 0.03 * Math.sin(breathe / 9); }
    cam.cx += (cam.tcx - cam.cx) * k; cam.cy += (cam.tcy - cam.cy) * k; cam.zoom += (cam.tzoom - cam.zoom) * k;

    g.setTransform(dpr, 0, 0, dpr, 0, 0);
    drawScene(g, W, H);
  }

  function exportImage(opts = {}) {
    const c = document.createElement('canvas'); const scale = 2; c.width = W * scale; c.height = H * scale;
    const x = c.getContext('2d'); x.setTransform(scale, 0, 0, scale, 0, 0);
    drawScene(x, W, H, { export: true, summary: opts.summary || '' });
    return c.toDataURL('image/png');
  }

  return {
    setStars, resize, frame, project, projectNorm, unproject, pick, nearestInDirection, flyTo, resetCamera, zoomAt, panBy, exportImage,
    startReveal: () => { revealStart = clock.now(); }, setDim: (d) => { dimTarget = d; },
    get cam() { return cam; }, get reducedMotion() { return reducedMotion; }, get reveal() { return reveal; }, get scienceT() { return scienceT; },
    screenXNorm: (s) => clamp01(project(s).x / Math.max(1, W)), plotRect, axisLabelBox, get size() { return { W, H }; },
    setBottomInset: (px) => { bottomInset = Math.max(0, px || 0); }, get bottomInset() { return bottomInsetEased; },
  };
}
