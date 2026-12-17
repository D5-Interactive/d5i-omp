import { existsSync, readdirSync, readFileSync, statSync } from "node:fs";
import { join, basename } from "node:path";

export interface IndexedModel {
  id: string; dir: string; gguf?: string; ready: boolean; contextLength?: number; mmproj: boolean; needsConvert?: boolean;
}

function readJson(p: string): any | null { try { return JSON.parse(readFileSync(p,"utf8")); } catch { return null; } }
function findGgufs(dir: string): string[] { try { return readdirSync(dir).filter(f => f.toLowerCase().endsWith(".gguf")).map(f => join(dir,f)); } catch { return []; } }
function contextOf(dir: string): number | undefined {
  const c = readJson(join(dir,"config.json")), g = readJson(join(dir,"gguf.json"));
  const v = c?.context_length ?? c?.max_position_embeddings ?? g?.context_length;
  return typeof v === "number" && v > 0 ? Math.floor(v) : undefined;
}

export function indexModels(modelsDir: string): { ready: IndexedModel[]; raw: IndexedModel[]; needsConvert: IndexedModel[] } {
  const ready: IndexedModel[] = [], raw: IndexedModel[] = [], needsConvert: IndexedModel[] = [];
  if (!modelsDir || !existsSync(modelsDir)) return { ready, raw, needsConvert };
  let entries: string[] = []; try { entries = readdirSync(modelsDir); } catch { return { ready, raw, needsConvert }; }
  for (const name of entries) {
    const dir = join(modelsDir, name);
    let isDir = false; try { isDir = statSync(dir).isDirectory(); } catch { continue; }
    if (!isDir) continue;
    let files: string[] = []; try { files = readdirSync(dir); } catch { continue; }
    const ggufs = files.filter(f => f.toLowerCase().endsWith(".gguf")).map(f => join(dir,f));
    const mmproj = ggufs.some(f => basename(f).toLowerCase().startsWith("mmproj"));
    const isContainer = existsSync(join(dir,"config.json")) && (existsSync(join(dir,"gguf.json")) || files.some(f => /_meta\.json$/.test(f)));
    if (isContainer) { ready.push({ id: name, dir, ready: true, contextLength: contextOf(dir), mmproj }); continue; }
    const main = ggufs.filter(f => !basename(f).toLowerCase().startsWith("mmproj"));
    if (main.length) { raw.push({ id: name, dir, gguf: main[0], ready: false, mmproj }); continue; }
    if (existsSync(join(dir,"config.json")) && files.some(f => f.toLowerCase().endsWith(".safetensors")))
      needsConvert.push({ id: name, dir, ready: false, mmproj: false });
  }
  for (const f of findGgufs(modelsDir)) {
    const base = basename(f); if (base.toLowerCase().startsWith("mmproj")) continue;
    const id = base.replace(/\.gguf$/i,""); if (ready.some(m => m.id===id) || raw.some(m => m.id===id)) continue;
    raw.push({ id, dir: join(modelsDir,id), gguf: f, ready: false, mmproj: false });
  }
  return { ready, raw, needsConvert };
}

export function verifiedModelDir(dir: string): boolean {
  return existsSync(join(dir,"config.json")) && existsSync(join(dir,"gguf.json")) && existsSync(join(dir,"tokenizer.json"));
}