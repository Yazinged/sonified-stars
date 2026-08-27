// main.js — bootstrap, application state and actions, shared frame loop, self-test
import { loadStars, fromJSON, fromCSV, parseJSONText, computeStats } from './data.js';
import { createMapping, DEFAULT_SETTINGS } from './mapping.js';
import { createClock } from './clock.js';
import { createAudioEngine, CAPS, SPACES, buildReverb } from './audio.js';
import { createRenderer } from './render.js';
import { createCluster, createSweep, preset, randomConstellation } from './modes.js';
import { createUI } from './ui.js';

const params = new URLSearchParams(location.search);
const TEST = params.get('test') === '1';
const errors = [];
window.addEventListener('error', (e) => errors.push(String(e.message || e)));
window.addEventListener('unhandledrejection', (e) => errors.push(String((e.reason && e.reason.message) || e.reason)));

const settings = { ...DEFAULT_SETTINGS };
const state = {
  stage: 'loading', entered: false, paused: false, science: false, mode: 'free',
  selected: [], focus: null, hover: null, detailOpen: false,
  flashes: new Map(), clusterActive: new Map(), sweep: { active: false, x: 0 },
  stars: [], stats: null, meta: {}, rejected: 0,
};

const clock = createClock();
let mapping = createMapping({ logP: { p01: -1.5, p99: 0 }, amp: { p05: 0.1, p95: 1.2 }, feh: null }, settings);
// modules hold this proxy so a dataset swap (new mapping instance) is picked up everywhere
const mappingProxy = {
  get settings() { return settings; }, get stats() { return mapping.stats; },
  forStar: (s) => mapping.forStar(s), describe: (s) => mapping.describe(s), pitch: (s) => mapping.pitch(s),
  pan: (x) => mapping.pan(x), ampNorm: (s) => mapping.ampNorm(s), fehNorm: (s) => mapping.fehNorm(s), periodNorm: (s) => mapping.periodNorm(s),
};
const engine = createAudioEngine({ clock, mapping: mappingProxy, settings });
const canvas = document.getElementById('field');
const renderer = createRenderer({ canvas, clock, mapping: mappingProxy, state, settings });
let ui = null; let cluster = null; let sweep = null;

