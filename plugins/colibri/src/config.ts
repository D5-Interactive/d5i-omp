import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";

export interface ModelCfg {
  ram?: number; vram?: number; gpu?: string; ctx?: number;
  cpu?: number; ramLimit?: number; effort?: string; reasoning?: boolean; port?: number;
  name?: string; extraArgs?: string[];
}

export interface PluginCfg {
  colibriDir: string; modelsDir: string; basePort?: number;
  stopOnExit?: boolean; autoImport?: boolean; autoUpdate?: boolean;
  prewarm?: boolean; defaults?: ModelCfg; models?: Record<string, ModelCfg>;
}

export const EFFORTS = ["off","minimal","low","medium","high","xhigh","max","auto"];
export const SERVE_KEYS = ["ram","vram","ramLimit","gpu","ctx","cpu","port","extraArgs"];
export const GLOBAL_KEYS = ["colibriDir","modelsDir","basePort","stopOnExit","autoImport","autoUpdate","prewarm"] as const;

export function coliPath(cfg: PluginCfg): string | null {
  for (const p of [join(cfg.colibriDir,"c","coli"),join(cfg.colibriDir,"coli")]) if (existsSync(p)) return p;
  return null;
}

export function mergeModel(cfg: PluginCfg, id: string): ModelCfg {
  return {...(cfg.defaults??{}),...(cfg.models?.[id]??{})};
}

export function loadConfig(configPath: string): { cfg: PluginCfg; error: string | null } {
  try { if (!existsSync(configPath)) throw new Error(`config.json not found at ${configPath}`);
    return { cfg: JSON.parse(readFileSync(configPath,"utf8")), error: null }; }
  catch (e) { return { cfg: {colibriDir:"",modelsDir:""}, error: e instanceof Error ? e.message : String(e) }; }
}

export function saveConfig(configPath: string, cfg: PluginCfg): void {
  try { writeFileSync(configPath, JSON.stringify(cfg,null,2)+"\n"); }
  catch (e) { throw new Error(`cannot write ${configPath}: ${e instanceof Error ? e.message : e}`); }
}

export function parseValue(key: string, rawVal: string): unknown {
  if (["ram","ctx","port","basePort"].includes(key)) {
    const n = Number(rawVal);
    if (!Number.isInteger(n) || n <= 0 || (["port","basePort"].includes(key) && n > 65535)) throw new Error(`${key} must be a positive integer`);
    return n;
  }
  if (key === "colibriDir" || key === "modelsDir") {
    if (!rawVal.trim()) throw new Error(`${key} must be a non-empty path`);
    return rawVal.trim();
  }
  if (["stopOnExit","autoImport","autoUpdate","prewarm"].includes(key)) {
    if (!/^(true|false|yes|no|on|off)$/.test(rawVal)) throw new Error(`${key} must be true or false`);
    return /^(true|yes|on)$/.test(rawVal);
  }
  if (key === "vram") {
    const n = Number(rawVal); if (!Number.isInteger(n) || n < 0) throw new Error("vram must be an integer >= 0 (GB, 0=auto)");
    return n;
  }
  if (key === "ramLimit") {
    const n = Number(rawVal); if (!Number.isInteger(n) || n < 0) throw new Error("ramLimit must be an integer >= 0 (GB, 0=unlimited)");
    return n;
  }
  if (key === "cpu") {
    const n = Number(rawVal); if (!Number.isInteger(n) || n <= 0) throw new Error("cpu must be a positive integer (threads)");
    return n;
  }
  if (key === "gpu") {
    if (!/^(auto|none|\d+(,\d+)*)$/.test(rawVal)) throw new Error('gpu must be "auto", "none", or a device list like "0,1"');
    return rawVal;
  }
  if (key === "effort") { if (!EFFORTS.includes(rawVal)) throw new Error(`effort must be one of: ${EFFORTS.join(", ")}`); return rawVal; }
  if (key === "reasoning") { if (!/^(true|false|yes|no|on|off)$/.test(rawVal)) throw new Error("reasoning must be true or false"); return /^(true|yes|on)$/.test(rawVal); }
  if (key === "name") { if (!rawVal.trim()) throw new Error("name must be non-empty"); return rawVal.trim(); }
  if (key === "extraArgs") {
    try { const j = JSON.parse(rawVal); if (!Array.isArray(j) || j.some(x => typeof x !== "string")) throw new Error("not array"); return j; }
    catch { const parts = rawVal.trim().split(/\s+/).filter(Boolean); if (!parts.length) throw new Error('extraArgs must be a JSON array like \'["--temp","0.5"]\''); return parts; }
  }
  throw new Error(`unknown key "${key}" (model: ${[...SERVE_KEYS,"effort","reasoning","name"].join(", ")}; global: ${GLOBAL_KEYS.join(", ")})`);
}