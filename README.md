<div align="center">

# Apt Studio

**A desktop studio for long-form Chinese web fiction.**

The manuscript, story bible, outline, foreshadowing ledger, and character state live in one book folder as plain Markdown. Model requests go to the provider you choose; manuscripts and API keys stay on your machine.

[![License: Apache 2.0](https://img.shields.io/badge/license-Apache--2.0-blue)](LICENSE)
![Platform](https://img.shields.io/badge/platform-Windows%2010%20%2F%2011%20x64-lightgrey)
[![Verify](https://github.com/apvox/apt-studio/actions/workflows/verify.yml/badge.svg)](https://github.com/apvox/apt-studio/actions/workflows/verify.yml)

</div>

## Features

- **Manuscript and reference material**: worldbuilding, character library, material library, Story Compass, book outline, volume outlines, chapter outlines, chapter summaries, foreshadowing, style memory, and character voice profiles are all saved as Markdown and remain directly editable.
- **Chapter drafting**: generate prose from the chapter outline and relevant notes. When material is missing, the app asks for it instead of inventing plot.
- **Continuity**: after generation, update the chapter summary, character state, and foreshadowing records so the next chapter starts from the current state.
- **Foreshadowing management**: record the chapter where a thread is planted and the chapter where it is meant to pay off, get reminders when a payoff is due, and mark it resolved afterwards.
- **Writing checks**: check for gaps in the source material before drafting; flag repeated sentence patterns, explanatory narration, and converging character voices while writing.
- **Search and export**: search the current book and the library by character name, place, or keyword; export merged Markdown, per-chapter Markdown, TXT, and EPUB.

## Install

Windows 10 / 11 x64 is supported.

1. Download the latest `Apt-Studio-Windows-<version>-Setup.exe` from the repository's Releases page.
2. Run the installer and follow the prompts.
3. On first launch, open Settings, choose a model provider, and enter an API key. Local Ollama does not need a key.
4. Create a new manuscript or open an existing book folder.

## Run from source

If you downloaded the source, run these commands from the repository root.

Requires Node.js 22.12–24 (x64) and pnpm 11.

```bash
pnpm install
powershell -ExecutionPolicy Bypass -File scripts\fix-native.ps1 -RootDir .
pnpm dev
```

To build the Windows installer, run `pnpm package`. Verification and release details are in [CONTRIBUTING.md](CONTRIBUTING.md).

## License

Apache License 2.0. See [LICENSE](LICENSE) and [THIRD_PARTY_NOTICES.md](THIRD_PARTY_NOTICES.md).