// ---------- actions ----------
const actions = {
  state, settings, clock, engine, renderer, mapping: () => mapping,
  get stars() { return state.stars; }, get stats() { return state.stats; },

  enter() {
    if (state.entered) return; state.entered = true; state.stage = 'main'; document.body.dataset.stage = 'main';
    engine.resume(); // not awaited: an autoplay-blocked context resolves only after a gesture
    renderer.setDim(1);
    ui.onEntered();
    if (!engine.supported) ui.toast('Web Audio is not available in this browser — the field is visual only.', true);
  },
  async gesture() { if (engine.supported && engine.state !== 'running') await engine.resume(); },

  addVoice(star, { focus = true, quiet = false } = {}) {
    if (!star) return false;
    const already = state.selected.some((s) => s.id === star.id);
    if (!already) {
      if (state.selected.length >= CAPS.interactive) { if (!quiet) ui.toast(`The constellation is full (${CAPS.interactive} voices). Remove one to add another.`); if (focus) this.focusStar(star); return false; }
      state.selected.push(star);
      if (state.mode !== 'cluster') { const v = engine.play(star, { group: 'interactive', pan: mapping.pan(renderer.screenXNorm(star)), level: state.mode === 'sweep' ? 0.3 : 1 }); if (v && engine.supported && engine.state !== 'running' && !quiet) this.gesture(); }
      ui.announce(`${star.id} added. ${mapping.describe(star).sentence}`);
    }
    if (focus) this.focusStar(star);
    ui.syncSelection();
    return true;
  },
  removeVoice(star) {
    const i = state.selected.findIndex((s) => s.id === star.id); if (i < 0) return;
    state.selected.splice(i, 1); engine.releaseStar(star.id, 0.7);
    if (state.focus === star) ui.syncDetail();
    ui.syncSelection(); ui.announce(`${star.id} removed.`);
  },
  toggleVoice(star) { if (state.selected.some((s) => s.id === star.id)) this.removeVoice(star); else this.addVoice(star); },
  focusStar(star) {
    state.focus = star || null; state.detailOpen = !!star;
    engine.focusVoice(star ? engine.voiceFor(star.id) : null);
    ui.syncDetail();
  },
  closeDetail() { state.focus = null; state.detailOpen = false; engine.focusVoice(null); ui.syncDetail(); },
  // Clear = full reset: leave any mode, force-stop every registered voice, empty the constellation
  clearAll({ announce } = {}) {
    if (state.mode === 'cluster') this.stopCluster({ hard: true }); if (state.mode === 'sweep') this.stopSweep();
    engine.panic(0.2);
    for (const s of state.selected) { s._muted = false; s._solo = false; }
    state.selected = []; state.clusterActive.clear(); state.flashes.clear();
    ui.syncSelection(); ui.syncDetail(); if (announce) ui.toast(announce);
  },
  replay() {
    const list = state.selected.slice();
    for (const s of list) engine.releaseStar(s.id, 0.4);
    list.forEach((s, i) => setTimeout(() => { if (state.selected.includes(s) && state.mode !== 'cluster') engine.play(s, { group: 'interactive', fadeIn: 0.5, pan: mapping.pan(renderer.screenXNorm(s)) }); if (state.focus === s) engine.focusVoice(engine.voiceFor(s.id)); }, 260 * (i + 1)));
  },
  setMute(star, m) { engine.setMute(star.id, m); star._muted = m; ui.syncSelection(); },
  setSolo(star, s) { for (const o of state.selected) if (o !== star) { o._solo = false; engine.setSolo(o.id, false); } star._solo = s; engine.setSolo(star.id, s); ui.syncSelection(); },
  setSelection(list, { announce } = {}) {
    for (const s of state.selected.slice()) engine.releaseStar(s.id, 0.8); state.selected = []; ui.syncSelection();
    list.forEach((s, i) => setTimeout(() => this.addVoice(s, { focus: false, quiet: true }), 220 * i));
    state.focus = null; ui.syncDetail();
    if (announce) ui.toast(announce);
  },
  randomConstellation() { const list = randomConstellation(state.stars, mapping); this.setSelection(list, { announce: `Random constellation · ${list.length} stars across the period range` }); },
  applyPreset(name) {
    const list = preset(name, state.stars, state.stats);
    const label = { rrab: 'RRab Chorus', rrc: 'RRc Choir', poor: 'Metal-Poor Night' }[name];
    this.setSelection(list, { announce: `${label} · ${list.length} stars` });
  },

  // Space: pause freezes the clock, leaves cluster/sweep and force-stops every voice; play resumes the constellation
  togglePause(force) {
    const p = typeof force === 'boolean' ? force : !state.paused; if (p === state.paused) return; state.paused = p;
    if (p) {
      if (state.mode === 'cluster') this.stopCluster({ hard: true }); if (state.mode === 'sweep') this.stopSweep();
      clock.pause(); engine.setPaused(true); engine.panic(0.25);
    } else {
      clock.resume(); engine.setPaused(false);
      state.selected.forEach((s, i) => setTimeout(() => { if (!state.paused && state.mode === 'free' && state.selected.includes(s)) { engine.play(s, { group: 'interactive', fadeIn: 0.6, pan: mapping.pan(renderer.screenXNorm(s)) }); engine.setMute(s.id, !!s._muted); engine.setSolo(s.id, !!s._solo); if (state.focus === s) engine.focusVoice(engine.voiceFor(s.id)); } }, 120 * i));
    }
    document.body.classList.toggle('paused', p); ui.syncTop(); ui.syncDetail();
  },
  toggleScience(force) {
    state.science = typeof force === 'boolean' ? force : !state.science; if (state.science) renderer.resetCamera(); ui.syncTop();
    ui.announce(state.science ? 'Science overlay on: horizontal axis period in days, log scale; vertical axis amplitude in magnitudes; colour is metallicity.' : 'Science overlay off.');
  },
  startCluster() {
    if (state.mode === 'cluster') return; if (state.mode === 'sweep') this.stopSweep(); if (state.paused) this.togglePause(false);
    state.mode = 'cluster'; document.body.classList.add('cluster-on');
    for (const s of state.selected) engine.releaseStar(s.id, 2.0);
    renderer.resetCamera(); renderer.cam.tzoom = 1.1; cluster.start(); ui.syncMode();
  },
  stopCluster({ hard = false } = {}) {
    if (state.mode !== 'cluster') return; state.mode = 'free'; document.body.classList.remove('cluster-on');
    cluster.stop(hard ? 0.2 : 1.5); renderer.resetCamera();
    if (!hard) state.selected.forEach((s, i) => setTimeout(() => { if (state.mode === 'free' && !state.paused && state.selected.includes(s)) engine.play(s, { group: 'interactive', fadeIn: 1.2, pan: mapping.pan(renderer.screenXNorm(s)) }); }, 300 * i));
    ui.syncMode();
  },
  toggleCluster() { if (state.mode === 'cluster') this.stopCluster(); else this.startCluster(); },
  startSweep() {
    if (state.mode === 'sweep') return; if (state.mode === 'cluster') this.stopCluster(); if (state.paused) this.togglePause(false);
    state.mode = 'sweep'; for (const s of state.selected) engine.setVoiceLevel(engine.voiceFor(s.id), 0.3);
    renderer.resetCamera(); sweep.start(renderer.reducedMotion ? 30 : 45, () => { this.stopSweep(); ui.toast('Sweep complete — the whole population, short to long periods.'); }); ui.syncMode();
  },
  stopSweep() {
    if (state.mode !== 'sweep') return; state.mode = 'free'; sweep.stop();
    for (const s of state.selected) engine.setVoiceLevel(engine.voiceFor(s.id), 1); ui.syncMode();
  },
  toggleSweep() { if (state.mode === 'sweep') this.stopSweep(); else this.startSweep(); },

  setQuantize(q) { settings.quantize = q; engine.retune(); ui.syncDetail(); },
  setTimeScale(ts) { settings.timeScale = ts; clock.setTimeScale(ts); ui.syncDetail(); },
  setMetalHarmonics(on) { settings.metalHarmonics = on; engine.retune(); ui.syncDetail(); },
  setMaster(v) { engine.setMaster(v); },
  setSpace(mode) { engine.setSpace(mode); },

  flyTo(star) { renderer.flyTo(star); },
  search(q) {
    const s = q.trim().toLowerCase(); if (!s) return [];
    const out = [];
    for (const st of state.stars) {
      const id = st.id.toLowerCase(); const type = st.subtype.toLowerCase();
      if (id.includes(s) || (st.gaia && st.gaia.includes(s)) || type === s || type.replace('rr', '') === s) out.push(st);
      if (out.length >= 40) break;
    }
    return out;
  },
  summary() {
    const sel = state.selected; if (!sel.length) return `${state.stars.length} RR Lyrae · periods ${state.stats.period.min.toFixed(2)}–${state.stats.period.max.toFixed(2)} d`;
    const ps = sel.map((s) => s.period); const fs = sel.filter((s) => s.feh !== null).map((s) => s.feh);
    const ab = sel.filter((s) => s.subtype === 'RRab').length; const c = sel.length - ab;
    const fm = (v) => `${v < 0 ? '−' : ''}${Math.abs(v).toFixed(1)}`;
    const fehPart = fs.length ? ` · [Fe/H] ${fm(Math.min(...fs))} to ${fm(Math.max(...fs))}` : '';
    return `${sel.length} RR Lyrae (${ab} RRab, ${c} RRc) · periods ${Math.min(...ps).toFixed(2)}–${Math.max(...ps).toFixed(2)} d${fehPart}`;
  },
  capture() { return { dataURL: renderer.exportImage({ summary: this.summary() }), summary: this.summary() }; },

  async loadDataset(file) {
    try {
      const text = await file.text();
      const parsed = /\.csv$/i.test(file.name) ? fromCSV(text) : fromJSON(parseJSONText(text));
      if (!parsed.stars.length) { ui.toast('No usable stars found in that file (need period and amplitude columns).', true); return; }
      installDataset(parsed);
      ui.toast(`Loaded ${parsed.stars.length} stars from ${file.name}${parsed.rejected ? ` (${parsed.rejected} rows skipped)` : ''}.`);
    } catch (e) { ui.toast(`Could not read ${file.name}: ${e.message}`, true); }
  },
};

