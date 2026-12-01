# ACE-Step Turbo setup for Postmaster repaint

Postmaster's REPAINT REGION button talks to ACE-Step v1.5 running as a local
API service on the same machine. ACE-Step is a separate open-source project
(code Apache-2.0, v1.5 weights MIT). Postmaster ships only the integration;
ACE-Step and its weights install on your machine and never leave it.

## What you need

- A CUDA GPU. Your RTX 5060 Ti 16 GB sits in ACE-Step's comfort tier: the
  2B turbo model needs under 4 GB of VRAM, and repaint tasks skip the
  language model entirely, so this is a light load.
- Python 3.11 or 3.12, and Git.

## Install (once)

1. Clone the project next to Postmaster, for example:
   `git clone https://github.com/ace-step/ACE-Step-1.5.git`
2. In that folder, follow the project's own install from its README
   (the short version: `uv sync`, or use their Windows installer scripts).
   The first launch downloads the model weights from Hugging Face
   (ACE-Step/Ace-Step1.5) into its cache. That is a few GB, once.

## Run (each session)

Start the API service before repainting:

- Double-click `ace-step/start-ace-step.bat` in this Postmaster folder
  (edit the one path line at the top if your ACE-Step folder lives
  somewhere else), or
- In the ACE-Step folder: `uv run acestep-api`

The service listens on http://127.0.0.1:8001. Check it any time at
http://127.0.0.1:8001/health, which should answer status ok.

Then start Postmaster as usual (Launch Postmaster.cmd). The heat map panel
shows "ACE-Step Turbo: online (acestep-v15-turbo)" when the two are talking.
Drag across the heat map to select a region, optionally type a prompt
describing the sound, and press REPAINT REGION. The repainted audio comes
back as a new take, measured like any other master. Your original take is
never modified.

## Configuration (optional)

Postmaster reads these environment variables if set:

- `POSTMASTER_ACESTEP_URL` — ACE-Step API base (default http://127.0.0.1:8001)
- `POSTMASTER_ACESTEP_MODEL` — DiT model name (default acestep-v15-turbo)
- `POSTMASTER_ACESTEP_KEY` — API key, only if you started ACE-Step with one

## Honest limits

- Repaint regions are capped at 4 minutes per pass (ACE-Step's own limit).
- The turbo model runs 8 inference steps: fast, and the quality pick for
  local repair work. The base and XL models also repaint if you ever want
  to trade speed for fidelity; set POSTMASTER_ACESTEP_MODEL to switch.
- What comes back is newly generated audio in the region, in the style of
  your track. It is a creative repair tool, not a bit-exact restoration.
