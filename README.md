# Sonified Stars

*Every star has a rhythm.* An interactive sonification of 1,200 real RR Lyrae stars
(Gaia DR3 light-curve parameters, [Fe/H] predicted from the light curves). Each star
becomes a voice: its period sets the pitch, its amplitude the intensity, the shape of
its changing light the timbre, and its folded light curve the way the sound evolves
through every cycle. Click a star to hear it, layer up to eight, sweep the whole
population, or let the cluster play itself as a slowly evolving drone.

Pure front end: `index.html`, `styles.css` and ES modules in `js/`. No build step,
no framework, no dependencies (Google Fonts are optional and degrade gracefully).

## Run

```
cd sonified-stars
python -m http.server 8050
```

Open <http://localhost:8050/>. Audio starts only after you press **Enter** (browser
autoplay policy). Sound on recommended; master volume defaults to 35 %.

Self-test mode: <http://localhost:8050/?test=1> auto-enters with the master gain at 0,
selects three stars (an RRab, an RRc and the most metal-poor star) and after 2 s writes
a summary into `<pre id="selftest">` and the console: stars loaded, active voices,
pitch in Hz and partial amplitudes for each selected star, and the phase drift between
the visual and audio clocks (0 by construction). `window.__sonified` exposes
`starsLoaded`, `voices()`, `clock()`, `mapping(star)`, `describe(star)`, `state`,
`actions` and `step(dt)` (drive one frame manually, useful when the tab is hidden).

## What maps to what

| Stellar property | Sound | How | Why |
| --- | --- | --- | --- |
| **Period** | **Pitch** | log(period) mapped linearly onto MIDI 72 → 36 (C5 → C2), using the 1st–99th percentile of the dataset; **Quantized** (default) snaps to C minor pentatonic (C E♭ F G B♭), **Scientific** keeps the continuous log-frequency value. | Shorter period → higher note, ordering preserved; log mapping mirrors how we hear pitch. Pentatonic keeps any combination of stars consonant; Scientific preserves true relative frequency ratios. |
| **Amplitude** | **Intensity** | `ampNorm` from the 5th–95th percentile; level = 0.32 + 0.68·ampNorm^0.7; modulation depth = 0.35 + 0.55·ampNorm. Never raw gain. | Larger brightness changes produce stronger sonic motion (a deeper swell of loudness and filter per cycle), with a floor so faint stars stay audible and a compressor/limiter so nothing is loud. |
| **Light-curve shape** | **Timbre** | Additive synthesis: a `PeriodicWave` whose partials are the star's own Fourier amplitudes (1, R21, R31) with the measured phase lags (φ21, φ31); partials 4–8 are extrapolated with the star's own harmonic decay ratio R31/R21. RMS-normalised. | Asymmetric RRab pulses (large R21, R31) come out bright and buzzy; near-sinusoidal RRc (small ratios) come out round and soft. The audio waveform literally *is* the star's light-curve shape at audio rate. |
| **Phase / light curve** | **Rhythm / evolution** | The reconstructed folded curve (brightness 0..1) drives the voice's envelope gain and low-pass cutoff: brighter → louder and more open, fainter → relaxed. Phase comes from the shared clock. | Brightening opens the tone, dimming relaxes it, following the real normalised light curve, accelerated so whole cycles are audible. |
| **Screen x** | **Stereo pan** | ±0.6 from horizontal screen position (updates as the camera moves). | Restrained stereo field; stars left of centre lean left. |
| **[Fe/H]** (optional) | **Filter brightness** | Settings → *Metallicity harmonics*: ±0.6 octave of filter cutoff and a little resonance, metal-rich = brighter. Off by default and labelled artistic. | Metallicity has no sound; this is an explicit artistic mapping. [Fe/H] always colours the stars (pale blue = metal-poor, pale gold = metal-rich). |
| **Time scale** | 1×, 4×, 16×, 64× | cycles per second = timeScale × 0.0625 / P(days). At 4× a 0.5-day star completes a cycle every 2 s. | Accelerated phase playback, not literal days. |

## Fourier → light curve

