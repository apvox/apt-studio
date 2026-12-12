# Third-Party Components and Licenses

This project (Apt Studio) is released under **Apache-2.0**; see [LICENSE](LICENSE). The license permits commercial and closed-source redistribution and includes a patent grant.

The sections below list the third-party components distributed with the project or used at build time, together with their licenses.

---

## 1. Binaries and assets distributed with the installer

| Component | Copyright notice | License | Purpose |
| --- | --- | --- | --- |
| Inter | Copyright 2016 The Inter Project Authors (https://github.com/rsms/inter) | OFL-1.1 | Latin glyphs for the interface and some body text |
| LXGW WenKai | Copyright 2021-2026 LXGW (https://github.com/lxgw/LxgwWenKai); includes some Klee One glyphs, Copyright 2020 The Klee Project Authors | OFL-1.1 | Body text for paper-textured themes such as Ink Paper and Ink Glass Paper |
| Noto Sans SC / Noto Serif SC | Copyright Google LLC / Adobe (https://fonts.google.com/noto) | OFL-1.1 | Fallback Chinese body and interface glyphs |
| Electron / Chromium | Copyright Electron contributors / The Chromium Authors | MIT + BSD-family licenses | Desktop runtime; distributed with the installer. Complete Chromium component licenses are in `LICENSES.chromium.html` in the installation directory |

Fonts are stored in `public/fonts/` and distributed under OFL-1.1; the packaged app keeps the same files under `dist/fonts/`. The complete license text is in `public/fonts/OFL-1.1.txt` (packaged as `dist/fonts/OFL-1.1.txt`); together with the copyright notices above, it satisfies the attribution and license-retention requirements.

> The agent runtime uses the in-process `@mariozechner/pi-agent-core` package (MIT), included in the asar through npm dependencies; see Section 3.

---

## 2. npm dependencies

Production dependencies distributed with the package and their licenses are listed in the generated `THIRD-PARTY-NOTICES.txt`. Notable cases:

| Package | License | Notes |
| --- | --- | --- |
| `@mariozechner/pi-agent-core`, `@mariozechner/pi-ai` | MIT | In-process agent runtime and model-call layer (the scheduling core of the writing tool) |
| `@lobehub/icons` | MIT | Provider brand icons (DeepSeek / OpenAI / Gemini / Ollama / Google / Anthropic); see the trademark note at the end of this section |
| `elkjs` | EPL-2.0 | Graph layout engine (transitive dependency during development; not distributed with the installer) |
| `lightningcss`, `axe-core` | MPL-2.0 | Build and inspection tools (development only; not distributed with the installer) |
| `json-schema` | AFL-2.1 OR BSD-3-Clause | Dual-licensed; used under BSD-3-Clause (transitive dependency) |

The complete list is in `package.json` and `pnpm-lock.yaml`.

### 2.1 Tool runtime

The `novel_*` tools are provided by `resources-extra/config/wuqiao/plugin.ts` through `tool()` and `zod` schemas, and are bundled into `engine-tools/*.cjs` at build time. At runtime they read packaged files, not dependency directories under the templates.

### 2.2 Trademarks and brand icons

Provider names and icons shown in the interface (DeepSeek, OpenAI, Gemini, Ollama, Google, Anthropic, and others) are trademarks of their respective owners. This project uses them only to identify model services; their use does not imply authorization or sponsorship by the trademark owners. Icon assets come from the MIT-licensed `@lobehub/icons` package; the trademarks themselves are not covered by that license.

---

## 3. Content boundaries

The repository, source package, and installer do not bundle sample corpora and do not contain manuscript text or excerpts. Style samples are read only from text files the user places in `<book folder>/风格样本/` (the style-samples folder); if none are provided, the step is skipped.

## 4. Implementation notes

The source code, directory organization, and interface of this repository are written for this project's own features and information architecture. Licenses and attribution for third-party dependencies, fonts, icons, and other components are described above.

---

*Last updated: 2026-12-09*
