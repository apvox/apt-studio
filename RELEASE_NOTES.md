# v1.0.0 — First public release

## Installation

Download and run `Apt-Studio-Windows-1.0.0-Setup.exe`. The installer is not code-signed, so Windows may show an "Unknown publisher" warning; choose "More info" → "Run anyway".

On first launch, open Settings, choose a model provider, and enter an API key (local Ollama does not need one). Then create a new book or open an existing book folder.

The source for this release is the `v1.0.0` tag. Build instructions are in `CONTRIBUTING.md`.

## What's in this release

- **Session titles** come from the first message instead of repeating the project blurb in every history entry.
- **EPUB export** writes archives that standard extractors can read; a structural regression test guards the layout.
- **Data safety**: character and worldbuilding write-backs keep old entries by default and overwrite only on explicit confirmation. Deleting a chapter also withdraws its summary, timeline entries, and matching worldbuilding section.
- **Writing workflow**: chapter-number gaps are rejected unless explicitly overridden. Due foreshadowing is listed separately, and outline gaps are flagged during planning.
- **Startup recovery**: moved or renamed project folders relink pnpm packages automatically; `npm run relink` does the same on demand.

## Verification

`npm run verify` is fully green. All 22 artifact checks in `npm run package` pass. See `LICENSE` and `THIRD_PARTY_NOTICES.md` for licenses.
