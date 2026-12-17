# d5i-omp

[![GitHub release](https://img.shields.io/github/v/release/D5-Interactive/d5i-omp?label=release&style=flat-square)](https://github.com/D5-Interactive/d5i-omp/releases)
[![GitHub actions](https://img.shields.io/github/actions/workflow/status/D5-Interactive/d5i-omp/release.yml?label=workflow&style=flat-square)](https://github.com/D5-Interactive/d5i-omp/actions)
[![License](https://img.shields.io/github/license/D5-Interactive/d5i-omp?style=flat-square)](https://github.com/D5-Interactive/d5i-omp/blob/main/LICENSE)
[![OMP](https://img.shields.io/badge/omp-plugin-blue?style=flat-square)](https://omp.sh)

D5-Interactive OMP marketplace for plugins.

## Add this marketplace

```sh
omp plugin marketplace add D5-Interactive/d5i-omp
```

## Available plugins

| Plugin | Description |
|--------|-------------|
| [omp-colibri](plugins/omp-colibri) | Colibri local-server provider for omp: auto-index, auto-import, dynamic multi-server lifecycle, per-model resource/effort config |

## Install a plugin

```sh
omp plugin install omp-colibri@d5i-omp
```

Inside omp:
```
/marketplace add D5-Interactive/d5i-omp
/marketplace install omp-colibri@d5i-omp
/reload-plugins
```