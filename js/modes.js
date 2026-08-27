// modes.js — Play the Cluster, Sweep, presets and the random constellation
//
// Cluster: the population is split into 16 log-period bins. Each active slot owns
// one bin and cycles deterministically through that bin's stars (sorted by
// amplitude, walked with a fixed stride), crossfading one voice into the next.
// Dense bins play a little louder, so populated regions sound more populated;
// slot starts are staggered so crossfades never line up. ≤ 16 voices, always.
//
// Sweep: a scanner moves from short to long periods; each star it passes gets a
// short plucked voice (≤ 12 at once, oldest stolen) and a visual flash. Level is
// lowered in dense regions so cascades stay clear.

import { hash01 } from './data.js';

const HOLD = { slow: 14, normal: 8, fast: 4 };
const SLOTS = { sparse: 6, balanced: 10, dense: 16 };
const N_BINS = 16;

export function createCluster({ clock, engine, mapping, renderer, state, toast }) {
  let stars = []; let stats = null; let bins = [];
  let slots = []; let running = false; let heard = 0; let t0 = 0;
  const opts = { density: 'balanced', time: 'normal', space: 'deep' };
  let prevSpace = 'normal';
  const listeners = new Set();
  const emit = () => listeners.forEach((fn) => fn());

  function setStars(list, st) {
    stars = list; stats = st; bins = Array.from({ length: N_BINS }, () => []);
    const lo = stats.logP.min; const hi = stats.logP.max;
    for (const s of stars) { const k = Math.min(N_BINS - 1, Math.floor(((Math.log(s.period) - lo) / ((hi - lo) || 1)) * N_BINS)); bins[k].push(s); }
    for (const b of bins) b.sort((a, c) => a.amplitude - c.amplitude);
  }

  function chooseBins(n) {
    const populated = bins.map((b, i) => ({ b, i })).filter((o) => o.b.length);
    if (populated.length <= n) return populated;
    const out = []; for (let j = 0; j < n; j++) out.push(populated[Math.round((j * (populated.length - 1)) / (n - 1))]);
    return out;
  }
  function makeSlots() {
    const chosen = chooseBins(SLOTS[opts.density]); const maxN = Math.max(...bins.map((b) => b.length));
    const hold = HOLD[opts.time]; const now = clock.now();
    return chosen.map((o, j) => {
      const stride = Math.max(1, Math.round(o.b.length * 0.37)) | 1;       // odd stride walks the whole bin
      const density = Math.sqrt(o.b.length / maxN);
      return { bin: o.b, idx: Math.floor(hash01(`slot${o.i}`) * o.b.length), stride, voice: null, star: null,
        level: (0.45 + 0.55 * density) / Math.sqrt(chosen.length / 6), nextAt: now + (j * hold) / chosen.length * 0.6, hold };
    });
  }

  function start() {
    if (running) return; running = true; heard = 0; t0 = clock.now();
    prevSpace = mapping.settings.space; engine.setSpace(opts.space === 'deep' ? 'deep' : 'dry');
    slots = makeSlots(); state.clusterActive.clear(); emit();
  }
  function stop(fade = 1.5) {
    if (!running) return; running = false;
    for (const s of slots) if (s.voice) { engine.release(s.voice, fade); markEnd(s.star); }
    engine.releaseGroup('cluster', fade);   // belt and braces: anything in the group, not just the slots' current voices
    slots = []; engine.setSpace(prevSpace); emit();
  }
  function markStart(star) { state.clusterActive.set(star.id, { w: 0, start: clock.now(), end: null }); }
  function markEnd(star) { const a = state.clusterActive.get(star.id); if (a) a.end = clock.now(); }

  function update() {
    const now = clock.now();
    if (running) {
      for (const s of slots) {
        if (now < s.nextAt) continue;
        if (s.voice) { engine.release(s.voice, 1.8); markEnd(s.star); }   // stopAt = 2.9 s < shortest hold (3.4 s): ≤ 1 fading voice per slot
        s.idx = (s.idx + s.stride) % s.bin.length; const star = s.bin[s.idx];
        const fadeIn = s.voice ? 2.6 : 3.2;
        s.voice = engine.play(star, { group: 'cluster', level: s.level, fadeIn, pan: mapping.pan(renderer.screenXNorm(star)) });
        s.star = star; heard++; markStart(star);
        s.hold = HOLD[opts.time]; s.nextAt = now + s.hold * (0.85 + 0.3 * hash01(star.id + 'h'));
      }
    }
    // visual weights: ramp in over 2.5 s, out over 2 s; a star only glows while its voice is really in the registry
    for (const [id, a] of state.clusterActive) {
      if (a.end === null && !engine.hasLiveVoice(id, 'cluster')) a.end = now;
      const wi = Math.min(1, (now - a.start) / 2.5); const wo = a.end === null ? 1 : Math.max(0, 1 - (now - a.end) / 2.0);
      a.w = Math.min(wi, wo) * 0.9; if (a.end !== null && wo <= 0) state.clusterActive.delete(id);
    }
  }
  function setOption(key, val) {
    if (opts[key] === val) return; opts[key] = val;
    if (!running) return;
    if (key === 'space') engine.setSpace(val === 'deep' ? 'deep' : 'dry');
    if (key === 'density') { // rebuild slots with crossfade
      for (const s of slots) if (s.voice) { engine.release(s.voice, 1.8); markEnd(s.star); }
      slots = makeSlots();
    }
    if (key === 'time') { const now = clock.now(); for (const s of slots) s.nextAt = Math.min(s.nextAt, now + HOLD[val] * hash01(String(s.idx) + 't')); }
    emit();
  }
  return { setStars, start, stop, update, setOption, on: (fn) => listeners.add(fn), get running() { return running; }, get heard() { return heard; }, get opts() { return opts; }, get elapsed() { return clock.now() - t0; } };
}

