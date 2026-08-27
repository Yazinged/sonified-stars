// lightcurve.js — light-curve synthesis from Fourier parameters
//
// Gaia DR3 publishes each RR Lyrae's G-band light curve as a truncated Fourier
// series in the cosine convention:
//     m(φ) = A0 + Σ_k A_k cos(2π k φ + φ_k),   R21 = A2/A1, R31 = A3/A1,
//     φ21 = φ2 − 2φ1, φ31 = φ3 − 3φ1.
// Up to an overall phase shift this is identical to the sine-series form
//     m(φ) = A1 [ sin(2πφ) + R21 sin(4πφ + ψ21) + R31 sin(6πφ + ψ31) ]
// with ψ21 = φ21 − π/2 and ψ31 = φ31 − π. We evaluate the series with the
// catalogue's own convention so the reconstructed shape is faithful (RRab come
// out as a fast rise + slow decline with the characteristic shoulder; RRc are
// nearly sinusoidal), convert magnitude to brightness (up = brighter), scale to
// peak-to-peak = 1 and roll the curve so maximum light sits at phase 0.

export const N = 256;           // samples per cycle (power of two → cheap wrap)
const MASK = N - 1;

export function buildCurve(r21, r31, phi21, phi31) {
  const m = new Float32Array(N);
  let mMin = Infinity; let mMax = -Infinity;
  for (let i = 0; i < N; i++) {
    const φ = (i / N) * 2 * Math.PI;
    const v = Math.cos(φ) + r21 * Math.cos(2 * φ + phi21) + r31 * Math.cos(3 * φ + phi31);
    m[i] = v; if (v < mMin) mMin = v; if (v > mMax) mMax = v;
  }
  const span = (mMax - mMin) || 1;
  // brightness: 1 at minimum magnitude (brightest), 0 at faintest
  const b = new Float32Array(N);
  let iMax = 0;
  for (let i = 0; i < N; i++) { b[i] = (mMax - m[i]) / span; if (b[i] > b[iMax]) iMax = i; }
  const out = new Float32Array(N);
  for (let i = 0; i < N; i++) out[i] = b[(i + iMax) & MASK];
  return out;
}

// Observed samples → binned, lightly smoothed, normalised curve (same conventions).
export function curveFromSamples(phase, mag) {
  const bins = 64; const sum = new Float64Array(bins); const cnt = new Float64Array(bins);
  for (let i = 0; i < phase.length; i++) {
    const p = phase[i] - Math.floor(phase[i]);
    const k = Math.min(bins - 1, Math.floor(p * bins));
    sum[k] += mag[i]; cnt[k] += 1;
  }
  const binned = new Float64Array(bins);
  for (let k = 0; k < bins; k++) {
    if (cnt[k]) { binned[k] = sum[k] / cnt[k]; continue; }
    // fill empty bins from the nearest populated neighbours
    let l = k; let r = k; while (!cnt[(l + bins) % bins] && l > k - bins) l--; while (!cnt[r % bins] && r < k + bins) r++;
    const lv = sum[(l + bins) % bins] / (cnt[(l + bins) % bins] || 1); const rv = sum[r % bins] / (cnt[r % bins] || 1);
    binned[k] = (lv + rv) / 2;
  }
  // light [0.25, 0.5, 0.25] smoothing, then linear interpolation to N samples
  const sm = new Float64Array(bins);
  for (let k = 0; k < bins; k++) sm[k] = 0.25 * binned[(k - 1 + bins) % bins] + 0.5 * binned[k] + 0.25 * binned[(k + 1) % bins];
  const m = new Float32Array(N);
  let mMin = Infinity; let mMax = -Infinity;
  for (let i = 0; i < N; i++) {
    const x = (i / N) * bins; const a = Math.floor(x); const f = x - a;
    const v = sm[a % bins] * (1 - f) + sm[(a + 1) % bins] * f;
    m[i] = v; if (v < mMin) mMin = v; if (v > mMax) mMax = v;
  }
  const span = (mMax - mMin) || 1; const b = new Float32Array(N); let iMax = 0;
  for (let i = 0; i < N; i++) { b[i] = (mMax - m[i]) / span; if (b[i] > b[iMax]) iMax = i; }
  const out = new Float32Array(N);
  for (let i = 0; i < N; i++) out[i] = b[(i + iMax) & MASK];
  return out;
}

// Brightness (0..1) at an arbitrary phase, linear interpolation.
export function sampleCurve(curve, phase) {
  const x = (phase - Math.floor(phase)) * N;
  const i = x | 0; const f = x - i;
  const a = curve[i & MASK]; const b = curve[(i + 1) & MASK];
  return a + (b - a) * f;
}

// Descriptive shape statistics (used in the UI and README: rise time etc.).
export function curveStats(curve) {
  let iMin = 0; let mean = 0;
  for (let i = 0; i < N; i++) { if (curve[i] < curve[iMin]) iMin = i; mean += curve[i]; }
  mean /= N;
  const rise = ((N - iMin) % N) / N;          // phase from minimum light to maximum (at 0)
  let sk = 0; let v = 0;
  for (let i = 0; i < N; i++) { const d = curve[i] - mean; v += d * d; sk += d * d * d; }
  v /= N; sk = v > 0 ? (sk / N) / Math.pow(v, 1.5) : 0;
  return { rise, skew: sk, mean };
}

// Additive-synthesis partials derived from the star's Fourier ratios.
// Partials 1–3 are the measured (1, R21, R31) with the measured phase lags; higher
// partials are extrapolated with the star's own harmonic decay ratio so the
// spectrum keeps falling the way its light curve does. Amplitudes are
// RMS-normalised so voices of different brightness share a comparable level.
export function partialsFor(star, count = 8) {
  const r21 = Math.max(0, star.r21 ?? 0.3); const r31 = Math.max(0, star.r31 ?? 0.15);
  const decay = Math.min(0.85, Math.max(0.15, r31 / Math.max(r21, 0.02)));
  const amps = [1, r21, r31]; const phases = [0, star.phi21 ?? 0, star.phi31 ?? 0];
  const dPhi = (star.phi31 ?? 0) - (star.phi21 ?? 0);
  for (let k = 4; k <= count; k++) {
    const a = amps[amps.length - 1] * decay; if (a < 0.004) break;
    amps.push(a); phases.push(phases[phases.length - 1] + dPhi);
  }
  const rms = Math.sqrt(amps.reduce((s, a) => s + a * a, 0) / 2) || 1;
  return { amps: amps.map((a) => a / rms), raw: amps.slice(), phases };
}