function installDataset(parsed) {
  // tear down anything playing
  if (state.mode === 'cluster') actions.stopCluster(); if (state.mode === 'sweep') actions.stopSweep();
  actions.clearAll(); state.focus = null; state.hover = null;
  state.stars = parsed.stars; state.rejected = parsed.rejected; state.meta = parsed.meta || {};
  state.stats = computeStats(state.stars);
  mapping = createMapping(state.stats, settings);
  renderer.setStars(state.stars, state.stats);
  cluster.setStars(state.stars, state.stats); sweep.setStars(state.stars, state.stats);
  engine.retune();
  if (ui) { ui.syncSelection(); ui.syncDetail(); }
}

// ---------- frame loop ----------
let last = performance.now(); let panTimer = 0;
function step(dt) {
  renderer.frame(dt);
  if (cluster) cluster.update(); if (sweep) sweep.update();
  engine.tick();
  panTimer += dt;
  if (panTimer > 0.2) { panTimer = 0; for (const s of state.selected) engine.setPan(engine.voiceFor(s.id), mapping.pan(renderer.screenXNorm(s))); }
  if (ui) ui.frame(dt);
}
function loop(ts) {
  const dt = Math.min(0.1, (ts - last) / 1000); last = ts;
  try { step(dt); } catch (e) { errors.push(`frame: ${e && e.message}`); console.error(e); } // one bad frame must never kill the loop
  requestAnimationFrame(loop);
}

