# colibri

[![GitHub release](https://img.shields.io/github/v/release/D5-Interactive/d5i-omp?label=release&style=flat-square)](https://github.com/D5-Interactive/d5i-omp/releases)
[![GitHub actions](https://img.shields.io/github/actions/workflow/status/D5-Interactive/d5i-omp/release.yml?label=workflow&style=flat-square)](https://github.com/D5-Interactive/d5i-omp/actions)
[![License](https://img.shields.io/github/license/D5-Interactive/d5i-omp?style=flat-square)](https://github.com/D5-Interactive/d5i-omp/blob/main/LICENSE)
[![Marketplace](https://img.shields.io/badge/marketplace-d5i--omp-blue?style=flat-square)](https://github.com/D5-Interactive/d5i-omp)

A light, adaptive omp plugin that harnesses the `coli` local-model runtime.
It indexes coli's help pages and your models directory, auto-imports raw
GGUFs, starts and stops one `coli serve` per model on demand, and registers
every model under the `colibri` omp provider with per-model settings.
Small, direct TypeScript, no dependencies.

## Install

### From marketplace (recommended)

```sh
omp plugin marketplace add D5-Interactive/d5i-omp
omp plugin install colibri@d5i-omp
```

### Local development

```sh
git clone https://github.com/D5-Interactive/d5i-omp.git ~/Desktop/llm-tools/d5i-omp
omp plugin link ~/Desktop/llm-tools/d5i-omp/plugins/colibri
omp plugin list          # shows colibri
omp models colibri       # lists every indexed model
```

Restart omp after linking. Logs: `~/.omp/logs/`.

## Configure (`config.json`)

```jsonc
{
  "colibriDir": "/path/to/colibri",
  "modelsDir": "/path/to/models",
  "basePort": 8790,
  "stopOnExit": true,
  "autoImport": true,
  "autoUpdate": true,
  "prewarm": true,
  "defaults": { "ram": 8, "reasoning": true },
  "models": {
    "qwen4-35b-iq3": { "ram": 24, "ctx": 65536 },
    "lfm3-omni-2b":   { "ram": 4,  "ctx": 16384 }
  }
}
```

Per-model keys (override `defaults`): `ram`, `vram`, `gpu`, `ctx`, `port`,
`effort`, `reasoning`, `name`, `extraArgs` (JSON array, validated against the
indexed `coli serve` flags).

## Commands

```sh
/colibri status                 servers, ports, per-model settings, live t/s, model state, update state
/colibri rescan                 re-index models, import raw GGUFs, re-register
/colibri start <id|all>         start server(s)
/colibri stop <id|all>          stop server(s)
/colibri logs <id>              last 20 lines of the server log
/colibri settings <id> <cpu|ramLimit> <val>  set CPU threads or RAM limit (GB)
/colibri set <id> <key> <val>   e.g. /colibri set qwen4-35b-iq3 ram 16
/colibri unset <id> <key>       drop a per-model override
/colibri help [coli-cmd]        this page, or indexed coli help (e.g. help serve)
/colibri update                 check origin and fast-forward this plugin
```

### Per-model settings (via `set` or `settings`)

| Key | Description |
|-----|-------------|
| `ram` | Model RAM budget (GB) — passed as `--ram` |
| `vram` | VRAM budget (GB, 0=auto) — passed as `--vram` |
| `ramLimit` | Hard RAM limit (GB, 0=unlimited) — passed as `--ram-limit` |
| `cpu` | CPU thread count — passed as `--threads` |
| `gpu` | GPU devices: `auto`, `none`, or `0,1` — passed as `--gpu` |
| `ctx` | Context window size — passed as `--ctx` |
| `port` | Fixed port (triggers restart) |
| `effort` | Reasoning effort: `off`..`max`,`auto` |
| `reasoning` | Enable reasoning: `true`/`false` |
| `name` | Display name in model list |
| `extraArgs` | JSON array of extra `coli serve` flags |

## Examples

```sh
/colibri set colibriDir /mnt/models/Tools/colibri
/colibri set modelsDir /mnt/models/Colibri
/colibri set lfm3-omni-2b ram 4
/colibri settings lfm3-omni-2b cpu 8
/colibri settings lfm3-omni-2b ramLimit 16
/colibri start lfm3-omni-2b
```

## How it works

- **Help index**: `coli --help` plus `serve`, `stop`, `import`, `info` sub-helps
  parsed into `help-cache.json`, rebuilt when coli binary changes (mtime+size).
  Drives serve-argument gating, `extraArgs` validation, `/colibri help <cmd>`.
- **Model index**: ready = `config.json` + gguf container. Raw GGUFs auto-imported;
  raw HF checkpoints reported for manual conversion.
- **Ports**: forced port -> adopt running server -> remembered port -> first free.
- **Startup**: registration in factory (before `--model`). Role servers pre-warm;
  active model starts lazily on first request.
- **Shutdown**: `stopOnExit` stops only servers this session started.
- **Self-update**: fetches `origin` at session start, ff-only if behind,
  reloads config + re-registers. `/colibri update` on demand; `npm run update`.

## Tests

```sh
npm test
node --experimental-strip-types test/cmd-check.ts
```

## Notes

- Roles stay native: `/model` or `modelRoles` in `~/.omp/agent/config.yml`.
- `coli serve --gpu/--vram` needs CUDA-linked coli; passed only if advertised.
- Model dirs and colibri's own files never modified by this plugin.