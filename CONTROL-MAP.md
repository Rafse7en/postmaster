# Postmaster MK-X "REPAINT" — Control Map

STATUS 2026-11-25: BUILT AND VERIFIED END TO END. The front-end (index.html,
app.js, style.css) implements this map. Verified live on the VM: engine tests
7/7; API ingest and render measured on target (-14.0 LUFS, TP -3.18); a full
in-page run (upload through the page, browser analysis, render from the RENDER
button) produced the master at -14.0 LUFS / -3.2 dBTP with MP3, M4A and FLAC
exports measured and downloadable. Every FLAG row below is implemented as a
data-gap control that explains itself in the delivery status line and never
fabricates a result. The click readout uses an isolated-impulse detector
(out-and-back within one sample), not a raw delta counter.

ADDENDUM 2026-11-25 (ACE-Step repaint): the spectral repaint rows are now
WIRED. The heat map brush selects a real time region (drag, with overlay and
readout), an optional prompt field and REPAINT REGION button were added under
the heat map (the one deliberate UI addition), and the engine gained a
/api/repaint route that sends the region to a locally running ACE-Step v1.5
Turbo API service (ace_client.py, stdlib only) and ingests the result as a
new take. CLICK TO REPAINT remains the engine de-click pass. Verified against
a test double of the documented ACE-Step API (fake_ace_server.py): exact
region transmission (62.040s to 93.060s for a 30% to 45% drag), new-take
ingest and measurement, offline reporting. Model inference itself requires
the GPU machine; see ACE-STEP-SETUP.md. ACE-Step code is Apache-2.0 and the
v1.5 weights are MIT, both confirmed from the project's own repo and model
card on 2026-11-25.

Purpose: make the MK-X prototype UI (single compiled HTML, byte-identical to the
published package's Original-UI.html) genuinely functional, UI unchanged, powered
by the posted Local Edition engine (`server.py`, copied here unchanged).

Engine facts (from server.py): API = GET /api/session, POST /api/upload
(X-Filename, optional X-Audio-Role: reference), POST /api/render {id, settings},
GET /api/jobs/<id>. Ingest measures the file (LUFS-I, true peak, LRA via loudnorm).
Render settings: gain, highpass, width, compressor (threshold/ratio/attack/
release, on/off), target LUFS, ceiling, lra, fadeIn, fadeOut, denoise, declick,
dither (TPDF), sampleRate (44100/48000/88200/96000), bitDepth (16/24/32),
eq = 10 gains at 30/60/150/350/800/1800/3500/6000/10000/16000 Hz,
formats subset of wav/flac/mp3/m4a/opus. Render measures every export and
returns a delivery ZIP.

## Wires cleanly (UI control -> real engine behavior)

- Drop zone / file card: real upload; card shows ffprobe facts (name, rate,
  depth, channels, duration).
- Loudness presets (Spotify -14, Apple -16, YouTube -14, TIDAL -14, Club):
  set `target`. LUFS INT / SHORT / MOM / LRA readouts: real ingest + render
  measurements (SHORT/MOM from loudnorm/astats windows).
- Gain knob + "delta to target": `gain`; delta = target - measured LUFS (real).
- Ceiling slider: `ceiling`. TRUE PEAK readout + CLIP warning: measured TP.
- EQ graph + 10 band sliders + ON toggles: `eq` gains (0 dB = off). UI band
  freqs (20/60/150/350/800/1.8k/3.5k/6k/10k/16k) vs engine freqs (30/...):
  engine extension to per-band equalizer filters using the UI freqs and Q.
- Dithering matrix: TPDF -> `dither` on (engine default). 16-bit / 24-bit
  toggle -> `bitDepth`.
- Sample-rate buttons 44.1 / 48 / 88.2 / 96: `sampleRate`.
- Bit-depth 16 / 24 / 32F: `bitDepth` 16/24/32.
- Export matrix: Streaming MP3 -> mp3; Streaming AAC -> m4a; High-Res FLAC ->
  flac; CD WAV -> wav; Mobile Opus -> opus. RENDER ALL -> /api/render, job
  polling, per-format measured LUFS/TP, delivery ZIP download.
- Transport play + clock: real playback of the uploaded source in the browser;
  DRY/PROC toggle A/Bs source vs the latest rendered master.
- Error detection panel: DC offset and click readouts from real analysis
  (astats / adeclick detection); CLICK TO REPAINT triggers a declick render.
- Cloud Process panel: describes this app's own local flow (upload, process,
  download ZIP); wired to the same render job.
- AI Consistency / reference drop: engine ingest already accepts a
  `reference` role; MATCH ANALYSIS compares real measurements of both files.

## Needs a small engine extension (honest ffmpeg work, flagged in code)

- Per-format sample rate / bit depth in one matrix render (CD WAV 16/44.1
  alongside High-Res FLAC 24/96): render currently takes one rate/depth.
- 192 kHz sample-rate button: settings currently reject 192000.
- Phase correlation meter, spectral balance bars, dynamic-range history:
  real data, needs an /api/analyze pass (astats correlation, FFT bands,
  windowed loudness). Data real; the 3D polar drawing stays a drawing of it.
- High-Pass TPDF / Noise Shaped dither options: swresample dither types
  (triangular_hp, shibata family) — real alternatives, not new inventions.
- Vinyl Premaster (24/96 with 16 kHz cap): lowpass in the chain.
- Metadata injector (title/artist/ISRC): ffmpeg metadata on export.

## Cannot be honestly backed by this engine (flagged to Rafael, never faked)

- DSD64 (export matrix + bit-depth): no DSD encode path in this engine.
- POW-R 1 / 2 / 3 dither: proprietary algorithm; cannot be reproduced.
  Closest honest options are the swresample shaped dithers above.
- Dolby Atmos ADM BWF export: outside the engine entirely.
- Linear Phase EQ label: engine EQ is IIR peaking (minimum phase). True
  linear-phase needs an FIR redesign; label stays as Rafael's UI text, the
  behavior note goes in the delivery report, not hidden.
- Oversampling selector (4x / 8x / 16x) for true-peak: loudnorm does its own
  oversampled detection; the selector has no engine parameter behind it.
- Limiter GR meter: engine dynamics is a compressor, not a brickwall
  limiter; no honest GR signal without adding a limiter stage.
- Stem Alignment / Sync-Lock: engine ingests one source (+ optional
  reference); no stem set handling.
- Virtual Room Reference / Audition Room IR: no convolution audition path.
- Harmonic Distortion Heat Map: no THD analysis in the engine.
- BPM & Key detection: no detector in a stdlib+ffmpeg engine.
- Spectral REPAINT (inpainting): declick/denoise cover the honest subset;
  true spectral inpainting is not in the posted modules.

Rule for the build: every control either does the real thing above, or is
listed here. Nothing renders fake motion or fake numbers.