Gaia DR3 publishes each star's G light curve as a truncated Fourier series in the
cosine convention, `m(φ) = A0 + Σ A_k cos(2πkφ + φ_k)` with `R21 = A2/A1`,
`R31 = A3/A1`, `φ21 = φ2 − 2φ1`, `φ31 = φ3 − 3φ1`. Up to an overall phase shift this
is the sine form `m(φ) = A1[sin 2πφ + R21 sin(4πφ + ψ21) + R31 sin(6πφ + ψ31)]` with
`ψ21 = φ21 − π/2`, `ψ31 = φ31 − π`. `lightcurve.js` evaluates the series in the
catalogue's own convention (so the reconstructed shapes are faithful — RRab get their
fast rise and shoulder, RRc are sinusoidal), converts magnitude to brightness (up =
brighter), scales to peak-to-peak = 1 (the panel labels the span with the star's
amplitude in mag), and rolls the curve so maximum light sits at phase 0. The same
256-sample curve is used for the canvas pulse, the audio envelope/filter modulation
and the mini/detail plots with the synchronised phase marker. A star that ships an
observed sampled light curve (`phase`/`mag` arrays) uses that instead; a star with
no shape information at all falls back to a subtype template and is tagged
`curveSource: "template"` (the bundled set is 100 % `"fourier"`).

## Shared clock

`clock.js` keeps one timebase: `AudioContext.currentTime` once the context runs,
`performance.now()` before that, rebased on every switch so time never jumps.
Compressed time τ advances at the time-scale rate (0 while paused) and a star's phase
is `frac(τ·0.0625/P + phase0)`. The renderer evaluates this function each frame; the
audio scheduler evaluates the *same* function at future audio times and writes ~250 ms
of `linearRampToValueAtTime` points (80 Hz) for gain and cutoff. Both read one
function of one clock, so they cannot drift; the self-test reports the difference
(0.00e+0). `phase0` is a deterministic hash of the star id (the catalogue has no epoch
of maximum).

## Voice registry, Stop/Clear/Pause and the cluster self-test

`audio.js` keeps one registry (`voices`). A voice enters it in `play()` and leaves it
only after its oscillator has stopped (`onended`, or the `tick()` watchdog once its
`stopAt` has passed). Per group there is a hard cap on sounding voices (8 interactive /
16 cluster / 12 sweep) and an equal allowance for fading voices; anything beyond is
hard-stopped (≤ 50 ms ramp). Cluster crossfades release over 1.8 s (oscillator
stopped at 2.9 s), shorter than the shortest hold (3.4 s), so a slot never owns more
than one fading voice. `engine.panic()` force-stops every registered voice, drains the
reverb combs and resets master/pause gains; it is called by **Clear**, **Space**
(pause also leaves cluster/sweep; play re-creates the constellation) and on dataset
swap; **Stop** in cluster mode releases the slots *and* `releaseGroup('cluster')`.
A star only glows in cluster mode while its voice is really live in the registry.

`?test=cluster` renders an isolated engine on an `OfflineAudioContext` (8 kHz):
Play the Cluster dense/fast/deep at 64× for 180 s of simulated time, stepped
deterministically with `suspend()/resume()` (no wall-clock waiting), then `stop()` and
8 s of tail. It asserts: sounding voices ≤ 16, sounding+fading ≤ 32, created − stopped
= registry (no leak), no upward median-pitch trend (first vs last third, ±3
semitones), registry empty after stop, rendered master output silent (< −80 dBFS),
level stable through the run, finite reverb impulse response, and highlight/registry
agreement. Results go to `<pre id="selftest">` and the console.

## Audio safety

Master gain 0.35 default → `DynamicsCompressor` (threshold −16 dB, ratio 8) as
limiter. Every parameter change uses `setTargetAtTime`/`linearRampToValueAtTime`;
voices enter and leave through a dedicated fade gain (no oscillator ever starts or
stops audibly). Interactive voices are capped at 8, cluster at 16, sweep plucks at 12
(oldest stolen with a short fade). A Schroeder-style reverb (4 damped feedback combs +
2 allpasses, no convolution) gives the shared space: Dry / Normal / Deep. Audio begins
only after a user gesture; if the context is suspended or Web Audio is unavailable
the field still works visually and the panel says so.

## Play the Cluster — voice management

