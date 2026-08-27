// data.js — data adapter
// Loads the bundled Gaia DR3 RR Lyrae sample (data/stars.json) and normalises any
// JSON/CSV drop-in into the internal star record. Real measurements are kept apart
// from anything synthesised: `star.curveSource` is "observed" (sampled light curve
// supplied), "fourier" (curve reconstructed from the star's own measured Fourier
// parameters) or "template" (no shape information at all — subtype template used).

import { buildCurve, curveFromSamples, curveStats } from './lightcurve.js';

const ALIASES = {
  id: ['id', 'ID', 'name', 'star_id', 'source_id'],
  gaia: ['gaia', 'gaia_id', 'source_id', 'SOURCE_ID'],
  subtype: ['subtype', 'type', 'best_classification', 'class', 'cls'],
  period: ['period', 'PERIOD', 'pf', 'p1_o', 'P', 'p'],
  amplitude: ['amplitude', 'amp', 'peak_to_peak_g', 'amp_g', 'A', 'amplitude_g'],
  feh: ['feh', 'FEH', 'metallicity', '[Fe/H]', 'fe_h', 'FE_H'],
  r21: ['r21', 'R21'], r31: ['r31', 'R31'], phi21: ['phi21', 'PHI21'], phi31: ['phi31', 'PHI31'],
  phase: ['phase', 'phases', 'lc_phase'], mag: ['mag', 'mags', 'lc_mag', 'flux', 'lc_flux'],
};

// Template Fourier parameters (Gaia cosine convention) used only when a star
// carries no shape information of its own.
const TEMPLATES = {
  RRab: { r21: 0.45, r31: 0.32, phi21: 4.0, phi31: 2.0 },
  RRc: { r21: 0.15, r31: 0.08, phi21: 4.7, phi31: 3.3 },
};

const num = (v) => {
  if (v === null || v === undefined || v === '') return null;
  const n = typeof v === 'number' ? v : parseFloat(String(v).replace(/[−–]/g, '-'));
  return Number.isFinite(n) ? n : null;
};
const pick = (o, keys) => { for (const k of keys) if (o[k] !== undefined && o[k] !== null && o[k] !== '') return o[k]; return undefined; };

// Deterministic 32-bit hash → [0,1). Used for the per-star phase offset (the
// catalogue carries no epoch of maximum, so each star gets a fixed, repeatable phase).
export function hash01(str) {
  let h = 2166136261 >>> 0;
  for (let i = 0; i < str.length; i++) { h ^= str.charCodeAt(i); h = Math.imul(h, 16777619) >>> 0; }
  h ^= h >>> 13; h = Math.imul(h, 0x5bd1e995) >>> 0; h ^= h >>> 15;
  return (h >>> 0) / 4294967296;
}

function normaliseSubtype(raw, period, amplitude) {
  const s = String(raw ?? '').trim().toLowerCase();
  if (/ab|rrab|fundamental|^0$/.test(s)) return 'RRab';
  if (/rrc|^c$|first|overtone|^1$|rrd|^d$/.test(s)) return 'RRc';
  // fall back to a crude Bailey-diagram split
  return (period < 0.42 && amplitude < 0.6) ? 'RRc' : 'RRab';
}

export function normaliseStar(raw, index) {
  if (!raw || typeof raw !== 'object') return null;
  const period = num(pick(raw, ALIASES.period));
  const amplitude = num(pick(raw, ALIASES.amplitude));
  if (period === null || amplitude === null || period <= 0 || period > 5 || amplitude <= 0 || amplitude > 5) return null;
  const idRaw = pick(raw, ALIASES.id);
  const id = idRaw !== undefined ? String(idRaw) : `S${String(index + 1).padStart(4, '0')}`;
  const subtype = normaliseSubtype(pick(raw, ALIASES.subtype), period, amplitude);
  const feh = num(pick(raw, ALIASES.feh));
  const gaiaRaw = pick(raw, ALIASES.gaia);

  const star = {
    id, gaia: gaiaRaw !== undefined ? String(gaiaRaw) : null, subtype, period, amplitude, feh,
    r21: num(pick(raw, ALIASES.r21)), r31: num(pick(raw, ALIASES.r31)),
    phi21: num(pick(raw, ALIASES.phi21)), phi31: num(pick(raw, ALIASES.phi31)),
    phase0: hash01(id),
    curve: null, curveSource: null, shape: null, samples: null,
  };

  // Observed light-curve samples take precedence if supplied.
  const ph = pick(raw, ALIASES.phase); const mg = pick(raw, ALIASES.mag);
  const lc = raw.lc || raw.lightcurve || raw.light_curve;
  let samples = null;
  if (Array.isArray(ph) && Array.isArray(mg) && ph.length > 8 && ph.length === mg.length) samples = { phase: ph.map(Number), mag: mg.map(Number) };
  else if (lc && Array.isArray(lc.phase) && Array.isArray(lc.mag) && lc.phase.length > 8) samples = { phase: lc.phase.map(Number), mag: lc.mag.map(Number) };
  else if (Array.isArray(lc) && lc.length > 8 && Array.isArray(lc[0])) samples = { phase: lc.map((p) => Number(p[0])), mag: lc.map((p) => Number(p[1])) };

  if (samples && samples.phase.every(Number.isFinite) && samples.mag.every(Number.isFinite)) {
    star.samples = samples;
    star.curve = curveFromSamples(samples.phase, samples.mag);
    star.curveSource = 'observed';
  }
  if (!star.curve) {
    const hasFourier = [star.r21, star.r31, star.phi21, star.phi31].every((v) => v !== null);
    const p = hasFourier ? star : TEMPLATES[subtype];
    if (!hasFourier) { star.r21 = p.r21; star.r31 = p.r31; star.phi21 = p.phi21; star.phi31 = p.phi31; }
    star.curve = buildCurve(p.r21, p.r31, p.phi21, p.phi31);
    star.curveSource = hasFourier ? 'fourier' : 'template';
  }
  star.shape = curveStats(star.curve);
  return star;
}

