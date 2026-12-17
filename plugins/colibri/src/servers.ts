import { spawn } from "node:child_process";
import { existsSync, readFileSync, writeFileSync, openSync } from "node:fs";
import { connect } from "node:net";
import { join, dirname } from "node:path";
import type { ColiFlag } from "./help.ts";
import type { PluginCfg, ModelCfg } from "./config.ts";
import type { IndexedModel } from "./index.ts";

export interface StateFile { ports: Record<string, number>; owned: Record<string, number>; lastSessionStartAt?: string; lastSessionShutdownAt?: string; }

export function loadState(statePath: string): StateFile {
  try { if (existsSync(statePath)) return { ports: {}, owned: {}, ...JSON.parse(readFileSync(statePath,"utf8")) }; }
  catch { /* fresh state */ } return { ports: {}, owned: {} };
}

export function saveState(statePath: string, state: StateFile): void {
  try { writeFileSync(statePath, JSON.stringify(state,null,2)+"\n"); } catch { /* non-fatal */ }
}

export async function probeModels(port: number, timeoutMs = 800): Promise<string[]> {
  if (!port || port <= 0) return [];
  try {
    const ac = new AbortController(); const t = setTimeout(() => ac.abort(), timeoutMs);
    const r = await fetch(`http://127.0.0.1:${port}/v1/models`, { signal: ac.signal }); clearTimeout(t);
    if (!r.ok) return []; const j: any = await r.json();
    return (j?.data ?? j?.models ?? []).map((m: any) => String(m?.id ?? m?.name ?? "")).filter(Boolean);
  } catch { return []; }
}

export interface Speed { tps: number | null; turns: number; }
export async function fetchSpeed(port: number, timeoutMs = 800): Promise<Speed | null> {
  if (!port || port <= 0) return null;
  try {
    const ac = new AbortController(); const t = setTimeout(() => ac.abort(), timeoutMs);
    const r = await fetch(`http://127.0.0.1:${port}/profile`, { signal: ac.signal }); clearTimeout(t);
    if (!r.ok) return null; const j: any = await r.json();
    const turns = Array.isArray(j?.turns) ? j.turns : []; if (!turns.length) return { tps: null, turns: 0 };
    const last = turns[turns.length-1]; const wall = Number(last?.wall_s)||0, toks = Number(last?.completion_tokens)||0;
    return { tps: wall > 0 && toks > 0 ? Math.round((toks/wall)*100)/100 : null, turns: turns.length };
  } catch { return null; }
}

export interface ModelState {
  id: string;
  status: "loading" | "ready" | "processing" | "thinking" | "idle" | "error";
  tps?: number;
  cpuPercent?: number;
  ramUsedGB?: number;
  vramUsedGB?: number;
  contextUsed?: number;
  contextTotal?: number;
}
export async function fetchModelState(port: number, modelId: string, timeoutMs = 800): Promise<ModelState | null> {
  if (!port || port <= 0) return null;
  try {
    const ac = new AbortController(); const t = setTimeout(() => ac.abort(), timeoutMs);
    const r = await fetch(`http://127.0.0.1:${port}/v1/models`, { signal: ac.signal }); clearTimeout(t);
    if (!r.ok) return null;
    const j: any = await r.json();
    const models = j?.data ?? j?.models ?? [];
    const m = models.find((x: any) => String(x?.id ?? x?.name ?? "") === modelId);
    if (!m) return { id: modelId, status: "idle" };
    const status = m.status ?? m.state ?? "ready";
    return {
      id: modelId,
      status: status === "loading" ? "loading" : status === "generating" ? "processing" : status === "thinking" ? "thinking" : "ready",
      cpuPercent: m.cpu_percent ?? m.cpuPercent,
      ramUsedGB: m.ram_used_gb ?? m.ramUsedGB,
      vramUsedGB: m.vram_used_gb ?? m.vramUsedGB,
      contextUsed: m.context_used ?? m.contextUsed,
      contextTotal: m.context_total ?? m.contextTotal ?? m.max_context_length,
    };
  } catch { return null; }
}

export function portOpen(port: number): Promise<boolean> {
  return new Promise(res => { if (!port || port <= 0) return res(false);
    const s = connect(port,"127.0.0.1"); const done = (v: boolean) => { s.destroy(); res(v); };
    s.setTimeout(400, () => done(false)); s.on("connect", () => done(true)); s.on("error", () => done(false));
  });
}

export async function waitReady(port: number, id: string, timeoutMs: number): Promise<boolean> {
  const end = Date.now() + timeoutMs;
  while (Date.now() < end) { if ((await probeModels(port,700)).includes(id)) return true; await new Promise(r => setTimeout(r,1000)); }
  return false;
}

