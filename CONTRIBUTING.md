# Contributing

## Environment

- Node.js 22.12 or newer (x64)
- pnpm 11

```bash
pnpm install
powershell -ExecutionPolicy Bypass -File scripts\fix-native.ps1 -RootDir .
```

`fix-native.ps1` fetches a prebuilt `better-sqlite3` binary matching the Electron ABI. Without it, opening a book fails with a module version mismatch.

## Build

```bash
pnpm dev
pnpm build
pnpm package
```

## Prompts

Edit prompt sources in `prompts/`. After changing them, run `npm run prompts:sync`; `npm run prompts:check` verifies the packaged and local copies are current.

## Relinking after moving the project

`pnpm install` records absolute paths in its links. If the project directory is moved or renamed, packages such as `electron` and `vite` can no longer be resolved.

`npm run dev` checks links before startup and relinks only when a link is broken. You can also run it manually:

```bash
npm run relink
```

It only rebuilds links inside `node_modules` and syncs `.modules.yaml`; it does not reinstall dependencies or touch the book library and configuration files.

## Verification

```bash
npm run verify        # tsc + vitest + corpus/publish/release/ipc/css/wiring/selfcheck/timeline/prompts
npm run verify:fast   # before committing: tsc + vitest + corpus + publish + release
```

Individual checks:

| Command | What it checks |
| --- | --- |
| `npm run check:ipc` | IPC channel contracts, the preload allowlist, and the main-process route table stay aligned |
| `npm run check:css` | CSS parses and no `var(--x)` reference is left dangling |
| `npm run check:corpus` | no sample corpus or excerpts are present in the repository |
| `npm run check:release` | version, installer name, release title, and README install step agree |

Optional: run `verify:fast` on commit:

```bash
git config core.hooksPath .githooks
```

CI lives in `.github/workflows/verify.yml` and runs the full gate on push and pull request.

## Test conventions

- Tests live in `__tests__/` next to the source they cover, with the same file name as the module under test.
- Tests that touch the book library, models, or user directories must use temporary directories or a fake HOME. Do not read or write the real book library or `~/.wuqiao`.
- Engine tool tests read source under `resources-extra/config/wuqiao/tools/`, not compiled `engine-tools/*.cjs` files.

## Commits

- Commit messages are English and follow Conventional Commits: `type(scope): imperative summary`, 72 characters or fewer, no trailing period. Keep Chinese UI strings in the body where they document actual behavior.
- `git config core.hooksPath .githooks` also enables the `commit-msg` hook, which rejects non-English or malformed subjects.
- Feature changes include tests; bug fixes should preferably add a case that reproduces the bug.
- Do not submit pull requests that only reformat or reorder code.
- Run `npm run verify` before submitting and submit only when it is green.

## Comments

Comments state the constraint a future edit could break, not the history of how it was found. No dates, no "the user reported", no narrative about how hard it was — git already records that. If a comment would still be true after reading it a year later, keep it; if it only makes sense to someone who saw the debugging session, delete it.
