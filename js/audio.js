// audio.js — Web Audio engine
//
// Voice graph:  Oscillator(PeriodicWave from the star's Fourier partials)
//               → lowpass filter (opened by the light curve)
//               → env gain (light-curve swell, scheduled from the shared clock)
//               → fade gain (click-free entry / release)
//               → vol gain (mute / solo / group level)
//               → StereoPanner (screen x)
//               → voice bus → pause gain → [dry, reverb send] → compressor/limiter → master → out
//
// Every parameter change goes through setTargetAtTime / linearRampToValueAtTime.
// The envelope scheduler writes ~250 ms of ramps ahead, evaluating the star's
// light curve at phases taken from the shared clock, so audio and visuals cannot drift.
//
// Voice ownership: `voices` is the single registry. A voice leaves it only after its
// oscillator has stopped (onended, or the tick() watchdog once stopAt has passed).
// Per group there is a hard cap on sounding voices (CAPS) and an equal allowance for
// fading voices; anything beyond is hard-stopped. `panic()` force-stops everything,
// drains the reverb and resets the master chain — used by Stop/Clear/Pause.

import { sampleCurve } from './lightcurve.js';

export const CAPS = { interactive: 8, cluster: 16, sweep: 12 };
const GROUP_LEVEL = { interactive: 0.34, cluster: 0.3, sweep: 0.3 };
const LOOK = 0.25;     // seconds of envelope scheduled ahead
const STEP = 1 / 80;   // envelope resolution

// Reverb feedback. The comb damping filters are Butterworth (Q = −3 dB, no resonant
// peak) so the loop gain is exactly `fb` (< 1) at every frequency: the tail decays
// (RT60 ≈ 1.4 / 3.1 / 4.6 s) and nothing can build up or ring on after the voices stop.
export const SPACES = {
  dry: { wet: 0.06, fb: 0.62, damp: 2200 },
  normal: { wet: 0.2, fb: 0.8, damp: 2800 },
  deep: { wet: 0.42, fb: 0.86, damp: 3200 },
};
const COMB_TIMES = [0.0743, 0.0917, 0.1031, 0.1187];

function buildAllpass(c, src, time, coef) {
  const sumIn = c.createGain(); const delay = c.createDelay(0.2); delay.delayTime.value = time;
  const out = c.createGain(); const fb = c.createGain(); fb.gain.value = coef; const neg = c.createGain(); neg.gain.value = -coef;
  src.connect(sumIn); sumIn.connect(delay); delay.connect(out); out.connect(fb); fb.connect(sumIn); src.connect(neg); neg.connect(out);
  return out;
}
// Schroeder-style: pre-delay → 4 damped feedback combs in parallel → 2 allpasses. Exported so the self-test can measure it.
export function buildReverb(c, space = SPACES.normal) {
  const input = c.createGain(); const output = c.createGain(); output.gain.value = 0.6;
  const pre = c.createDelay(0.2); pre.delayTime.value = 0.021; input.connect(pre);
  const sum = c.createGain(); sum.gain.value = 0.25; const combs = [];
  for (const t of COMB_TIMES) {
    const d = c.createDelay(0.5); d.delayTime.value = t;
    const lp = c.createBiquadFilter(); lp.type = 'lowpass'; lp.frequency.value = space.damp; lp.Q.value = -3; // Butterworth: |H| ≤ 1
    const fb = c.createGain(); fb.gain.value = space.fb;
    pre.connect(d); d.connect(lp); lp.connect(fb); fb.connect(d); d.connect(sum); combs.push({ d, lp, fb });
  }
  const ap = buildAllpass(c, buildAllpass(c, sum, 0.0051, 0.7), 0.0031, 0.7);
  ap.connect(output);
  return { input, output, combs };
}

