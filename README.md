# d5i-omp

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