export async function allocatePorts(cfg: PluginCfg, ready: IndexedModel[], state: StateFile, modelCfg: (id: string) => ModelCfg): Promise<Record<string, number>> {
  const base = cfg.basePort ?? 8790, span = 64; const next: Record<string, number> = {}; const used = new Set<number>();
  const unassigned: IndexedModel[] = []; for (const m of ready) {
    const forced = modelCfg(m.id).port; if (forced != null) { next[m.id] = forced; used.add(forced); } else unassigned.push(m);
  }
  for (let p = base; p < base + span && unassigned.length > 0; p++) {
    if (used.has(p)) continue; const ids = await probeModels(p,600);
    for (const id of ids) { const idx = unassigned.findIndex(m => m.id===id); if (idx>=0 && next[id]==null) { next[id]=p; used.add(p); unassigned.splice(idx,1); } }
  }
  for (const m of [...unassigned]) { const p = state.ports[m.id]; if (p && !used.has(p) && !(await portOpen(p))) { next[m.id]=p; used.add(p); unassigned.splice(unassigned.indexOf(m),1); } }
  for (const m of unassigned) { for (let p = base; p < base + span; p++) { if (used.has(p) || await portOpen(p)) continue; next[m.id]=p; used.add(p); break; } }
  state.ports = { ...next }; for (const id of Object.keys(state.owned)) if (next[id]==null) delete state.owned[id];
  return next;
}

export function startServer(coli: string, m: IndexedModel, mc: ModelCfg, port: number, serve?: Record<string, ColiFlag> | null): number | null {
  const args = ["serve","--model",m.dir,"--model-id",m.id,"--port",String(port)]; const skipped: string[] = [];
  const flag = (name: string, value?: string) => { if (serve && !serve[name]) { skipped.push(`--${name}`); return; } args.push(`--${name}`); if (value!==undefined) args.push(value); };
  if (mc.ram != null) flag("ram",String(mc.ram)); if (mc.vram != null) flag("vram",String(mc.vram));
  if (mc.gpu) flag("gpu",mc.gpu); if (mc.ctx != null) flag("ctx",String(mc.ctx));
  if (mc.cpu != null) args.push("--threads", String(mc.cpu));
  if (mc.ramLimit != null) args.push("--ram-limit", String(mc.ramLimit));
  args.push(...(mc.extraArgs ?? []));
  try {
    const logPath = `/tmp/omp-colibri-${m.id}.log`, note = skipped.length ? ` [skipped, not in coli serve --help: ${skipped.join(" ")}]` : "";
    writeFileSync(logPath, `\n=== ${new Date().toISOString()} start: ${coli} ${args.join(" ")}${note} ===\n`);
    const log = openSync(logPath,"a"); const child = spawn(coli,args,{cwd:dirname(coli),detached:true,stdio:["ignore",log,log]}); child.unref(); return child.pid ?? null;
  } catch { return null; }
}

export function stopServer(coli: string, port: number): void {
  try { const child = spawn(coli,["stop","--port",String(port)],{cwd:dirname(coli),stdio:"ignore",detached:true}); child.unref(); } catch { /* best effort */ }
}

export function stopServerAsync(coli: string, port: number, timeoutMs = 15000): Promise<number | null> {
  return new Promise(res => { let settled = false; const finish = (c: number|null) => { if (!settled) { settled=true; res(c); } };
    try { const p = spawn(coli,["stop","--port",String(port)],{cwd:dirname(coli),stdio:"ignore"}); const t = setTimeout(() => { try { p.kill("SIGKILL"); } catch {} finish(null); }, timeoutMs);
      p.on("error", () => { clearTimeout(t); finish(null); }); p.on("exit", c => { clearTimeout(t); finish(c); });
    } catch { finish(null); }
  });
}

export function runColi(coli: string, args: string[], timeoutMs: number): Promise<{ code: number|null; out: string }> {
  return new Promise((resolve,reject) => { let out = ""; let settled = false;
    try { const p = spawn(coli,args,{cwd:dirname(coli)}); p.stdout?.on("data", d => { out+=d; }); p.stderr?.on("data", d => { out+=d; });
      const t = setTimeout(() => { if (settled) return; settled=true; try { p.kill("SIGKILL"); } catch {} resolve({ code: null, out: out+"\n[timeout]" }); }, timeoutMs);
      p.on("error", e => { if (settled) return; settled=true; clearTimeout(t); reject(e); });
      p.on("exit", c => { if (settled) return; settled=true; clearTimeout(t); resolve({ code: c, out }); });
    } catch (e) { reject(e); }
  });
}