export function createAudioEngine({ clock, mapping, settings, context = null }) {
  const AC = window.AudioContext || window.webkitAudioContext;
  let supported = typeof AC === 'function' || !!context;
  const offline = !!context;          // injected (Offline)AudioContext for deterministic tests
  let ctx = null; let g = null;
  const voices = new Map(); const byStar = new Map(); let nextId = 1;
  const waveCache = new Map();
  let analyser = null; let analyserVoice = null; let analyserBuf = null;
  let muted = false; let paused = false; let lastError = null;
  const listeners = new Set();
  const emit = (type, detail) => listeners.forEach((fn) => { try { fn(type, detail); } catch (e) { /* listener error ignored */ } });
  const stats = { created: 0, stopped: 0, hardStopped: 0, maxSounding: {}, maxTotal: {}, panics: 0 };

  function ensure() {
    if (ctx || !supported) return ctx;
    try {
      ctx = context || new AC({ latencyHint: 'interactive' });
      g = {};
      g.voiceBus = ctx.createGain();
      g.pauseGain = ctx.createGain(); g.pauseGain.gain.value = paused ? 0 : 1;
      g.dry = ctx.createGain();
      const sp = SPACES[settings.space] || SPACES.normal;
      g.send = ctx.createGain(); g.send.gain.value = sp.wet;
      g.reverb = buildReverb(ctx, sp);
      g.comp = ctx.createDynamicsCompressor();
      g.comp.threshold.value = -16; g.comp.knee.value = 12; g.comp.ratio.value = 8; g.comp.attack.value = 0.004; g.comp.release.value = 0.25;
      g.master = ctx.createGain(); g.master.gain.value = muted ? 0 : settings.master;
      g.voiceBus.connect(g.pauseGain); g.pauseGain.connect(g.dry); g.dry.connect(g.comp);
      g.pauseGain.connect(g.send); g.send.connect(g.reverb.input); g.reverb.output.connect(g.comp);
      g.comp.connect(g.master); g.master.connect(ctx.destination);
      analyser = ctx.createAnalyser(); analyser.fftSize = 1024; analyser.smoothingTimeConstant = 0.6; analyserBuf = new Float32Array(analyser.fftSize);
      clock.attachAudio(ctx, { force: offline });
      if (!offline) ctx.addEventListener('statechange', () => emit('state', ctx.state));
    } catch (e) { supported = false; lastError = e; ctx = null; }
    return ctx;
  }

  async function resume() {
    ensure();
    if (!ctx || offline) return !!ctx;
    if (ctx.state !== 'running') { try { await ctx.resume(); } catch (e) { lastError = e; } }
    return ctx.state === 'running';
  }
  const running = () => !!ctx && (offline || ctx.state === 'running');

  // ---------- per-star timbre ----------
  function waveFor(star, map) {
    let w = waveCache.get(star.id);
    if (w) return w;
    const n = map.partials.length + 1; const real = new Float32Array(n); const imag = new Float32Array(n);
    for (let k = 1; k < n; k++) { const a = map.partials[k - 1]; const ph = map.phases[k - 1]; real[k] = a * Math.cos(ph); imag[k] = -a * Math.sin(ph); }
    w = ctx.createPeriodicWave(real, imag, { disableNormalization: true });
    waveCache.set(star.id, w);
    return w;
  }

  // b is normalized brightness in [0,1]; curve sampling can return -1e-9 from float noise, and
  // Math.pow(negative, 1.25) is NaN, so clamp before any mapping touches an AudioParam.
  const clamp01 = (b) => (Number.isFinite(b) ? Math.min(1, Math.max(0, b)) : 0);
  const envValue = (map, b) => { b = clamp01(b); return map.level * ((1 - map.depth) + map.depth * Math.pow(b, 1.25)); };
  const cutoffValue = (map, b) => { b = clamp01(b); return Math.max(160, map.hz * (map.cutoffFloor + (map.cutoffCeil - map.cutoffFloor) * (0.35 + 0.65 * map.depth) * b)); };

  // ---------- registry helpers ----------
  // hard-stopped voices (gone within ~50 ms) are not counted against the caps
  function countGroup(group, includeFading = false) { let n = 0; for (const v of voices.values()) if (v.group === group && !v.disposed && !v.hard && (includeFading || !v.releasing)) n++; return n; }
  function oldestInGroup(group, fadingOnly = false) {
    let best = null;
    for (const v of voices.values()) if (v.group === group && !v.disposed && !v.hard && (fadingOnly ? v.releasing : !v.releasing) && (!best || v.startedAt < best.startedAt)) best = v;
    return best;
  }
  function track(group) {
    const s = countGroup(group); const t = countGroup(group, true);
    stats.maxSounding[group] = Math.max(stats.maxSounding[group] || 0, s);
    stats.maxTotal[group] = Math.max(stats.maxTotal[group] || 0, t);
  }

  function play(star, opts = {}) {
    const c = ensure(); if (!c) return null;
    const group = opts.group || 'interactive';
    if (group === 'interactive' && byStar.has(star.id)) return byStar.get(star.id);
    if (countGroup(group) >= CAPS[group]) {
      if (group === 'interactive') return null;
      const old = oldestInGroup(group); if (old) release(old, group === 'sweep' ? 0.12 : 1.2);
    }
    // bound the fading allowance: never more than CAPS fading voices per group
    while (countGroup(group, true) - countGroup(group) > CAPS[group]) { const old = oldestInGroup(group, true); if (!old) break; hardStop(old, 0.03); }
    const now = c.currentTime; const map = mapping.forStar(star);
    const phase = clock.phase(star, clock.fromAudioTime(now)); const b0 = sampleCurve(star.curve, phase);
    const osc = c.createOscillator(); osc.setPeriodicWave(waveFor(star, map)); osc.frequency.value = map.hz;
    const filter = c.createBiquadFilter(); filter.type = 'lowpass'; filter.Q.value = map.q; filter.frequency.value = cutoffValue(map, b0);
    const env = c.createGain(); env.gain.setValueAtTime(envValue(map, b0), now);
    const fade = c.createGain(); fade.gain.setValueAtTime(0, now);
    const vol = c.createGain(); vol.gain.value = (opts.level ?? 1) * GROUP_LEVEL[group];
    const pan = c.createStereoPanner ? c.createStereoPanner() : null; if (pan) pan.pan.value = opts.pan ?? 0;
    osc.connect(filter); filter.connect(env); env.connect(fade); fade.connect(vol);
    if (pan) { vol.connect(pan); pan.connect(g.voiceBus); } else vol.connect(g.voiceBus);
    osc.start(now);
    const fadeIn = opts.fadeIn ?? 0.5;
    if (opts.pluck) {
      fade.gain.linearRampToValueAtTime(1, now + 0.025);
      fade.gain.setTargetAtTime(0, now + 0.05, (opts.duration ?? 0.9) / 4);
    } else fade.gain.setTargetAtTime(1, now, fadeIn / 3);
    const v = { id: nextId++, star, map, group, osc, filter, env, fade, vol, pan, startedAt: now, schedUntil: now,
      releasing: false, stopAt: null, muted: false, solo: false, lastPhase: phase, lastT: now, lastClockT: clock.fromAudioTime(now), baseLevel: opts.level ?? 1 };
    if (opts.pluck) { v.stopAt = now + (opts.duration ?? 0.9) * 1.6; osc.stop(v.stopAt + 0.05); }
    osc.onended = () => dispose(v);
    voices.set(v.id, v); if (group === 'interactive') byStar.set(star.id, v);
    stats.created++; track(group);
    emit('voices');
    return v;
  }

  // ramp to silence, then stop the oscillator; the registry entry goes when the oscillator has ended
  function release(v, fadeOut = 0.6) {
    if (!v || v.releasing || v.disposed || !ctx) return;
    if (!Number.isFinite(fadeOut) || fadeOut < 0) fadeOut = 0.6;   // never let NaN reach an AudioParam
    const now = ctx.currentTime; v.releasing = true;
    v.fade.gain.cancelScheduledValues(now); v.fade.gain.setValueAtTime(v.fade.gain.value, now);
    v.fade.gain.setTargetAtTime(0, now, Math.max(0.02, fadeOut / 3));
    v.stopAt = now + fadeOut * 1.6 + 0.05;
    try { v.osc.stop(v.stopAt); } catch (e) { /* already stopped */ }
    if (v.group === 'interactive' && byStar.get(v.star.id) === v) byStar.delete(v.star.id);
    emit('voices');
  }
  // immediate, click-free hard stop (≤ 50 ms) — used for over-cap voices and panic
  function hardStop(v, fade = 0.03) {
    if (!v || v.disposed || !ctx) return;
    if (!Number.isFinite(fade) || fade < 0) fade = 0.03;
    const now = ctx.currentTime; v.releasing = true; v.hard = true; stats.hardStopped++;
    v.fade.gain.cancelScheduledValues(now); v.fade.gain.setValueAtTime(v.fade.gain.value, now); v.fade.gain.linearRampToValueAtTime(0, now + fade);
    v.stopAt = now + fade + 0.01;
    try { v.osc.stop(v.stopAt); } catch (e) { /* already stopped */ }
    if (v.group === 'interactive' && byStar.get(v.star.id) === v) byStar.delete(v.star.id);
  }
  function dispose(v) {
    if (v.disposed) return; v.disposed = true; stats.stopped++;
    try { v.osc.onended = null; v.osc.disconnect(); v.filter.disconnect(); v.env.disconnect(); v.fade.disconnect(); v.vol.disconnect(); if (v.pan) v.pan.disconnect(); } catch (e) { /* ignore */ }
    voices.delete(v.id);
    if (analyserVoice === v) analyserVoice = null;
    if (v.group === 'interactive' && byStar.get(v.star.id) === v) byStar.delete(v.star.id);
    emit('voices');
  }
  function releaseGroup(group, fadeOut) { for (const v of Array.from(voices.values())) if (v.group === group) release(v, fadeOut); }
  function releaseStar(starId, fadeOut = 0.6) { const v = byStar.get(starId); if (v) release(v, fadeOut); }
  function hasLiveVoice(starId, group) { for (const v of voices.values()) if (v.star.id === starId && (!group || v.group === group) && !v.releasing && !v.disposed) return true; return false; }

  // Force-stop every registered voice, drain the reverb, reset the master chain.
  function panic(fade = 0.03) {
    if (!ctx) { voices.clear(); byStar.clear(); return; }
    stats.panics++;
    const now = ctx.currentTime;
    for (const v of Array.from(voices.values())) hardStop(v, fade);
    byStar.clear(); analyserVoice = null;
    // drain: cut the comb feedback (delays empty within ~120 ms), then restore
    const sp = SPACES[settings.space] || SPACES.normal;
    for (const cb of g.reverb.combs) { cb.fb.gain.cancelScheduledValues(now); cb.fb.gain.setValueAtTime(0, now + fade); cb.fb.gain.setValueAtTime(sp.fb, now + fade + 0.5); }
    g.send.gain.cancelScheduledValues(now); g.send.gain.setValueAtTime(sp.wet, now);
    g.master.gain.cancelScheduledValues(now); g.master.gain.setValueAtTime(muted ? 0 : settings.master, now);
    g.pauseGain.gain.cancelScheduledValues(now); g.pauseGain.gain.setValueAtTime(paused ? 0 : 1, now);
    emit('voices');
  }

  // ---------- envelope scheduler (shared clock → audio params) + registry watchdog ----------
  function tick() {
    if (!running()) return;
    const now = ctx.currentTime;
    for (const v of Array.from(voices.values())) {
      if (v.disposed) continue;
      if (v.stopAt !== null && now > v.stopAt) { if (now > v.stopAt + 0.25) dispose(v); continue; } // oscillator has stopped: retire even if onended never fired
      let t = v.schedUntil;
      if (t < now - 0.08) { // we stalled (hidden tab): resume smoothly from the current value
        const ge = v.env.gain.value; const fc = v.filter.frequency.value;
        v.env.gain.cancelScheduledValues(now); v.env.gain.setValueAtTime(ge, now);
        v.filter.frequency.cancelScheduledValues(now); v.filter.frequency.setValueAtTime(fc, now);
        t = now;
      }
      const end = now + (!offline && document.hidden ? 1.2 : LOOK); const star = v.star; const map = v.map; // hidden tabs throttle timers to ~1 s
      while (t < end) {
        t += STEP;
        const ph = clock.phase(star, clock.fromAudioTime(t));
        const b = sampleCurve(star.curve, ph);
        const ev = envValue(map, b); const cv = cutoffValue(map, b);
        if (!Number.isFinite(ev) || !Number.isFinite(cv) || !Number.isFinite(t)) { // never let a bad number reach an AudioParam
          stats.nonFinite = (stats.nonFinite || 0) + 1; stats.lastNonFinite = { star: star.id, ph, b, ev, cv, t, now, clockT: clock.fromAudioTime(t), tau: clock.tau(clock.fromAudioTime(t)) };
          hardStop(v, 0.03); break;
        }
        v.env.gain.linearRampToValueAtTime(ev, t);
        v.filter.frequency.linearRampToValueAtTime(cv, t);
        v.lastPhase = ph; v.lastT = t; v.lastClockT = clock.fromAudioTime(t);
      }
      v.schedUntil = t;
    }
  }

  // ---------- mix controls ----------
  function applyMix() {
    if (!ctx) return;
    const now = ctx.currentTime; let anySolo = false;
    for (const v of voices.values()) if (v.group === 'interactive' && v.solo && !v.releasing) anySolo = true;
    for (const v of voices.values()) {
      if (v.group !== 'interactive') continue;
      const on = anySolo ? v.solo : !v.muted;
      v.vol.gain.setTargetAtTime((on ? 1 : 0) * v.baseLevel * GROUP_LEVEL.interactive, now, 0.06);
    }
  }
  function setMute(starId, m) { const v = byStar.get(starId); if (v) { v.muted = m; applyMix(); } }
  function setSolo(starId, s) { const v = byStar.get(starId); if (v) { v.solo = s; applyMix(); } }
  function setVoiceLevel(v, level, tc = 0.4) { if (!v || !ctx) return; v.baseLevel = level; v.vol.gain.setTargetAtTime(level * GROUP_LEVEL[v.group], ctx.currentTime, tc); }
  function setPan(v, p) { if (v && v.pan && ctx) v.pan.pan.setTargetAtTime(p, ctx.currentTime, 0.15); }

  function retune() {
    if (!ctx) return; const now = ctx.currentTime;
    for (const v of voices.values()) { if (v.disposed) continue; v.map = mapping.forStar(v.star); v.osc.frequency.setTargetAtTime(v.map.hz, now, 0.08); v.filter.Q.setTargetAtTime(v.map.q, now, 0.1); }
  }
  function setMaster(val) {
    settings.master = val; if (!ctx) return;
    g.master.gain.setTargetAtTime(muted ? 0 : val, ctx.currentTime, 0.05);
  }
  function setMuted(m) { muted = m; if (ctx) g.master.gain.setTargetAtTime(m ? 0 : settings.master, ctx.currentTime, 0.05); }
  function setPaused(p) { paused = p; if (ctx) g.pauseGain.gain.setTargetAtTime(p ? 0 : 1, ctx.currentTime, 0.12); }
  function setSpace(mode) {
    settings.space = mode; const s = SPACES[mode] || SPACES.normal; if (!ctx) return;
    const now = ctx.currentTime;
    g.send.gain.setTargetAtTime(s.wet, now, 0.4);
    for (const cb of g.reverb.combs) { cb.fb.gain.setTargetAtTime(s.fb, now, 0.4); cb.lp.frequency.setTargetAtTime(s.damp, now, 0.4); }
  }

  // ---------- analyser tap for the focused voice ----------
  function focusVoice(v) {
    if (!ctx || analyserVoice === v) return;
    if (analyserVoice) { try { analyserVoice.fade.disconnect(analyser); } catch (e) { /* ignore */ } }
    analyserVoice = v || null;
    if (v) { try { v.fade.connect(analyser); } catch (e) { analyserVoice = null; } }
  }
  function waveform() { if (!analyser || !analyserVoice || analyserVoice.disposed) return null; analyser.getFloatTimeDomainData(analyserBuf); return analyserBuf; }

  function snapshot() {
    return Array.from(voices.values()).filter((v) => !v.disposed).map((v) => ({
      id: v.id, star: v.star.id, subtype: v.star.subtype, group: v.group, hz: v.map.hz, midi: v.map.midi, note: v.map.note,
      partials: v.map.partials.map((a) => +a.toFixed(3)), partialsRaw: v.map.partialsRaw.map((a) => +a.toFixed(3)),
      level: v.map.level, depth: v.map.depth, releasing: v.releasing, muted: v.muted, solo: v.solo, lastPhase: v.lastPhase, lastT: v.lastT, lastClockT: v.lastClockT,
    }));
  }

  return {
    ensure, resume, play, release, releaseGroup, releaseStar, hardStop, panic, tick, applyMix, setMute, setSolo, setVoiceLevel, setPan, retune,
    setMaster, setMuted, setPaused, setSpace, focusVoice, waveform, snapshot, hasLiveVoice,
    voiceFor: (starId) => byStar.get(starId) || null, countGroup,
    on: (fn) => { listeners.add(fn); return () => listeners.delete(fn); },
    get ctx() { return ctx; }, get graph() { return g; }, get state() { return ctx ? ctx.state : (supported ? 'idle' : 'unsupported'); },
    get supported() { return supported; }, get muted() { return muted; }, get lastError() { return lastError; }, get stats() { return stats; },
    get registrySize() { return voices.size; },
    get voiceCount() { let n = 0; for (const v of voices.values()) if (!v.releasing && !v.disposed) n++; return n; },
  };
}
