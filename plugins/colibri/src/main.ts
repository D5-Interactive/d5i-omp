// main.ts - omp-colibri: light harness around the coli executable.
// Factory order: index -> help -> ports -> register (must finish before omp resolves --model).
import type { ExtensionAPI, ExtensionContext } from "@oh-my-pi/pi-coding-agent";
import { existsSync, readFileSync, statSync } from "node:fs";
import { join, dirname } from "node:path";
import { coliPath, mergeModel, loadConfig, saveConfig, parseValue, SERVE_KEYS, GLOBAL_KEYS } from "./config.ts";
import { type IndexedModel, indexModels, verifiedModelDir } from "./index.ts";
import { allocatePorts, fetchSpeed, fetchModelState, loadState, probeModels, portOpen, runColi, saveState, startServer, stopServer, stopServerAsync, waitReady, type ModelState, type Speed } from "./servers.ts";
import { PROVIDER, extractModel, register as registerProvider } from "./provider.ts";
import { type ColiHelp, loadHelp, ensureSub, formatFlag } from "./help.ts";
import { checkUpdate, pullUpdate, shortSha } from "./updater.ts";

function tail(s: string, lines = 12): string { return s.split("\n").filter(l => l.trim()).slice(-lines).join("\n"); }

export default async function (pi: ExtensionAPI) {
  const here: string = (import.meta as any).dir ?? process.cwd();
  const candidates = [join(here,"..","config.json"),join(here,"config.json")];
  const configPath = candidates.find(p => existsSync(p)) ?? candidates[0];
  let { cfg, error: configError } = loadConfig(configPath);
  const pluginRoot = dirname(configPath);
  const statePath = join(dirname(configPath),"state.json");
  const helpCachePath = join(dirname(configPath),"help-cache.json");
  const state = loadState(statePath);
  let help: ColiHelp | null = null;
  const persist = () => saveState(statePath, state);
  const persistCfg = () => saveConfig(configPath, cfg);

  let ready: IndexedModel[] = []; let raw: IndexedModel[] = []; let needsConvert: IndexedModel[] = [];
  let ports: Record<string, number> = {}; const starting = new Map<string, Promise<boolean>>();
  const startedByUs = new Set<string>(); let importing = false; let sctx: ExtensionContext | null = null;
  let lastRawModel: unknown = null; let lastActiveId: string | null = null;

  const modelCfg = (id: string) => mergeModel(cfg, id);
  const notify = (ctx: ExtensionContext, msg: string, type = "info") => { try { ctx?.ui?.notify?.(msg, type); } catch {} };
  const notify2 = (msg: string, type = "info") => notify(sctx!, msg, type);

  const showView = (ctx: ExtensionContext, title: string, lines: string[]) => {
    try { (pi as any).appendEntry?.("colibri-view", { title, lines }); return; } catch {}
    notify(ctx, [title, ...lines].join("\n"));
  };

  const reindex = () => { const r = indexModels(cfg.modelsDir); ready = r.ready; raw = r.raw; needsConvert = r.needsConvert; };
  const convertHint = () => needsConvert.length ? `needs conversion (raw HF checkpoint): ${needsConvert.map(m => m.id).join(", ")} - see colibri docs, e.g. python3 ${cfg.colibriDir}/c/tools/convert_qwen36.py --model <dir> --out <dir>-i4 (requires torch)` : null;
  const allocate = async () => { ports = await allocatePorts(cfg, ready, state, modelCfg); persist(); };
  const register = () => { if (configError || !ready.length) return; registerProvider(pi, cfg, ready, ports); };

  const reloadCfg = (): string | null => { const r = loadConfig(configPath); if (r.error) return r.error; cfg = r.cfg; configError = null; return null; };

  const runUpdate = async (notifyFn: (msg: string, type?: string) => void, reportUptodate = false): Promise<void> => {
    try {
      const st = await checkUpdate(pluginRoot);
      if (st.state === "behind") {
        const p = await pullUpdate(pluginRoot);
        if (p.ok && p.sha) { const cfgErr = reloadCfg(); register(); notifyFn(`colibri: updated to ${shortSha(p.sha)}${cfgErr ? ` (config error: ${cfgErr})` : ""} - restart omp to load new code`); }
        else if (!p.ok) notifyFn(`colibri: update pull failed: ${p.detail}`, "warning");
      } else if (st.state === "diverged") { notifyFn(`colibri: git diverged (ahead ${st.ahead}, behind ${st.behind}) - rebase manually in ${pluginRoot}`, "warning"); }
      else if (st.state === "error") { notifyFn(`colibri: update check failed: ${st.detail}`, "warning"); }
      else if (st.state === "local-ahead") { notifyFn(`colibri: local is ahead by ${st.ahead} commit(s) - push to publish`); }
      else if (reportUptodate && st.state === "uptodate") { notifyFn(`colibri: up to date (${shortSha(st.local ?? "")})`); }
      else if (reportUptodate && st.state === "no-git") { notifyFn("colibri: not a git checkout - self-update unavailable", "warning"); }
    } catch (e) { notifyFn(`colibri: update error: ${e instanceof Error ? e.message : String(e)}`, "warning"); }
  };

  const ensureStarted = (id: string, timeoutMs: number): Promise<boolean> => {
    const existing = starting.get(id); if (existing) return existing;
    const p = (async () => { const m = ready.find(x => x.id===id); const coli = coliPath(cfg); const port = ports[id];
      if (!m || !coli || port == null) return false;
      if ((await probeModels(port,700)).includes(id)) return true;
      if ((await probeModels(port,700)).length > 0 || await portOpen(port)) return false;
      const pid = startServer(coli, m, modelCfg(id), port, help?.subs.serve?.flags ?? null);
      if (pid) { state.owned[id] = pid; startedByUs.add(id); persist(); }
      return waitReady(port, id, timeoutMs);
    })().finally(() => starting.delete(id)); starting.set(id, p); return p;
  };

  const roleRefs = (): string[] => { const ids = new Set<string>();
    try { const p = join(process.env.HOME ?? "", ".omp/agent/config.yml"); if (existsSync(p)) {
      const text = readFileSync(p,"utf8"); const re = /colibri\/([A-Za-z0-9._-]+)/g; let m;
      while ((m = re.exec(text))) ids.add(m[1]); } } catch {} return [...ids]; };

  const importQueue = async () => { if (importing) return; importing = true;
    try { const coli = coliPath(cfg); if (!coli || configError) return; let changed = false;
      for (const r of [...raw]) { if (!r.gguf) continue; notify2(`colibri: importing ${r.id}...`);
        const { code, out } = await runColi(coli, ["import", r.gguf, "--out", r.dir], 600000);
        if (code !== 0 || !verifiedModelDir(r.dir)) { notify2(`colibri: import FAILED for ${r.id}:\n${tail(out,8)}`, "error"); continue; }
        notify2(`colibri: imported ${r.id}`); changed = true; }
      if (changed) { reindex(); await allocate(); register(); }
    } catch (e) { notify2(`colibri: import error: ${e instanceof Error ? e.message : e}`, "error"); } finally { importing = false; }
  };

  reindex(); try { const coliBin = coliPath(cfg); if (coliBin) help = await loadHelp(coliBin, helpCachePath); } catch (e) { console.error("[omp-colibri] coli help index failed:", e); }
  await allocate(); register();

  pi.on("session_start", async (_event, ctx) => { sctx = ctx; state.lastSessionStartAt = new Date().toISOString(); persist();
    if (configError) { notify(ctx, `colibri: config error - ${configError}`, "error"); return; }
    reindex(); await allocate(); register(); const hint = convertHint(); if (hint) notify(ctx, `colibri: ${hint}`, "warning");
    if (cfg.prewarm !== false) for (const id of roleRefs()) if (ready.some(m => m.id===id)) void ensureStarted(id, 180000).catch(() => {});
    if (cfg.autoImport !== false && raw.length > 0) void importQueue(); if (cfg.autoUpdate !== false) void runUpdate((m, t) => notify(ctx, m, t ?? "info"));
  });

  pi.on("before_agent_start", async (_event, ctx) => { lastRawModel = ctx?.model; const sel = extractModel(ctx?.model); if (!sel || sel.provider !== PROVIDER) return;
    const id = sel.id; const port = ports[id]; if (port == null || !ready.some(m => m.id===id)) return;
    if (!(await probeModels(port,700)).includes(id)) { notify(ctx, `colibri: starting ${id}...`); const ok = await ensureStarted(id, 25000); if (!ok) notify(ctx, `colibri: ${id} not ready yet - see /tmp/omp-colibri-${id}.log`, "warning"); }
    const eff = modelCfg(id).effort; if (eff && lastActiveId !== id) { try { (pi as any).setThinkingLevel(eff); } catch {} } lastActiveId = id;
  });

  pi.on("session_shutdown", async () => { state.lastSessionShutdownAt = new Date().toISOString(); persist();
    if (cfg.stopOnExit === false || configError) return; const coli = coliPath(cfg); if (!coli) return;
    for (const id of startedByUs) { const port = ports[id]; if (port == null) continue; try { if ((await probeModels(port,400)).includes(id)) stopServer(coli, port); } catch {} } startedByUs.clear();
  });

  // Message renderers for custom entries
  try {
    (pi as any).registerMessageRenderer?.("colibri-view", (msg: any) => {
      const d = msg?.details ?? msg?.data ?? {}; const lines: string[] = Array.isArray(d.lines) ? d.lines.map(String) : typeof msg?.content === "string" ? msg.content.split("\n") : [];
      return { render: (width: number) => [`**${d.title ?? "colibri"}**`, "", ...lines].map(l => l.slice(0, width)) }; });
    (pi as any).registerMessageRenderer?.("colibri-settings", (msg: any) => {
      const d = msg?.details ?? msg?.data ?? {}; const modelId = d.modelId as string | null;
      const lines: string[] = modelId
        ? formatModelSettings(ready.find(m => m.id === modelId)!)
        : formatGlobalSettings();
      return { render: (width: number) => [`**${modelId ? `colibri: ${modelId}` : "colibri settings (global)"}**`, "", ...lines].map(l => l.slice(0, width)) }; });
  } catch {}

  const usage = (ctx: ExtensionContext) => showView(ctx, "colibri help", ["/colibri - manage colibri model servers","","commands:",
    "  status                 servers, ports, settings, live t/s, update state","  rescan                 re-index models dir, import raw GGUFs, re-register",
    "  start <id|all>         start server(s)","  stop <id|all>          stop server(s)",
    "  logs <id>              last 20 lines of the server log",
    "  settings               show global settings widget (interactive)",
    "  settings <id>          show per-model settings widget (interactive)",
    "  settings <id> <k> <v>  set cpu or ramLimit (legacy CLI)",
    "  set <key> <val>        global keys: colibriDir modelsDir basePort stopOnExit autoImport autoUpdate prewarm",
    "  set <id> <key> <val>   model keys: ram vram ramLimit gpu ctx cpu port effort reasoning name extraArgs",
    "  unset <id> <key>       remove a per-model override","  help [coli-cmd]        this page, or indexed coli help (e.g. help serve)","  update                 check origin and fast-forward this plugin","",
    "examples:","  /colibri set colibriDir /mnt/models/Tools/colibri","  /colibri set modelsDir /mnt/models/Colibri","  /colibri set lfm3-omni-2b ram 4","  /colibri settings                  # global widget","  /colibri settings lfm3-omni-2b       # model widget","  /colibri settings lfm3-omni-2b cpu 8","  /colibri settings lfm3-omni-2b ramLimit 16","  /colibri start lfm3-omni-2b", ...(help ? [`","coli commands (${Object.keys(help.commands).length}): ${Object.keys(help.commands).join(" ")}`] : [])]);

  const coliHelpCmd = async (ctx: ExtensionContext, name: string) => {
    const coli = coliPath(cfg); if (!help || !coli) return notify(ctx, "colibri: coli help not loaded", "warning");
    if (!(name in help.commands)) return notify(ctx, `colibri: no coli command "${name}" - try: ${Object.keys(help.commands).join(" ")}`, "warning");
    const sub = await ensureSub(coli, helpCachePath, help, name); if (!sub) return notify(ctx, `colibri: could not read help for "${name}"`, "error");
    const lines = [`coli ${name}${help.commands[name] ? ` - ${help.commands[name]}` : ""}`, ""]; const pos = Object.entries(sub.positionals);
    if (pos.length) { lines.push("positionals:"); for (const [n,d] of pos) lines.push(`  ${n}${d ? `  ${d}` : ""}`); lines.push(""); }
    lines.push("flags:"); for (const f of Object.values(sub.flags)) lines.push(`  ${formatFlag(f)}`); showView(ctx, `coli help: ${name}`, lines);
  };

  // Interactive settings widget using ctx.ui.custom() with pi-tui nodes (non-JSX)
  const showSettingsWidget = (ctx: ExtensionContext, modelId: string | null) => {
    if (!ctx.ui.custom) { return showView(ctx, modelId ? `colibri settings: ${modelId}` : "colibri settings (global)", modelId ? formatModelSettings(ready.find(m => m.id === modelId)!) : formatGlobalSettings()); }

    const isGlobal = !modelId;
    const targetModel = modelId ? ready.find(m => m.id === modelId) : null;

    if (modelId && !targetModel) { return notify(ctx, `colibri: unknown model "${modelId}"`, "error"); }

    // Build settings data
    const settings = isGlobal ? buildGlobalSettings() : buildModelSettings(targetModel!);

    ctx.ui.custom<undefined>((_ui, _theme, _keybindings, done) => {
      const cursor = signal(0);
      const saveAndClose = () => {
        persistCfg();
        if (!isGlobal) { reindex(); allocate().then(() => register()); }
        done(undefined);
      };

      const toggleOrEdit = (idx: number) => {
        const setting = settings[idx];
        if (!setting.editable) return;
        if (setting.type === "boolean") {
          setting.value = !setting.value;
          if (setting.apply) setting.apply(setting.value);
        } else if (setting.type === "number" || setting.type === "string") {
          ctx.ui.notify(`Use /colibri set ${isGlobal ? "" : modelId + " "}${setting.key} <value> to change`, "info");
        }
      };

      const onKey = (key: any): boolean => {
        switch (key.id) {
          case "up":
          case "k":
            cursor.set(Math.max(0, cursor() - 1));
            return true;
          case "down":
          case "j":
            cursor.set(Math.min(settings.length - 1, cursor() + 1));
            return true;
          case "space":
          case "enter":
            toggleOrEdit(cursor());
            return true;
          case "escape":
          case "q":
            saveAndClose();
            return true;
          default:
            return false;
        }
      };

      // Build pi-tui nodes manually (non-JSX)
      const { col, For, text, KeyEvent } = pi.pi.tui ?? {};
      if (!col || !For || !text) { return done(undefined); }

      const rows: any[] = [
        text({ spans: [{ t: isGlobal ? "colibri: global settings" : `colibri: ${modelId}`, s: "accent strong" }] }),
      ];

      for (let i = 0; i < settings.length; i++) {
        const setting = settings[i];
        rows.push(
          text({
            spans: () => [
              { t: i === cursor() ? "› " : "  ", s: "accent" },
              { t: setting.editable ? (setting.type === "boolean" ? (setting.value ? "[x] " : "[ ] ") : "[~] ") : "    " },
              { t: setting.label, s: i === cursor() ? "strong" : undefined },
              { t: ` = ${setting.displayValue}`, s: "muted" },
            ],
          })
        );
      }

      rows.push(
        text({ spans: [{ t: "↑/↓ move · space/enter toggle · esc/q save & close", s: "muted" }] })
      );

      return col({ onKey }, ...rows);
    });
  });

  // Settings builders
  const buildGlobalSettings = () => {
    const settings: Array<{ label: string; key: string; type: "boolean" | "number" | "string"; value: boolean | number | string; displayValue: string; editable: boolean; apply?: (v: any) => void }> = [
      { label: "colibriDir", key: "colibriDir", type: "string", value: cfg.colibriDir || "", displayValue: cfg.colibriDir || "(unset)", editable: false },
      { label: "modelsDir", key: "modelsDir", type: "string", value: cfg.modelsDir || "", displayValue: cfg.modelsDir || "(unset)", editable: false },
      { label: "basePort", key: "basePort", type: "number", value: cfg.basePort ?? 8790, displayValue: String(cfg.basePort ?? 8790), editable: true },
      { label: "stopOnExit", key: "stopOnExit", type: "boolean", value: cfg.stopOnExit !== false, displayValue: String(cfg.stopOnExit !== false), editable: true, apply: (v: boolean) => { cfg.stopOnExit = v; } },
      { label: "autoImport", key: "autoImport", type: "boolean", value: cfg.autoImport !== false, displayValue: String(cfg.autoImport !== false), editable: true, apply: (v: boolean) => { cfg.autoImport = v; } },
      { label: "autoUpdate", key: "autoUpdate", type: "boolean", value: cfg.autoUpdate !== false, displayValue: String(cfg.autoUpdate !== false), editable: true, apply: (v: boolean) => { cfg.autoUpdate = v; } },
      { label: "prewarm", key: "prewarm", type: "boolean", value: cfg.prewarm !== false, displayValue: String(cfg.prewarm !== false), editable: true, apply: (v: boolean) => { cfg.prewarm = v; } },
      { label: "default ram (GB)", key: "defaults.ram", type: "number", value: cfg.defaults?.ram ?? 8, displayValue: `${cfg.defaults?.ram ?? 8}G`, editable: true, apply: (v: number) => { cfg.defaults ??= {}; cfg.defaults.ram = v; } },
      { label: "default reasoning", key: "defaults.reasoning", type: "boolean", value: cfg.defaults?.reasoning !== false, displayValue: String(cfg.defaults?.reasoning !== false), editable: true, apply: (v: boolean) => { cfg.defaults ??= {}; cfg.defaults.reasoning = v; } },
    ];
    const roleModels = roleRefs();
    if (roleModels.length) settings.push({ label: "role models", key: "", type: "string", value: roleModels.join(", "), displayValue: roleModels.join(", "), editable: false });
    return settings;
  };

  const buildModelSettings = (m: IndexedModel) => {
    const mc = modelCfg(m.id); const port = ports[m.id];
    const settings: Array<{ label: string; key: string; type: "boolean" | "number" | "string"; value: boolean | number | string; displayValue: string; editable: boolean; apply?: (v: any) => void }> = [
      { label: "id", key: "", type: "string", value: m.id, displayValue: m.id, editable: false },
      { label: "port", key: "port", type: "number", value: port ?? 0, displayValue: port ? String(port) : "(auto)", editable: false },
      { label: "dir", key: "", type: "string", value: m.dir, displayValue: m.dir, editable: false },
      { label: "contextLength", key: "", type: "string", value: String(m.contextLength ?? "?"), displayValue: String(m.contextLength ?? "?"), editable: false },
      { label: "vision", key: "", type: "string", value: m.mmproj ? "yes" : "no", displayValue: m.mmproj ? "yes" : "no", editable: false },
      { label: "ram (GB)", key: "ram", type: "number", value: mc.ram ?? cfg.defaults?.ram ?? 8, displayValue: `${mc.ram ?? cfg.defaults?.ram ?? 8}G`, editable: true, apply: (v: number) => { cfg.models ??= {}; cfg.models[m.id] ??= {}; cfg.models[m.id].ram = v; } },
      { label: "vram (GB)", key: "vram", type: "number", value: mc.vram ?? 0, displayValue: mc.vram ? `${mc.vram}G` : "auto", editable: true, apply: (v: number) => { cfg.models ??= {}; cfg.models[m.id] ??= {}; cfg.models[m.id].vram = v || undefined; } },
      { label: "ramLimit (GB)", key: "ramLimit", type: "number", value: mc.ramLimit ?? 0, displayValue: mc.ramLimit ? `${mc.ramLimit}G` : "unlimited", editable: true, apply: (v: number) => { cfg.models ??= {}; cfg.models[m.id] ??= {}; cfg.models[m.id].ramLimit = v || undefined; } },
      { label: "cpu threads", key: "cpu", type: "number", value: mc.cpu ?? 0, displayValue: mc.cpu ? String(mc.cpu) : "auto", editable: true, apply: (v: number) => { cfg.models ??= {}; cfg.models[m.id] ??= {}; cfg.models[m.id].cpu = v || undefined; } },
      { label: "gpu", key: "gpu", type: "string", value: mc.gpu || "", displayValue: mc.gpu || "auto", editable: true, apply: (v: string) => { cfg.models ??= {}; cfg.models[m.id] ??= {}; cfg.models[m.id].gpu = v || undefined; } },
      { label: "ctx", key: "ctx", type: "number", value: mc.ctx ?? m.contextLength ?? 0, displayValue: String(mc.ctx ?? m.contextLength ?? "?"), editable: true, apply: (v: number) => { cfg.models ??= {}; cfg.models[m.id] ??= {}; cfg.models[m.id].ctx = v || undefined; } },
      { label: "effort", key: "effort", type: "string", value: mc.effort || "", displayValue: mc.effort || "auto", editable: true, apply: (v: string) => { cfg.models ??= {}; cfg.models[m.id] ??= {}; cfg.models[m.id].effort = v || undefined; } },
      { label: "reasoning", key: "reasoning", type: "boolean", value: mc.reasoning !== false, displayValue: String(mc.reasoning !== false), editable: true, apply: (v: boolean) => { cfg.models ??= {}; cfg.models[m.id] ??= {}; cfg.models[m.id].reasoning = v; } },
      { label: "name", key: "name", type: "string", value: mc.name || "", displayValue: mc.name || m.id, editable: true, apply: (v: string) => { cfg.models ??= {}; cfg.models[m.id] ??= {}; cfg.models[m.id].name = v || undefined; } },
    ];
    if (port) {
      const s = state.owned[m.id] ? "owned (we started)" : "external";
      settings.push({ label: "server", key: "", type: "string", value: s, displayValue: s, editable: false });
    }
    return settings;
  };

  const formatGlobalSettings = (): string[] => {
    const lines = [
      `colibriDir: ${cfg.colibriDir || "(unset)"}`,
      `modelsDir: ${cfg.modelsDir || "(unset)"}`,
      `basePort: ${cfg.basePort ?? 8790}`,
      `stopOnExit: ${cfg.stopOnExit !== false}`,
      `autoImport: ${cfg.autoImport !== false}`,
      `autoUpdate: ${cfg.autoUpdate !== false}`,
      `prewarm: ${cfg.prewarm !== false}`,
      `defaults: ram=${cfg.defaults?.ram ?? 8}G, reasoning=${cfg.defaults?.reasoning !== false}`,
    ];
    const roleModels = roleRefs();
    if (roleModels.length) lines.push(`role models: ${roleModels.join(", ")}`);
    return lines;
  };

  const formatModelSettings = (m: IndexedModel): string[] => {
    const mc = modelCfg(m.id); const port = ports[m.id];
    const lines = [
      `id: ${m.id}`,
      `port: ${port ?? "(auto)"}`,
      `dir: ${m.dir}`,
      `contextLength: ${m.contextLength ?? "?"}`,
      `vision: ${m.mmproj ? "yes" : "no"}`,
      `ram: ${mc.ram ?? cfg.defaults?.ram ?? 8}G`,
      `vram: ${mc.vram ?? "auto"}`,
      `ramLimit: ${mc.ramLimit ?? "unlimited"}`,
      `cpu: ${mc.cpu ?? "auto"}`,
      `gpu: ${mc.gpu ?? "auto"}`,
      `ctx: ${mc.ctx ?? m.contextLength ?? "?"}`,
      `effort: ${mc.effort ?? "auto"}`,
      `reasoning: ${mc.reasoning !== false}`,
      `name: ${mc.name ?? m.id}`,
      `extraArgs: ${mc.extraArgs ? JSON.stringify(mc.extraArgs) : "[]"}`,
    ];
    if (port) {
      const s = state.owned[m.id] ? "owned (we started)" : "external";
      lines.push(`server: ${s}`);
    }
    return lines;
  };

  const statusCmd = async (ctx: ExtensionContext) => {
    const lines: string[] = [`colibri: ${cfg.colibriDir || "(colibriDir unset)"} | models: ${cfg.modelsDir || "(modelsDir unset)"}`];
    if (configError) lines.push(`CONFIG ERROR: ${configError}`);
    if (!coliPath(cfg) && !configError) lines.push(`coli executable not found under ${cfg.colibriDir}`);

    // Concurrent probes: 300ms each, all models in parallel
    const STATUS_TIMEOUT = 300;
    const results = await Promise.all(ready.map(async (m) => {
      const mc = modelCfg(m.id); const port = ports[m.id];
      if (!port) return { m, mc, port, up: false, speed: null as Speed | null, state: null as ModelState | null };
      const [ids, speed, st] = await Promise.all([
        probeModels(port, STATUS_TIMEOUT),
        fetchSpeed(port, STATUS_TIMEOUT),
        fetchModelState(port, m.id, STATUS_TIMEOUT),
      ]);
      const up = ids.includes(m.id);
      return { m, mc, port, up, speed: up ? speed : null, state: up ? st : null };
    }));

    for (const r of results) {
      const { m, mc, port, up, speed, state: st } = r;
      const statusStr = st ? ` [${st.status}${st.tps != null ? ` ${st.tps}t/s` : ""}${st.cpuPercent != null ? ` cpu${st.cpuPercent}%` : ""}${st.ramUsedGB != null ? ` ram${st.ramUsedGB}G` : ""}${st.vramUsedGB != null ? ` vram${st.vramUsedGB}G` : ""}${st.contextUsed != null && st.contextTotal != null ? ` ctx${st.contextUsed}/${st.contextTotal}` : ""}]` : "";
      const flags = [`port=${port ?? "?"}`, up ? "UP" : "down", speed ? `t/s=${speed.tps ?? "-"}` : null,
        mc.ram != null ? `ram=${mc.ram}G` : null, mc.vram != null ? `vram=${mc.vram}G` : null, mc.ramLimit != null ? `ramLimit=${mc.ramLimit}G` : null,
        mc.cpu != null ? `cpu=${mc.cpu}` : null, mc.gpu ? `gpu=${mc.gpu}` : null,
        `ctx=${mc.ctx ?? m.contextLength ?? "?"}`, mc.effort ? `effort=${mc.effort}` : null, `reasoning=${mc.reasoning !== false}`, m.mmproj ? "vision" : null].filter(Boolean).join("  ");
      lines.push(`  ${m.id}: ${flags}${statusStr}`);
    }
    if (raw.length) lines.push(`  pending import: ${raw.map(r => r.id).join(", ")}`);
    const hint = convertHint(); if (hint) lines.push(`  ${hint}`);
    lines.push(`  coli help index: ${Object.keys(help?.commands??{}).length} commands, serve ${Object.keys(help?.subs.serve?.flags??{}).length} flags`);
    lines.push(`  last ctx.model seen: ${JSON.stringify(lastRawModel)}`);
    lines.push(`  stopOnExit=${cfg.stopOnExit !== false}  autoImport=${cfg.autoImport !== false}  autoUpdate=${cfg.autoUpdate !== false}`);
    try { const st = await checkUpdate(pluginRoot); lines.push(`  update: ${st.state}${st.local ? ` (${shortSha(st.local)})` : ""}`); } catch { lines.push("  update: check failed"); }
    showView(ctx, "colibri status", lines);
  };

  const requireReady = (ctx: ExtensionContext, id?: string): IndexedModel | null => {
    if (!id) { notify(ctx, "colibri: missing model id - see /colibri status", "error"); return null; }
    const m = ready.find(x => x.id===id); if (!m) { notify(ctx, `colibri: unknown model "${id}" - see /colibri status`, "error"); return null; } return m;
  };

  pi.registerCommand("colibri", {
    description: "Manage colibri servers: status, start/stop, import, per-model settings",
    handler: async (args: string, ctx: ExtensionContext) => {
      const parts = args.trim().split(/\s+/).filter(Boolean);
      if (parts.includes("--help") || parts.includes("-h")) return usage(ctx);
      const [cmd, a1, a2, ...rest] = parts;
      try {
        switch (cmd) {
          case undefined: return usage(ctx);
          case "help": return a1 ? await coliHelpCmd(ctx, a1) : usage(ctx);
          case "update": notify(ctx, "colibri: checking origin..."); await runUpdate((m, t) => notify(ctx, m, t ?? "info"), true); return;
          case "logs": { if (!a1) return usage(ctx); if (!requireReady(ctx, a1)) return; const logPath = `/tmp/omp-colibri-${a1}.log`;
            if (!existsSync(logPath)) return notify(ctx, `colibri: no log yet at ${logPath}`, "warning");
            showView(ctx, `log: ${a1}`, readFileSync(logPath,"utf8").split("\n").filter(l => l.trim()).slice(-20)); return; }
          case "settings": {
            if (!a1) { return showSettingsWidget(ctx, null); }
            if (!a2) { return showSettingsWidget(ctx, a1); }
            if (rest.length === 0) { return showSettingsWidget(ctx, a1); }
            const m = requireReady(ctx, a1); if (!m) return;
            if (!["cpu", "ramLimit"].includes(a2)) return notify(ctx, `colibri: settings key must be cpu or ramLimit`, "error");
            const parsed = parseValue(a2, rest.join(" "));
            cfg.models ??= {}; cfg.models[m.id] ??= {}; (cfg.models[m.id] as any)[a2] = parsed; if (!Object.keys(cfg.models[m.id]).length) delete cfg.models[m.id]; persistCfg();
            notify(ctx, `colibri: ${m.id}.${a2} = ${JSON.stringify(parsed)}`);
            const port = ports[m.id]; const coli = coliPath(cfg);
            if (coli && port != null && (await probeModels(port,600)).includes(m.id)) {
              notify(ctx, `colibri: restarting ${m.id} to apply ${a2}...`);
              stopServerAsync(coli, port).then(() => ensureStarted(m.id, 180000)).then(ok => notify(sctx ?? ctx, ok ? `colibri: ${m.id} restarted` : `colibri: ${m.id} restart FAILED`, ok ? "info" : "error"));
            }
            register();
            return; }
          case "status": return await statusCmd(ctx);
          case "rescan": { reindex(); await allocate(); register(); notify(ctx, `colibri: ${ready.length} model(s) ready, ${raw.length} pending import`); const hint = convertHint(); if (hint) notify(ctx, `colibri: ${hint}`, "warning");
            if (cfg.autoImport !== false && raw.length > 0) { void importQueue(); notify(ctx, `colibri: importing ${raw.map(r => r.id).join(", ")}...`); } return; }
          case "start": { if (!a1) return usage(ctx); const targets = a1 === "all" ? ready.map(m => m.id) : [a1];
            for (const t of targets) if (!requireReady(ctx, t)) return;
            for (const t of targets) { notify(ctx, `colibri: starting ${t}...`); ensureStarted(t, 180000).then(ok => notify(sctx ?? ctx, ok ? `colibri: ${t} ready` : `colibri: ${t} FAILED - see /tmp/omp-colibri-${t}.log`, ok ? "info" : "error")); }
            return; }
          case "stop": { if (!a1) return usage(ctx); const coli = coliPath(cfg); if (!coli) return notify(ctx, `colibri: coli executable not found under ${cfg.colibriDir}`, "error");
            const targets = a1 === "all" ? ready.map(m => m.id) : [a1];
            for (const t of targets) { const m = requireReady(ctx, t); if (!m) return; const port = ports[t];
              if (port == null) { notify(ctx, `colibri: ${t} has no port assigned`, "warning"); continue; }
              const code = await stopServerAsync(coli, port); delete state.owned[t]; persist();
              notify(ctx, `colibri: stopped ${t} (port ${port}${code === 0 ? "" : `, exit ${code}`})`); } return; }
          case "set": {
            if (!a1 || !a2 || rest.length === 0) return usage(ctx);
            if ((GLOBAL_KEYS as readonly string[]).includes(a1)) {
              const parsed = parseValue(a1, rest.join(" ")); if (a1 === "colibriDir" || a1 === "modelsDir") {
                const p = parsed as string; if (!existsSync(p) || !statSync(p).isDirectory()) throw new Error(`${a1} is not a directory: ${p}`); }
              (cfg as any)[a1] = parsed; persistCfg();
              if (a1 === "colibriDir") { const bin = coliPath(cfg); try { help = bin ? await loadHelp(bin, helpCachePath) : null; } catch { help = null; } }
              if (a1 === "colibriDir" || a1 === "modelsDir" || a1 === "basePort") { reindex(); await allocate(); register(); }
              notify(ctx, `colibri: ${a1} = ${JSON.stringify(parsed)}`); return; }
            const m = requireReady(ctx, a1); if (!m) return; const parsed = parseValue(a2, rest.join(" "));
            if (a2 === "extraArgs" && help?.subs.serve) { const known = help.subs.serve.flags;
              const bad = (parsed as string[]).filter(a => a.startsWith("--") && !(a.slice(2).split("=")[0] in known));
              if (bad.length) throw new Error(`coli serve does not accept ${bad.join(", ")} - see /colibri help serve`); }
            cfg.models ??= {}; cfg.models[m.id] ??= {}; (cfg.models[m.id] as any)[a2] = parsed; if (!Object.keys(cfg.models[m.id]).length) delete cfg.models[m.id]; persistCfg();
            if (a2 === "port") { const old = ports[m.id]; const coli = coliPath(cfg); ports[m.id] = parsed as number; state.ports[m.id] = parsed as number; persist(); register();
              if (old != null && coli && old !== parsed) { notify(ctx, `colibri: moving ${m.id} from port ${old} to ${parsed}...`); stopServerAsync(coli, old).then(() => ensureStarted(m.id, 180000)).then(ok => notify(sctx ?? ctx, ok ? `colibri: ${m.id} on :${parsed}` : `colibri: ${m.id} FAILED on :${parsed}`, ok ? "info" : "error")); }
            } else { register(); }
            notify(ctx, `colibri: ${m.id}.${a2} = ${JSON.stringify(parsed)}`);
            if (SERVE_KEYS.includes(a2) && a2 !== "port") { const port = ports[m.id]; const coli = coliPath(cfg);
              if (coli && port != null && (await probeModels(port,600)).includes(m.id)) { notify(ctx, `colibri: restarting ${m.id} to apply ${a2}...`); stopServerAsync(coli, port).then(() => ensureStarted(m.id, 180000)).then(ok => notify(sctx ?? ctx, ok ? `colibri: ${m.id} restarted` : `colibri: ${m.id} restart FAILED`, ok ? "info" : "error")); }
            } if (a2 === "effort" && lastActiveId === m.id) { try { (pi as any).setThinkingLevel(parsed); } catch (_) {} } return; }
          case "unset": { if (!a1 || !a2) return usage(ctx); if ((GLOBAL_KEYS as readonly string[]).includes(a1)) return notify(ctx, `colibri: ${a1} is global - change it with /colibri set ${a1} <val>`, "warning");
            const m = requireReady(ctx, a1); if (!m) return; if (!cfg.models?.[m.id] || !(a2 in cfg.models[m.id])) return notify(ctx, `colibri: no override ${m.id}.${a2}`, "warning");
            delete (cfg.models[m.id] as any)[a2]; if (!Object.keys(cfg.models[m.id]).length) delete cfg.models[m.id]; persistCfg(); register();
            notify(ctx, `colibri: unset ${m.id}.${a2} (now ${JSON.stringify(modelCfg(m.id))})`); return; }
          default: return notify(ctx, `colibri: unknown subcommand "${cmd}" - try /colibri help`, "warning");
        }
      } catch (e) { notify(ctx, `colibri: ${e instanceof Error ? e.message : String(e)}`, "error"); }
    }
  });
}