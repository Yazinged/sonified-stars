// mapping.js — the mapping engine: stellar properties → musical parameters
//
//   period      → pitch        log(period) placed between C5 (short) and C2 (long);
//                              Quantized snaps to C minor pentatonic, Scientific is continuous
//   amplitude   → intensity    perceptual level + modulation depth (never raw gain)
//   shape       → timbre       partial amplitudes from the star's own (1, R21, R31, …)
//   phase       → rhythm       light-curve brightness drives the envelope and filter
//   metallicity → (optional)   subtle filter brightness, labelled as an artistic mapping

import { partialsFor } from './lightcurve.js';

export const BASE_RATE = 0.0625;      // cycles per real second per (1/day) at time scale 1×
export const SCALE = [0, 3, 5, 7, 10]; // C minor pentatonic (semitone offsets from C)
const NOTE_NAMES = ['C', 'C♯', 'D', 'E♭', 'E', 'F', 'F♯', 'G', 'A♭', 'A', 'B♭', 'B'];
const MIDI_HI = 72; // C5 (523 Hz) — shortest period
const MIDI_LO = 36; // C2 (65 Hz) — longest period

export const DEFAULT_SETTINGS = {
  quantize: true,
  timeScale: 4,
  metalHarmonics: false,
  master: 0.35,
  space: 'normal',
};

const clamp01 = (v) => (v < 0 ? 0 : v > 1 ? 1 : v);
export const midiToHz = (m) => 440 * Math.pow(2, (m - 69) / 12);
export const hzToMidi = (f) => 69 + 12 * Math.log2(f / 440);
export function noteName(midi) {
  const r = Math.round(midi); const oct = Math.floor(r / 12) - 1;
  const cents = Math.round((midi - r) * 100);
  return `${NOTE_NAMES[((r % 12) + 12) % 12]}${oct}${cents && Math.abs(cents) >= 5 ? (cents > 0 ? `+${cents}¢` : `${cents}¢`) : ''}`;
}

function quantize(midi) {
  const oct = Math.floor(midi / 12) * 12; const off = midi - oct;
  let best = SCALE[0]; let bestD = Infinity;
  for (const s of SCALE.concat([12])) { const d = Math.abs(s - off); if (d < bestD) { bestD = d; best = s; } }
  return oct + best;
}

export function createMapping(stats, settings = DEFAULT_SETTINGS) {
  const lpLo = stats.logP.p01; const lpHi = stats.logP.p99;
  const aLo = stats.amp.p05; const aHi = stats.amp.p95;
  const fLo = stats.feh ? stats.feh.p05 : -2.5; const fHi = stats.feh ? stats.feh.p95 : -1.0;

  // normalised coordinates shared with the renderer (0 = short period / low amplitude)
  const periodNorm = (s) => clamp01((Math.log(s.period) - lpLo) / (lpHi - lpLo || 1));
  const ampNorm = (s) => clamp01((s.amplitude - aLo) / (aHi - aLo || 1));
  const fehNorm = (s) => (s.feh === null || s.feh === undefined ? 0.5 : clamp01((s.feh - fLo) / (fHi - fLo || 1)));

  function pitch(star) {
    const raw = MIDI_HI - (MIDI_HI - MIDI_LO) * periodNorm(star);
    const midi = settings.quantize ? quantize(raw) : raw;
    return { midi, midiRaw: raw, hz: midiToHz(midi), note: noteName(midi), quantized: !!settings.quantize };
  }

  function intensity(star) {
    const a = ampNorm(star);
    // perceived level: gentle power law, floor so faint stars remain audible
    const level = 0.32 + 0.68 * Math.pow(a, 0.7);
    // how deeply the light curve swells the sound through each cycle
    const depth = 0.35 + 0.55 * a;
    return { level, depth, ampNorm: a };
  }

  function timbre(star) {
    const p = partialsFor(star);
    const f = fehNorm(star);
    // filter: base cutoff in harmonics-of-fundamental; metallicity (optional, artistic)
    // nudges it by at most ±0.6 octave, metal-rich = slightly brighter
    const metalMul = settings.metalHarmonics ? Math.pow(2, (f - 0.5) * 1.2) : 1;
    return {
      partials: p.amps, partialsRaw: p.raw, phases: p.phases,
      harmonicity: Math.min(1, ((star.r21 ?? 0.3) + (star.r31 ?? 0.1)) / 1.0),
      cutoffFloor: 2.2 * metalMul,  // × fundamental at minimum light
      cutoffCeil: 9.5 * metalMul,   // × fundamental at maximum light (scaled by depth)
      q: 0.8 + (settings.metalHarmonics ? (f - 0.5) * 0.5 : 0),
    };
  }

  const cyclesPerSecond = (star) => (settings.timeScale * BASE_RATE) / star.period;
  const pan = (xScreenNorm) => Math.max(-0.6, Math.min(0.6, (xScreenNorm - 0.5) * 1.3));

  function forStar(star) {
    const p = pitch(star); const i = intensity(star); const t = timbre(star);
    return { hz: p.hz, midi: p.midi, note: p.note, level: i.level, depth: i.depth, ampNorm: i.ampNorm,
      partials: t.partials, partialsRaw: t.partialsRaw, phases: t.phases, cutoffFloor: t.cutoffFloor, cutoffCeil: t.cutoffCeil, q: t.q,
      cps: cyclesPerSecond(star), secondsPerCycle: 1 / cyclesPerSecond(star), fehNorm: fehNorm(star), periodNorm: periodNorm(star) };
  }

  // plain-language equivalent of the mapping (accessibility + detail panel)
  function describe(star) {
    const m = forStar(star);
    const raw = m.partialsRaw.slice(0, 3).map((v, k) => (k === 0 ? '1' : v.toFixed(2))).join(' : ');
    return {
      pitch: `${m.note} · ${m.hz.toFixed(1)} Hz`,
      intensity: `${Math.round(m.level * 100)} % · swell ${Math.round(m.depth * 100)} %`,
      timbre: `${raw}`,
      cycle: `${m.secondsPerCycle.toFixed(2)} s at ${settings.timeScale}×`,
      sentence: `${star.id}, ${star.subtype}: period ${star.period.toFixed(3)} days maps to ${m.note} (${m.hz.toFixed(0)} hertz); amplitude ${star.amplitude.toFixed(2)} magnitudes gives ${Math.round(m.level * 100)} percent intensity; harmonic ratios ${raw} shape the timbre; one pulsation cycle every ${m.secondsPerCycle.toFixed(1)} seconds.`,
    };
  }

  return { settings, pitch, intensity, timbre, forStar, describe, pan, cyclesPerSecond, periodNorm, ampNorm, fehNorm, stats };
}
