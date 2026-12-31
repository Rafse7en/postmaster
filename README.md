<div align="center">

# Postmaster

**Local audio mastering with measured results, not guesses.**

Drop a track in, set your target, render. Every number Postmaster shows you is measured from the actual audio, before and after. Free, private, runs entirely on your machine.

[![License: MIT](https://img.shields.io/badge/License-MIT-blue.svg)](LICENSE)
[![Release](https://img.shields.io/github/v/release/Rafse7en/postmaster)](https://github.com/Rafse7en/postmaster/releases)
[![tests](https://github.com/Rafse7en/postmaster/actions/workflows/tests.yml/badge.svg)](https://github.com/Rafse7en/postmaster/actions/workflows/tests.yml)

**[Download v1.0.0](https://github.com/Rafse7en/postmaster/releases/tag/v1.0.0)** · [cybersalazar.com](https://cybersalazar.com)

Built by CyberSage Technologies.

</div>

## Run it

- **Windows:** double-click `Launch Postmaster.cmd`
- **Anywhere:** `python3 server.py`, then open http://127.0.0.1:8776

Requires Python 3 and FFmpeg on your PATH. Nothing leaves your machine.

## Why Postmaster

Most mastering tools show you meters and ask you to trust them. Postmaster measures: integrated loudness (LUFS), true peak, and loudness range on ingest, then measures every export again and prints the result on the download itself. If a master misses the ceiling you set, the safety LED says VIOLATION in red. No simulated numbers anywhere.

## What it does

- **Measured ingest.** LUFS, true peak, and LRA from your file, driving the loudness module, delta-to-target readout, and safety ceiling.
- **Real analysis.** Momentary and short-term K-weighted loudness, phase correlation with a live polar plot, mid/side energy, 48-band spectrum, dynamic-range history, DC offset, click scan, and a spectrogram heat map, all computed from the decoded audio in your browser.
- **10-band EQ** with draggable nodes, gain, platform presets (Spotify and friends), ceiling, sample rate, and bit depth, all feeding the render.
- **Delivery matrix.** WAV, FLAC, MP3, M4A, and Opus exports, each measured after render, plus a `report.json` and a delivery ZIP.
- **Reference matching.** Drop a reference track and MATCH ANALYSIS prints the real measurement differences between yours and theirs.
- **De-click repaint.** CLICK TO REPAINT runs the engine de-click pass and re-renders.
- **Spectral repaint.** Drag across the spectrogram to select a damaged region, optionally type a prompt, and a locally running ACE-Step v1.5 Turbo service regenerates that span in the style of the track. The result returns as a new take, measured like any other master. Your original is never modified. Setup: [ACE-STEP-SETUP.md](ACE-STEP-SETUP.md).
- **A/B audition.** PROC plays the rendered preview, DRY the untouched original.

Under the hood: dependency-free Python standard library server bound to 127.0.0.1 with a per-launch write token, FFmpeg pipeline with two-pass EBU R128 loudnorm, de-click, FFT denoise, high-pass, mid-side width, compression, and TPDF dither.

## Honest limits

The interface recreates a prototype control surface, and a few prototype labels describe things this engine does not do. Postmaster says so in the UI instead of faking them: DSD64, POW-R dither family (the button runs TPDF), Dolby Atmos ADM, 192 kHz conversion, SRC phase modes, stem sync-lock, virtual-room IR audition, BPM and key detection. The EQ is minimum-phase IIR under a "Linear Phase EQ" title. Full control-by-control accounting: [CONTROL-MAP.md](CONTROL-MAP.md).

## Verification

Engine test suite: 7 of 7 pass (`tests.py`). ACE-Step client: 8 unit tests (`test_ace_client.py`), full repaint flow verified against a test double implementing the documented ACE-Step API. Reference render measured at -14.0 LUFS, -3.2 dBTP true peak at the Spotify preset, exports each measured on target.

## License

MIT. See [LICENSE](LICENSE).

Built by CyberSage Technologies. https://cybersalazar.com
