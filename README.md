# Postmaster MK-X "REPAINT" — the prototype UI, made functional

The MK-X screen (PM POSTMASTER // MK-X • v2 REPAINT) recreated control for
control in clean code and wired to the real Postmaster engine. The visuals
are the prototype's; the numbers are measured, not simulated.

## Run it

- Windows: double-click `Launch Postmaster.cmd`
- Anywhere: `python3 server.py` (opens http://127.0.0.1:8776)

The server is the posted Postmaster Local Edition 1.0 engine, unchanged:
dependency-free Python stdlib, bound to 127.0.0.1, per-launch write token,
FFmpeg pipeline underneath (loudnorm two-pass EBU R128, 10-band EQ, de-click,
FFT denoise, high-pass, mid-side width, compressor, TPDF dither, WAV / FLAC /
MP3 / M4A / Opus exports, per-export measured LUFS and true peak, report.json
and a delivery ZIP). `tests.py` is the engine's own suite: 7 of 7 pass.

## What is wired and real

- Drop or pick a master: the engine ingests it and measures LUFS, true peak
  and LRA. Those numbers drive the loudness module, the delta-to-target chip
  and the safety LED (red VIOLATION when the measured peak exceeds the
  ceiling you set).
- Browser-side analysis from the decoded audio: momentary and short-term
  K-weighted loudness, phase correlation with a live polar plot, side/mid
  energy, a 48-band spectrum, a dynamic-range history curve, DC offset, an
  isolated-impulse click scan, and a spectrogram in the heat-map panel.
- The 10-band EQ (drag the nodes or the sliders), gain knob, platform
  presets, ceiling, sample rate, bit depth and the export matrix all feed
  the render. RENDER runs the engine and reports the measured master; every
  download chip carries its own measured LUFS. PROC auditions the rendered
  preview, DRY the untouched original.
- Reference track: drop one and MATCH ANALYSIS prints the real measurement
  differences. CLICK TO REPAINT runs the engine de-click pass and re-renders.
- Spectral repaint, for real: drag across the heat map to select a region,
  optionally type a prompt, and REPAINT REGION sends that span to a locally
  running ACE-Step v1.5 Turbo service (see ACE-STEP-SETUP.md). ACE-Step
  regenerates the region in the style of the track and the result returns
  as a new take, measured like any other master. The original take is never
  modified. The heat map panel shows whether the ACE-Step service is online
  before you try, and says so plainly when it is not.

## What is not wired, on purpose

The prototype advertises a few things this engine does not do, and the UI
says so instead of faking them (clicking one explains itself in the status
line): DSD64, the POW-R dither family (the POW-R 2 button runs the engine's
TPDF dither), Dolby Atmos ADM, 192 kHz conversion, SRC phase modes, stem
sync-lock, virtual-room IR audition, and BPM and key detection. The EQ is
the engine's minimum-phase IIR under the prototype's "Linear Phase EQ"
title, and the heat map shows a true spectrogram rather than a THD
measurement. CONTROL-MAP.md is the full control-by-control accounting.

## Verification (2026-11-25, on this machine)

Test master 1CURSEDCASSETTE.mp3 (206.8 s): ingested and measured at
-9.40 LUFS, +0.38 dBTP, LRA 3.9, matching an independent FFmpeg measurement.
Rendered through the page at the Spotify preset: master -14.0 LUFS,
true peak -3.2 dBTP, MP3 / M4A / FLAC exports each measured at the target,
delivery ZIP and report.json produced, PROC preview live.

Repaint integration: the ACE-Step client passes 8 unit tests (region
validation, result parsing, multipart shape). The full flow was verified
against a test double implementing the documented ACE-Step API
(fake_ace_server.py, a test harness, not part of the product): Postmaster
sent the documented repaint request (region, explicit mask, turbo model,
32-bit float WAV), the returned audio was ingested and measured as a new
take, an in-page drag selected 62.0s to 93.1s and the service received
exactly that region, and with the service down the UI reports it offline
with plain instructions. The model inference itself runs on a GPU machine;
this workstation has no GPU, so the first live-model repaint happens on
the machine ACE-Step is installed on (ACE-STEP-SETUP.md).
