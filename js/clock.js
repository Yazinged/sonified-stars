// clock.js — the single shared playback clock
//
// Everything that needs a phase (the canvas pulse, the light-curve marker, the
// audio envelopes) asks this clock. Its master timebase is AudioContext.currentTime
// as soon as an audio context is running; before that (or while suspended) it falls
// back to performance.now(), and it rebases on every switch so time never jumps.
//
// τ ("compressed time") advances at `rate` seconds per real second (rate = time
// scale, or 0 while paused). A star's phase is
//     φ(t) = frac( τ(t) · BASE_RATE / period + phase0 )
// so changing the time scale or pausing bends τ continuously — phase never skips.

import { BASE_RATE } from './mapping.js';

export function createClock() {
  let ctx = null;
  let usingAudio = false;
  let audioOffset = 0;   // clock time = ctx.currentTime + audioOffset
  let perfOffset = 0;    // clock time = performance.now()/1000 + perfOffset
  let rate = 4;
  let tau0 = 0; let t0 = 0; // τ(t) = tau0 + rate·(t − t0)
  let paused = false;
  let pendingRate = rate;
  let forced = false;   // tests: always trust ctx.currentTime (OfflineAudioContext reports 'suspended' between render steps)

  const perfNow = () => performance.now() / 1000 + perfOffset;

  function now() {
    if (ctx) {
      const running = forced || ctx.state === 'running';
      if (running && !usingAudio) {            // switch wall → audio, keep continuity
        audioOffset = perfNow() - ctx.currentTime; usingAudio = true;
      } else if (!running && usingAudio) {     // audio stalled/suspended → wall
        perfOffset = ctx.currentTime + audioOffset - performance.now() / 1000; usingAudio = false;
      }
      if (usingAudio) return ctx.currentTime + audioOffset;
    }
    return perfNow();
  }

  function tau(t = now()) { return tau0 + rate * (t - t0); }
  function setRate(r) { const t = now(); tau0 = tau(t); t0 = t; rate = r; }
  function setTimeScale(ts) { if (!paused) setRate(ts); else pendingRate = ts; }
  function pause() { if (paused) return; pendingRate = rate; setRate(0); paused = true; }
  function resume() { if (!paused) return; paused = false; setRate(pendingRate); }

  const phaseAtTau = (star, τ) => { const p = τ * BASE_RATE / star.period + star.phase0; return p - Math.floor(p); };
  const phase = (star, t = now()) => phaseAtTau(star, tau(t));

  // audio-time helpers: schedule at ctx time tc → clock time
  const fromAudioTime = (tc) => (usingAudio ? tc + audioOffset : now() + (tc - (ctx ? ctx.currentTime : 0)));
  const toAudioTime = (t) => (usingAudio ? t - audioOffset : (ctx ? ctx.currentTime : 0) + (t - now()));

  function attachAudio(audioCtx, { force = false } = {}) { ctx = audioCtx; forced = force; now(); }

  return {
    now, tau, phase, phaseAtTau, setTimeScale, pause, resume, attachAudio, fromAudioTime, toAudioTime,
    get rate() { return rate; }, get paused() { return paused; }, get source() { return usingAudio ? 'audio' : 'wall'; },
    get timeScale() { return paused ? pendingRate : rate; },
  };
}