// ---------- boot ----------
async function boot() {
  renderer.resize(); window.addEventListener('resize', () => renderer.resize());
  cluster = createCluster({ clock, engine, mapping: mappingProxy, renderer, state });
  sweep = createSweep({ clock, engine, mapping: mappingProxy, renderer, state });
  ui = createUI({ actions, state, settings, clock, engine, renderer, mapping: mappingProxy, cluster, sweep, TEST });
  requestAnimationFrame(loop);
  setInterval(() => engine.tick(), 80); // keeps envelopes scheduled when rAF is throttled
  try {
    const parsed = await loadStars('data/stars.json');
    if (!parsed.stars.length) throw new Error('dataset empty');
    ui.setLoadStatus('Mapping light to sound…');
    installDataset(parsed);
    renderer.startReveal();
    await new Promise((r) => setTimeout(r, TEST ? 50 : 600));
    ui.setLoadStatus(`${state.stars.length.toLocaleString()} stars · ${state.stats.nAb} RRab · ${state.stats.nC} RRc`);
    ui.enableEnter();
    state.stage = 'ready'; document.body.dataset.stage = 'ready';
  } catch (e) {
    errors.push(String(e.message || e));
    ui.setLoadStatus('Could not load the star catalogue. Serve this folder over HTTP (python -m http.server 8050) and reload.');
  }
  if (TEST) runSelfTest();
  if (params.get('test') === 'cluster') runClusterTest();
}

// ---------- test hooks ----------
window.__sonified = {
  get starsLoaded() { return state.stars.length; },
  voices: () => engine.snapshot(),
  clock: () => ({ now: clock.now(), tau: clock.tau(), rate: clock.rate, source: clock.source, timeScale: clock.timeScale, paused: clock.paused, audioState: engine.state }),
  mapping: (star) => mapping.forStar(typeof star === 'string' ? state.stars.find((s) => s.id === star) : star),
  describe: (star) => mapping.describe(typeof star === 'string' ? state.stars.find((s) => s.id === star) : star),
  state, settings, actions, stars: () => state.stars, stats: () => state.stats, errors, step,
};