export function createSweep({ clock, engine, mapping, renderer, state }) {
  let sorted = []; let stats = null; let running = false; let t0 = 0; let ptr = 0; let dur = 45; let onEnd = null;
  let density = new Map();
  function setStars(list, st) {
    stats = st; sorted = list.slice().sort((a, b) => a._x - b._x);
    density = new Map();
    for (let i = 0; i < sorted.length; i++) { // neighbours within ±0.008 in x
      let n = 0; for (let j = i - 1; j >= 0 && sorted[i]._x - sorted[j]._x < 0.008; j--) n++; for (let j = i + 1; j < sorted.length && sorted[j]._x - sorted[i]._x < 0.008; j++) n++;
      density.set(sorted[i].id, n);
    }
  }
  function start(duration = 45, done = null) { running = true; t0 = clock.now(); ptr = 0; dur = duration; onEnd = done; state.sweep.active = true; state.sweep.x = -0.02; }
  function stop() { if (!running) return; running = false; state.sweep.active = false; engine.releaseGroup('sweep', 0.3); }
  function update() {
    if (!running) return;
    const now = clock.now(); const x = -0.02 + ((now - t0) / dur) * 1.06; state.sweep.x = x;
    let budget = 3;
    while (ptr < sorted.length && sorted[ptr]._x <= x) {
      const s = sorted[ptr++]; state.flashes.set(s.id, now);
      if (budget-- <= 0) continue;
      const d = density.get(s.id) || 0; const m = mapping.forStar(s);
      engine.play(s, { group: 'sweep', pluck: true, duration: 0.5 + 1.3 * m.periodNorm, level: 0.9 / Math.sqrt(1 + d / 3), pan: mapping.pan(renderer.screenXNorm(s)) });
    }
    if (x > 1.04) { stop(); if (onEnd) onEnd(); }
  }
  const periodAt = (x) => Math.exp(stats.logP.min + ((Math.max(0.03, Math.min(0.97, x)) - 0.03) / 0.94) * (stats.logP.max - stats.logP.min));
  return { setStars, start, stop, update, periodAt, get running() { return running; }, get progress() { return running ? Math.max(0, Math.min(1, (state.sweep.x + 0.02) / 1.06)) : 0; } };
}

// ---------- presets & random constellation ----------
function quantileBins(list, n, key) {
  const s = list.slice().sort((a, b) => key(a) - key(b)); const out = [];
  for (let i = 0; i < n; i++) { const a = Math.floor((i * s.length) / n); const b = Math.floor(((i + 1) * s.length) / n); if (b > a) out.push(s.slice(a, b)); }
  return out;
}
function median(arr) { const s = arr.slice().sort((a, b) => a - b); return s.length ? s[Math.floor(s.length / 2)] : 0; }
function representative(bin) { // closest to the bin's median amplitude and median [Fe/H]
  const ma = median(bin.map((s) => s.amplitude)); const mf = median(bin.map((s) => s.feh ?? -1.5));
  let best = bin[0]; let bd = Infinity;
  for (const s of bin) { const d = Math.pow((s.amplitude - ma) / 0.3, 2) + Math.pow(((s.feh ?? -1.5) - mf) / 0.4, 2); if (d < bd) { bd = d; best = s; } }
  return best;
}

export function preset(name, stars, stats) {
  if (name === 'rrab') return quantileBins(stars.filter((s) => s.subtype === 'RRab'), 5, (s) => s.period).map(representative);
  if (name === 'rrc') return quantileBins(stars.filter((s) => s.subtype === 'RRc'), 5, (s) => s.period).map(representative);
  if (name === 'poor') {
    const cut = stats.feh ? stats.feh.p15 : -2; const poor = stars.filter((s) => s.feh !== null && s.feh <= cut);
    return quantileBins(poor.length > 12 ? poor : stars, 6, (s) => s.period).map(representative);
  }
  return [];
}

export function randomConstellation(stars, mapping, rng = Math.random) {
  const n = 4 + Math.floor(rng() * 3); // 4–6 voices spanning the period range
  const bins = quantileBins(stars, n, (s) => s.period); const out = []; const notes = new Set();
  for (const bin of bins) {
    const cands = bin.filter((s) => { const a = mapping.ampNorm(s); return a > 0.15 && a < 0.95; });
    const pool = cands.length ? cands : bin;
    for (let tries = 0; tries < 12; tries++) {
      const s = pool[Math.floor(rng() * pool.length)]; const note = Math.round(mapping.pitch(s).midi);
      if (!notes.has(note) || tries === 11) { notes.add(note); out.push(s); break; }
    }
  }
  return out;
}