The population is split into 16 log-period bins. Each active *slot* owns one bin and
walks through it deterministically (bin sorted by amplitude, stepped with a fixed odd
stride from a hashed start index), crossfading one voice into the next every
**Time** interval (Slow 14 s / Normal 8 s / Fast 4 s, ±15 % per star). **Density**
chooses how many bins are live (Sparse 6, Balanced 10, Dense 16 = max 16 voices),
spread evenly across the period range. Denser bins play a little louder, so
populated regions sound more populated; the total level is scaled by 1/√(slots/6).
Slot starts are staggered so crossfades never align. **Space** switches the reverb
(Dry/Deep). Stars currently sounding glow gold and fade with their voices. The camera
expands the field slightly and breathes.

**Sweep** moves a scanner from short to long periods over 45 s; each star it passes
gets a short plucked voice (level lowered in dense regions, duration longer for longer
periods) and a flash, producing a passage dictated by the period distribution.

## Honest statement

**The stars do not literally produce these audible sounds. This is a sonification:
astronomical measurements translated into musical parameters.** Light curves are
reconstructed from each star's published Fourier parameters (not sampled photometry),
[Fe/H] values are model predictions, the metallicity-harmonics option is an artistic
mapping, and "time scale" accelerates phase playback rather than representing days.

## Keyboard

| Key | Action |
| --- | --- |
| `Space` | pause: clock freezes, cluster/sweep end, every voice is force-stopped; play resumes the constellation |
| `C` | Play the cluster on/off |
| `S` | Show science on/off |
| `R` | Random constellation |
| `W` | Sweep on/off |
| `/` | Search (star id, Gaia source id, subtype) |
| `?` | How it works |
| `M` | Mute sound |
| `Esc` | close panels → close detail → reset zoom |
| `←↑→↓` | move focus to the nearest star in that direction; `Enter` adds it, `Delete` removes it |

Pointer: click a star = add voice + open detail (up to 8); Ctrl/⌘/Alt-click = toggle;
click empty space = close detail (voices keep playing); drag = pan; wheel / pinch =
zoom; double-click empty space = reset camera. On phones the detail panel is a bottom
sheet and the tray stays reachable.

## Data adapter

`data.js` reads `data/stars.json` (`{stars:[{id, gaia, subtype, period, amplitude,
feh, r21, r31, phi21, phi31}]}`) and also accepts any JSON array / `{stars|data|rows}`
or CSV with columns such as `period|P`, `amplitude|amp|peak_to_peak_g`,
`feh|metallicity`, `subtype|type`, optional `r21 r31 phi21 phi31`, optional
`phase`/`mag` arrays or `lc: [[phase, mag], …]`. Drop a `.json` or `.csv` onto the
page to replace the dataset live. 19-digit Gaia ids are preserved as strings.

## Demo sequence (condensed)

1. Enter. 2. Hundreds of stars pulse with their own light curves. 3. Hover one: mini
folded curve animates through phase. 4. Click it. 5. Its period is a pitch.
6. The marker in the detail panel moves with the sound. 7. Click a second star of
different period. 8. Hear the interval. 9. Compare an RRab (buzzy, asymmetric) with an
RRc (soft, sinusoidal). 10. Build a 4-star constellation (lines join them). 11. Press
S. 12. The field is period vs amplitude. 13. Open "How it works". 14. Sweep.
15. The population scanned short → long period. 16. Play the cluster. 17. Let the
drone evolve.

## Files

- `index.html`, `styles.css`
- `js/main.js` bootstrap, state, actions, frame loop, self-test
- `js/data.js` adapter (JSON/CSV, validation, stats, real vs synthesised flags)
- `js/lightcurve.js` Fourier → curve synthesis, sampling, partials
- `js/mapping.js` mapping engine (pitch, intensity, timbre, phase rate, pan)
- `js/clock.js` shared playback clock
- `js/audio.js` Web Audio engine (voices, scheduler, reverb, limiter)
- `js/render.js` Canvas 2D star field, science overlay, camera, export
- `js/modes.js` cluster, sweep, presets, random constellation
- `js/ui.js` DOM wiring
- `data/stars.json` 1,200 real stars

## Known limitations

- Light curves are Fourier reconstructions (3 measured harmonics); fine structure such
  as bumps beyond the third harmonic is not represented.
- The browser tab must be visible for smooth visuals; audio keeps running in
  background tabs with a longer scheduling lookahead.
- Screenshot export uses `<a download>`; some embedded browsers block downloads.
- Pinch zoom is basic; there is no inertia.