async function runSelfTest() {
  const pre = document.getElementById('selftest'); pre.hidden = false; pre.textContent = 'selftest: running…';
  engine.setMuted(true);
  actions.enter();
  const ab = state.stars.filter((s) => s.subtype === 'RRab').sort((a, b) => a.period - b.period);
  const c = state.stars.filter((s) => s.subtype === 'RRc').sort((a, b) => a.period - b.period);
  const rrab = ab[Math.floor(ab.length / 2)]; const rrc = c[Math.floor(c.length / 2)];
  const poor = state.stars.filter((s) => s !== rrab && s !== rrc && s.feh !== null).sort((a, b) => a.feh - b.feh)[0];
  for (const s of [rrab, rrc, poor]) actions.addVoice(s, { focus: s === rrab, quiet: true });
  const wallAtStart = performance.now() / 1000; const audioAtStart = engine.ctx ? engine.ctx.currentTime : 0;
  let reported = false;
  const report = () => {
    const snap = engine.snapshot(); const now = clock.now();
    const lines = [];
    lines.push(`SONIFIED STARS — self-test (${new Date().toISOString()})`);
    lines.push(`stars loaded: ${state.stars.length} (RRab ${state.stats.nAb}, RRc ${state.stats.nC}; rejected ${state.rejected}; curve sources ${JSON.stringify(state.stats.sources)})`);
    lines.push(`audio: supported=${engine.supported} state=${engine.state} muted=${engine.muted} master=${settings.master} clockSource=${clock.source}`);
    lines.push(`voices active: ${snap.filter((v) => !v.releasing).length} (selected ${state.selected.length})`);
    let maxDrift = 0;
    for (const s of [rrab, rrc, poor]) {
      const m = mapping.forStar(s); const v = snap.find((o) => o.star === s.id);
      lines.push(`  ${s.id} ${s.subtype} P=${s.period.toFixed(4)} d A=${s.amplitude.toFixed(2)} [Fe/H]=${s.feh} → ${m.note} ${m.hz.toFixed(2)} Hz · level ${m.level.toFixed(2)} depth ${m.depth.toFixed(2)} · partials [${m.partialsRaw.map((a) => a.toFixed(3)).join(', ')}] · rise ${s.shape.rise.toFixed(2)}φ · voice=${v ? v.id : 'none'}`);
      if (v && v.lastClockT !== undefined) {
        // the renderer's phase function evaluated at the instant of the last audio ramp point vs. the phase the audio scheduler used
        const visual = clock.phase(s, v.lastClockT);
        let d = Math.abs(visual - v.lastPhase); d = Math.min(d, 1 - d); maxDrift = Math.max(maxDrift, d);
        lines.push(`    phase now ${clock.phase(s, now).toFixed(4)} · audio-scheduled ${v.lastPhase.toFixed(4)} for clock t=${v.lastClockT.toFixed(3)} (${(v.lastClockT - now).toFixed(3)} s ahead) · visual at that instant ${visual.toFixed(4)} · drift ${d.toExponential(2)}`);
      }
    }
    const order = [rrab, rrc, poor].map((s) => ({ p: s.period, hz: mapping.forStar(s).hz })).sort((a, b) => a.p - b.p);
    const monotone = order.every((o, i) => i === 0 || o.hz <= order[i - 1].hz);
    const inRange = order.every((o) => o.hz >= 65 && o.hz <= 524);
    lines.push(`pitch check: shorter period → higher pitch: ${monotone ? 'OK' : 'FAIL'} · all within C2–C5 (65–524 Hz): ${inRange ? 'OK' : 'FAIL'}`);
    lines.push(`phase drift visual vs audio (max over voices): ${maxDrift.toExponential(2)} cycles`);
    if (engine.ctx && clock.source === 'audio') lines.push(`wall clock vs audio clock skew since start: ${((performance.now() / 1000 - wallAtStart) - (engine.ctx.currentTime - audioAtStart)) * 1000 > 0 ? '+' : ''}${(((performance.now() / 1000 - wallAtStart) - (engine.ctx.currentTime - audioAtStart)) * 1000).toFixed(1)} ms (irrelevant: visuals and audio both read AudioContext.currentTime)`);
    lines.push(`time scale ${settings.timeScale}× · rate ${clock.rate} · ${rrab.id} cycle ${mapping.forStar(rrab).secondsPerCycle.toFixed(2)} s`);
    lines.push(`registry: ${engine.registrySize} voices · created ${engine.stats.created} · stopped ${engine.stats.stopped} · hard-stopped ${engine.stats.hardStopped}`);
    lines.push(`errors: ${errors.length ? errors.join(' | ') : 'none'}`);
    if (engine.state !== 'running') lines.push('note: audio context is not running (no user gesture yet) — clock is on the wall-clock fallback; click anywhere to hand the clock to AudioContext.currentTime.');
    pre.textContent = lines.join('\n');
    console.log(pre.textContent);
    window.__sonified.selftest = { lines, maxDrift, voices: snap, monotone, inRange, errors: errors.slice(), audioState: engine.state };
    reported = true;
  };
  setTimeout(report, 2000);
  // if the context only starts after a later gesture, report again with live audio numbers
  if (engine.ctx) engine.ctx.addEventListener('statechange', () => { if (engine.ctx.state === 'running' && reported) setTimeout(report, 2000); });
}

