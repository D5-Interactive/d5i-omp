# omp-colibri - plan

Rework the plugin into a **light, adaptive, dynamic harness around the `coli` executable**:
parse `coli`'s help pages on omp start, derive a command/flag registry, and drive all
automation (index -> import -> serve lifecycle -> provider registration) from it.

Repo: `~/Desktop/llm-tools/omp-colibri` (installed via `omp plugin link`).

## Ground rules

- Minimal, modular, direct TS. No new dependencies, no speculative abstractions.
- omp budgets: factory may be async; hooks <=30 s; `session_shutdown` <=2 s -> fire-and-forget only.
- Provider registration must finish **inside the factory** (omp resolves `--model` before `session_start`).
- Never `spawnSync` - all coli calls are async spawns with timeouts.
- **Test profile = minimal RAM/vram, low context** (per directive):
  only load e.g. `lfm3-omni-2b` with `--ram 2`, no `--vram`/`--gpu` (engine build is CPU-only;
  `--vram` is rejected), ctx as low as the test allows.
  Floor: omp's system prompt is ~12.9 K tokens, so an omp e2e prompt needs ctx >=16384;
  lower ctx only for direct curl probes with a tiny prompt.

## Current baseline (works, keep behavior)

- `omp models colibri` lists 6 models; lfm3 e2e passed; `stopOnExit` verified;
  adoption of externally started servers verified; qwen3-coder container detected (safetensors + `qwen36_meta.json`).
- `src/main.ts` - async factory (reindex -> help registry -> allocatePorts -> register),
  hooks (`session_start`, `before_agent_start`, `session_shutdown`), `/colibri` command.
- Split modules: `config.ts`, `index.ts`, `servers.ts`, `provider.ts`, `help.ts`, `updater.ts`
  (3-way index, port probe/adopt/alloc, start/stop/waitReady, `runColi` async runner).
- `config.json`, `README.md`, auto-written `state.json` (port map), `help-cache.json`.
- Ownership guard: shutdown stops only servers this process started (bare `omp models`
  runs fire `session_shutdown` too - verified by cmd-check 8b and a live mid-run probe).

## Target structure (iterative; each step keeps tests green)

```
src/
  main.ts      # thin: factory = load cfg -> index -> help registry -> ports -> register; hook + command wiring
  help.ts      # NEW: parse `coli --help` and `<cmd> --help` -> {commands, flags(type/choices/default)}
               #      cache help-cache.json keyed by coli mtime+size (auto-update when coli changes)
  config.ts    # config.json load/save; defaults + per-model merge; set/unset validated against help registry
  index.ts     # modelsDir scan: ready (config.json + gguf.json|*_meta.json) / raw gguf / needsConvert
  servers.ts   # port pool (forced -> adopt running -> remembered -> first free >= basePort), probe/waitReady,
               #      start/stop (detached, log /tmp/omp-colibri-<id>.log), state.json
  provider.ts  # cfg -> pi.registerProvider("colibri", ...); effort -> pi.setThinkingLevel
  updater.ts   # git self-update: checkUpdate (fetch + ahead/behind), pullUpdate (ff-only)
```

## Help auto-index (harness core)

1. On factory run: if `help-cache.json` is missing or coli's mtime/size changed, run
   `coli --help`, then `--help` per discovered subcommand; parse `-x, --flag TYPE` lines,
   `choices=`/`default=` mentions; write the cache. Otherwise load cache (us cost).
2. Consumers:
   - **serve-args builder**: pass only flags coli actually advertises (feature detection).
   - **`/colibri set`**: validate key + value choices/defaults against the real grammar
     (e.g. `gpu in {auto,none,0,1...}`, `effort in {minimal...}`) - errors cite coli's own help.
   - **`/colibri help`**: print the indexed reference (commands + flags).
   - Config references a flag coli no longer has -> warn at start, skip passing it.
3. auto-update = cache invalidation on coli change only (no repo self-update; out of scope).

## Steps

- [x] 1. `help.ts` + self-check: parse the real help, assert `serve`, `stop`, `import`,
       `--ram`, `--ctx`, `--model-id` are found (small script, no framework).
- [x] 2. Split `main.ts`/`colibri.ts` into the modules above - behavior unchanged,
       `omp models colibri` still 6.
- [x] 3. Wire registry: serve-args builder, `/colibri set` validation, `/colibri help`.
- [x] 4. Light smoke test (minimal profile): `/colibri status` -> `start lfm3-omni-2b`
       (`ram 2`, `ctx 16384`) -> curl probe with tiny prompt -> `stop` -> `omp -p` e2e -> exit
       (stopOnExit). Never start qwen4/flint/qwen38 during this phase.
       (Verified headless via `test/cmd-check.ts`: status/help/set-validation/start/stopOnExit.)
- [x] 5. README + docs pass: rewritten minimal and ASCII-only (no em-dashes or emojis
       anywhere in the repo, enforced by a full non-ASCII sweep). Live coli retests
       deferred per directive: no model loads until the package is finished; then use
       them only for bug fixing and indexer/usage validation.
- [x] 6. Self-update: `updater.ts` (fetch + ahead/behind, ff-only pull, never rebase),
       `autoUpdate` config (default true, checked at session_start, config reload +
       re-register after pull), `/colibri update`, status update line, `npm run update`.
       `git init -b main` + origin https://github.com/dsient/omp-colibri.git ready;
       activates on the first commit + push (not committed yet, per rules).
- [ ] 7. GPU (optional, colibri-side): RTX 2070 (8 GB) + CUDA 13.4 toolkit present, but
       `c/qwen36` was linked `CUDA=0` -> `--gpu`/`--vram` refused at startup. If wanted:
       back up `c/qwen36` -> `c/qwen36.cpu-bak`, then `make -C c qwen36 CUDA=1
       CUDA_ARCH=native`, then a light GPU smoke through the plugin. Never touch model
       dirs or config. (Measured: 12.9K-token prefill at `ram 8` exceeds 300s -
       expert-cache starvation; `ram 24` completed a full POST in <90s.)

## Out of scope

- Auto-running HF->colibri converters (needs torch, absent - `needsConvert` reported only).
- Roles - native `/model` hub + `modelRoles` YAML; the plugin only pre-warms referenced ids.
- Live coli model loads before the package is declared ready (user directive).