export function fromJSON(obj) {
  const list = Array.isArray(obj) ? obj : (obj && (obj.stars || obj.data || obj.rows)) || [];
  const stars = []; let rejected = 0;
  list.forEach((raw, i) => { const s = normaliseStar(raw, i); if (s) stars.push(s); else rejected++; });
  return { stars, rejected, meta: Array.isArray(obj) ? {} : { source: obj && obj.source, fields: obj && obj.fields } };
}

export function parseCSV(text) {
  const lines = text.replace(/\r/g, '').split('\n').filter((l) => l.trim().length);
  if (!lines.length) return [];
  const split = (line) => {
    const out = []; let cur = ''; let q = false;
    for (let i = 0; i < line.length; i++) {
      const ch = line[i];
      if (ch === '"') { if (q && line[i + 1] === '"') { cur += '"'; i++; } else q = !q; }
      else if ((ch === ',' || ch === ';' || ch === '\t') && !q) { out.push(cur); cur = ''; }
      else cur += ch;
    }
    out.push(cur); return out.map((s) => s.trim());
  };
  const head = split(lines[0]);
  return lines.slice(1).map((l) => { const c = split(l); const o = {}; head.forEach((h, i) => { o[h] = c[i]; }); return o; });
}

export function fromCSV(text) { return fromJSON(parseCSV(text)); }

// JSON.parse would round 19-digit Gaia source ids to doubles; quote them first.
export function parseJSONText(text) {
  return JSON.parse(text.replace(/("(?:gaia|gaia_id|source_id|SOURCE_ID|id|ID)"\s*:\s*)(\d{16,})/g, '$1"$2"'));
}

export async function loadStars(url = 'data/stars.json') {
  const res = await fetch(url, { cache: 'no-cache' });
  if (!res.ok) throw new Error(`Could not load ${url} (${res.status})`);
  const ct = (res.headers.get('content-type') || '').toLowerCase();
  const text = await res.text();
  if (/csv|text\/plain/.test(ct) || /\.csv$/i.test(url)) return fromCSV(text);
  return fromJSON(parseJSONText(text));
}

// ---------- dataset statistics used by the mapping and renderer ----------
function quantile(sorted, q) {
  if (!sorted.length) return 0;
  const pos = (sorted.length - 1) * q; const lo = Math.floor(pos); const hi = Math.min(lo + 1, sorted.length - 1);
  return sorted[lo] + (sorted[hi] - sorted[lo]) * (pos - lo);
}

export function computeStats(stars) {
  const logP = stars.map((s) => Math.log(s.period)).sort((a, b) => a - b);
  const amp = stars.map((s) => s.amplitude).sort((a, b) => a - b);
  const feh = stars.filter((s) => s.feh !== null).map((s) => s.feh).sort((a, b) => a - b);
  const q = (arr, p) => quantile(arr, p);
  const centroid = (type) => {
    const g = stars.filter((s) => s.subtype === type); if (!g.length) return null;
    return { logP: g.reduce((a, s) => a + Math.log(s.period), 0) / g.length, amp: g.reduce((a, s) => a + s.amplitude, 0) / g.length, n: g.length };
  };
  return {
    n: stars.length, nAb: stars.filter((s) => s.subtype === 'RRab').length, nC: stars.filter((s) => s.subtype === 'RRc').length,
    logP: { min: logP[0], max: logP[logP.length - 1], p01: q(logP, 0.01), p99: q(logP, 0.99) },
    period: { min: Math.exp(logP[0]), max: Math.exp(logP[logP.length - 1]) },
    amp: { min: amp[0], max: amp[amp.length - 1], p05: q(amp, 0.05), p95: q(amp, 0.95), med: q(amp, 0.5) },
    feh: feh.length ? { min: feh[0], max: feh[feh.length - 1], p05: q(feh, 0.05), p95: q(feh, 0.95), med: q(feh, 0.5), p15: q(feh, 0.15) } : null,
    centroids: { RRab: centroid('RRab'), RRc: centroid('RRc') },
    sources: stars.reduce((m, s) => { m[s.curveSource] = (m[s.curveSource] || 0) + 1; return m; }, {}),
  };
}
