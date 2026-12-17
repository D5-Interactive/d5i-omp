# d5i-omp

[![OMP](https://img.shields.io/badge/omp-plugin-blue?style=flat-square)](https://omp.sh)

D5-Interactive OMP marketplace for plugins.

## Add this marketplace

```sh
omp plugin marketplace add D5-Interactive/d5i-omp
```

## Available plugins

| Plugin | Version | Description |
|--------|---------|-------------|
| [colibri](plugins/colibri) | 0.1.1 | Colibri local-server provider for omp: auto-index, auto-import, dynamic multi-server lifecycle, per-model resource/effort config |

## Install a plugin

```sh
omp plugin install <plugin-name>@d5i-omp
```

Inside omp:
```
/marketplace add D5-Interactive/d5i-omp
/marketplace install <plugin-name>@d5i-omp
/reload-plugins
```
