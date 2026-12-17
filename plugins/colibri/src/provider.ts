import type { ExtensionAPI } from "@oh-my-pi/pi-coding-agent";
import type { PluginCfg } from "./config.ts";
import type { IndexedModel } from "./index.ts";

export const PROVIDER = "colibri";

export function extractModel(m: any): { provider: string; id: string } | null {
  if (!m) return null;
  if (typeof m === "string") { const s = m.split(":")[0]; const i = s.indexOf("/"); return i>0 ? { provider: s.slice(0,i), id: s.slice(i+1) } : null; }
  if (typeof m !== "object") return null;
  const provider = typeof m.provider === "string" ? m.provider : null;
  let id: any = typeof m.id === "string" ? m.id : typeof m.modelId === "string" ? m.modelId : null;
  if (id == null && m.model != null) {
    const v = m.model; if (typeof v === "string") id = v;
    else if (typeof v === "object") { if (typeof v.provider === "string" && !provider) return extractModel(v);
      id = typeof v.id === "string" ? v.id : typeof v.modelId === "string" ? v.modelId : typeof v.name === "string" ? v.name : null; }
  }
  if (id == null && typeof m.name === "string") id = m.name;
  if (!provider || typeof id !== "string" || !id) return null;
  return { provider, id: id.split(":")[0] };
}

export function register(pi: ExtensionAPI, cfg: PluginCfg, ready: IndexedModel[], ports: Record<string, number>): void {
  const models: any[] = []; for (const m of ready) {
    const port = ports[m.id]; if (port == null) continue;
    const mc = { ...(cfg.defaults??{}), ...(cfg.models?.[m.id]??{}) }; const ctxWin = mc.ctx ?? m.contextLength;
    models.push({ id: m.id, name: mc.name ?? m.id, baseUrl: `http://127.0.0.1:${port}/v1`, ...(ctxWin ? { contextWindow: ctxWin } : {}), input: m.mmproj ? ["text","image"] : ["text"], reasoning: mc.reasoning !== false });
  }
  if (!models.length) return;
  try { (pi as any).registerProvider(PROVIDER, { baseUrl: `http://127.0.0.1:${cfg.basePort??8790}/v1`, apiKey: "omp-colibri", api: "openai-completions", models }); }
  catch (e) { console.error("[omp-colibri] registerProvider failed:", e); }
}