// ---------- cluster self-test (?test=cluster): deterministic, offline-rendered ----------
// Builds an isolated clock + engine on an OfflineAudioContext, runs Play the Cluster
// (dense: 16 slots, fast: 4 s holds, deep space, 64× time scale) for 3 minutes of
// simulated time by stepping the render with suspend()/resume(), then stops it and
// renders 8 more seconds. Nothing waits on the wall clock.
async function runClusterTest() {
  const pre = document.getElementById('selftest'); pre.hidden = false; pre.textContent = 'cluster self-test: rendering…';
  if (!state.stars.length) { pre.textContent = 'cluster self-test: no stars loaded'; return; }
  const lines = []; const fails = [];
  const check = (ok, msg) => { lines.push(`${ok ? 'PASS' : 'FAIL'}  ${msg}`); if (!ok) fails.push(msg); };
  try {
    const SR = 8000; const RUN = 180; const TAIL = 8; const STEPS = 0.128; // 1024 frames per step at 8 kHz
    const octx = new OfflineAudioContext(2, SR * (RUN + TAIL), SR);
    const tclock = createClock(); tclock.setTimeScale(64);
    const tsettings = { ...DEFAULT_SETTINGS, timeScale: 64, space: 'deep', master: 0.35 };
    const tmapping = createMapping(state.stats, tsettings);
    const tengine = createAudioEngine({ clock: tclock, mapping: tmapping, settings: tsettings, context: octx });
    tengine.ensure();
    const tstate = { clusterActive: new Map(), flashes: new Map(), selected: [], sweep: { active: false, x: 0 } };
    const tcluster = createCluster({ clock: tclock, engine: tengine, mapping: tmapping, renderer: { screenXNorm: (s) => tmapping.periodNorm(s) }, state: tstate });
    tcluster.setStars(state.stars, state.stats); tcluster.setOption('density', 'dense'); tcluster.setOption('time', 'fast');
    const SLOTS = 16;
    let maxSounding = 0; let maxTotal = 0; let maxRegistry = 0; let maxGlow = 0; let glowMismatch = 0;
    const medians = []; let stoppedAt = null; let stepsRun = 0;
    const stepFn = () => {
      const t = octx.currentTime; stepsRun++;
      if (t >= RUN && tcluster.running) { tcluster.stop(1.5); stoppedAt = t; }
      try { tcluster.update(); tengine.tick(); } catch (e) { errors.push(`cluster-test step @${t.toFixed(2)}: ${e && e.message}`); }
      const snap = tengine.snapshot(); const live = snap.filter((v) => v.group === 'cluster' && !v.releasing);
      maxSounding = Math.max(maxSounding, live.length); maxTotal = Math.max(maxTotal, snap.length); maxRegistry = Math.max(maxRegistry, tengine.registrySize);
      if (t < RUN && live.length) { const m = live.map((v) => v.midi).sort((a, b) => a - b); medians.push(m[Math.floor(m.length / 2)]); }
      // visual highlight <-> registry: every glowing (not fading-out) star must have a live voice and vice versa
      let glowing = 0; for (const [id, a] of tstate.clusterActive) { if (a.end === null) { glowing++; if (!tengine.hasLiveVoice(id, 'cluster')) glowMismatch++; } }
      for (const v of live) if (!tstate.clusterActive.has(v.star)) glowMismatch++;
      maxGlow = Math.max(maxGlow, glowing);
    };
    const total = RUN + TAIL; let next = STEPS;
    const scheduleNext = () => { if (next < total - STEPS) { octx.suspend(next).then(() => { try { stepFn(); } catch (e) { errors.push(`cluster-test: ${e && e.message}`); } next += STEPS; scheduleNext(); octx.resume(); }); } };
    tcluster.start(); stepFn(); scheduleNext();
    const buffer = await octx.startRendering();
    tengine.tick(); // final watchdog pass at the end of the render
    const registryAfterStop = tengine.registrySize;
    const st = tengine.stats;
    const third = Math.floor(medians.length / 3);
    const mean = (a) => a.reduce((x, y) => x + y, 0) / Math.max(1, a.length);
    const mFirst = mean(medians.slice(0, third)); const mLast = mean(medians.slice(-third));
    // rendered output: RMS in windows
    const ch = [buffer.getChannelData(0), buffer.getChannelData(1)];
    const rms = (t0, t1) => { let e = 0; let n = 0; for (let i = Math.floor(t0 * SR); i < Math.min(buffer.length, Math.floor(t1 * SR)); i++) { e += ch[0][i] * ch[0][i] + ch[1][i] * ch[1][i]; n += 2; } return Math.sqrt(e / Math.max(1, n)); };
    const db = (v) => (v > 0 ? (20 * Math.log10(v)).toFixed(1) : '-inf');
    const rmsRun = rms(60, 120); const rmsLastRun = rms(RUN - 30, RUN); const rmsTail1 = rms(RUN + 2, RUN + 3); const rmsEnd = rms(RUN + TAIL - 1, RUN + TAIL);
    // reverb impulse response on its own (deep space): time to -60 dB
    const rctx = new OfflineAudioContext(1, SR * 12, SR); const rv = buildReverb(rctx, SPACES.deep);
    const imp = rctx.createBufferSource(); const ib = rctx.createBuffer(1, 64, SR); ib.getChannelData(0)[0] = 1; imp.buffer = ib; imp.connect(rv.input); rv.output.connect(rctx.destination); imp.start(0);
    const ir = await rctx.startRendering(); const d = ir.getChannelData(0); let peak = 0; for (let i = 0; i < d.length; i++) peak = Math.max(peak, Math.abs(d[i]));
    let t60 = null;
    for (let k = 1; k < 120; k++) { let e = 0; const a = Math.floor(k * 0.1 * SR); for (let i = a; i < a + SR * 0.1; i++) e = Math.max(e, Math.abs(d[i] || 0)); if (e < peak * 1e-3) { t60 = (k * 0.1).toFixed(1); break; } }

    lines.push(`SONIFIED STARS — cluster self-test (offline render, ${RUN} s cluster + ${TAIL} s tail, dense/fast/deep, 64×, ${stepsRun} scheduler steps)`);
    check(maxSounding <= SLOTS, `sounding cluster voices never exceeded the slot cap: max ${maxSounding} ≤ ${SLOTS}`);
    check(maxTotal <= 2 * SLOTS, `sounding + fading voices bounded: max ${maxTotal} ≤ ${2 * SLOTS} (engine max total ${st.maxTotal.cluster || 0}, max registry ${maxRegistry})`);
    check(st.created - st.stopped === registryAfterStop, `no leak: created ${st.created} − stopped ${st.stopped} = ${st.created - st.stopped} = registry ${registryAfterStop} (hard-stopped ${st.hardStopped})`);
    check(Math.abs(mLast - mFirst) <= 3, `no upward pitch trend: median MIDI first third ${mFirst.toFixed(2)} vs last third ${mLast.toFixed(2)} (Δ ${(mLast - mFirst).toFixed(2)} semitones, ${medians.length} samples)`);
    check(registryAfterStop === 0 && !tcluster.running, `after stop(): registry empty (${registryAfterStop}), cluster running=${tcluster.running}, glowing entries ${tstate.clusterActive.size}`);
    check(rmsEnd < 1e-4 && rmsTail1 < rmsLastRun, `master output silent after stop: RMS ${db(rmsEnd)} dBFS in the last second (during run ${db(rmsRun)} dBFS, last 30 s ${db(rmsLastRun)}, 2 s after stop ${db(rmsTail1)})`);
    check(Math.abs(20 * Math.log10(rmsLastRun / rmsRun)) < 6, `level stable through the run: last 30 s vs minutes 1–2: ${(20 * Math.log10(rmsLastRun / rmsRun)).toFixed(1)} dB`);
    check(t60 !== null && +t60 < 8, `reverb (deep) impulse response decays 60 dB in ${t60} s (finite tail, no build-up)`);
    check(glowMismatch === 0, `visual highlights match the registry: ${glowMismatch} mismatches over ${stepsRun} steps (max glowing ${maxGlow})`);
    check(!st.nonFinite, `no non-finite automation values (${st.nonFinite || 0}${st.lastNonFinite ? ' · last: ' + JSON.stringify(st.lastNonFinite) : ''})`);
    check(errors.length === 0, `no runtime errors (${errors.length}${errors.length ? ': ' + errors.slice(0, 3).join(' | ') : ''})`);
    lines.push(fails.length ? `RESULT: ${fails.length} FAILED` : 'RESULT: ALL PASS');
  } catch (e) { lines.push(`cluster self-test crashed: ${e && e.message}`); fails.push(String(e)); }
  pre.textContent = lines.join('\n'); console.log(pre.textContent);
  window.__sonified.clusterTest = { lines, fails };
}


boot();
