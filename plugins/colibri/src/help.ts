import { spawn } from "node:child_process";
import { existsSync, readFileSync, statSync, writeFileSync } from "node:fs";
import { dirname } from "node:path";

export interface ColiFlag { name: string; short?: string; takesValue: boolean; metavar?: string; choices?: string[]; def?: string; description: string; }
export interface ColiSubHelp { flags: Record<string, ColiFlag>; positionals: Record<string, string>; }
export interface ColiHelp { key: string; commands: Record<string, string>; globals: Record<string, ColiFlag>; subs: Record<string, ColiSubHelp>; }

const CORE_SUBS = ["serve","stop","import","info"];

function flagDefaults(flags: Record<string, ColiFlag>): void {
  for (const f of Object.values(flags)) { const m = /\(defaults?:?\s+([^,)]+)/.exec(f.description); if (m) f.def = m[1].trim(); }
}

function parseFlagSection(lines: string[]): Record<string, ColiFlag> {
  const flags: Record<string, ColiFlag> = {}; let cur: ColiFlag | null = null;
  for (const line of lines) { if (/^\S/.test(line)) break;
    const m = /^ {2}(?:-([\w-]), )?--([\w-]+)(.*)$/.exec(line); if (m) {
      let takesValue = false; let metavar: string|undefined; let choices: string[]|undefined; let desc = "";
      const v = /^ (\{[^}]*\}|[A-Z][A-Z0-9_]*)(?: {2,}(.*))?$/.exec(m[3]);
      if (v) { if (v[1].startsWith("{")) { choices = v[1].slice(1,-1).split(","); takesValue = true; }
        else { metavar = v[1]; takesValue = true; } desc = v[2] ?? ""; }
      else { desc = m[3].replace(/^ {2,}/,""); }
      cur = { name: m[2], takesValue, description: desc, ...(m[1] ? { short: m[1] } : {}), ...(metavar ? { metavar } : {}), ...(choices ? { choices } : {}) };
      flags[cur.name] = cur;
    } else if (cur) { const c = /^ {16,}(\S.*)$/.exec(line); if (c) cur.description = (cur.description ? cur.description+" " : "") + c[1]; }
  } flagDefaults(flags); return flags;
}

export function parseHelpText(text: string): { commands: Record<string, string>; flags: Record<string, ColiFlag>; positionals: Record<string, string> } {
  const lines = text.split("\n"); const commands: Record<string, string> = {}; const positionals: Record<string, string> = {};
  let flags: Record<string, ColiFlag> = {}; let section = ""; let curCmd: string|null = null;
  for (let i = 0; i < lines.length; i++) {
    const line = lines[i]; const h = /^(positional arguments|options|optional arguments|commands|subcommands|named arguments):$/.exec(line);
    if (h) { section = h[1]; curCmd = null; continue; }
    if (section === "positional arguments") {
      const brace = /^ {2}\{([a-z0-9_,]+)\}$/.exec(line); if (brace) { for (const c of brace[1].split(",")) commands[c]=""; continue; }
      const entry = /^ {2}(\S+)(?: {2,}(.*))?$/.exec(line); if (entry) {
        const name = entry[1]; if (name in commands) { curCmd = name; if (entry[2]) commands[name]=entry[2]; }
        else if (/^[a-z][\w-]*$/.test(name)) positionals[name] = entry[2] ?? ""; continue;
      }
      const centry = /^ {4}(\S+)(?: {2,}(.*))?$/.exec(line); if (centry && centry[1] in commands) { curCmd = centry[1]; if (centry[2]) commands[curCmd]=centry[2]; continue; }
      const cont = curCmd ? /^ {20,}(\S.*)$/.exec(line) : null; if (cont && commands[curCmd!]) commands[curCmd!] += (commands[curCmd!] ? " " : "") + cont[1];
    } else if (section === "options" || section === "optional arguments") {
      if (!flags || !Object.keys(flags).length) flags = parseFlagSection(lines.slice(i)); i = lines.length;
    }
  } return { commands, flags, positionals };
}

function runHelp(coli: string, args: string[]): Promise<string> {
  return new Promise((resolve,reject) => { let out = ""; let done = false;
    try { const p = spawn(coli,[...args,"--help"],{cwd:dirname(coli)}); const finish = (fn: ()=>void) => { if (!done) { done=true; fn(); } };
      const t = setTimeout(() => { try { p.kill("SIGKILL"); } catch {} finish(() => reject(new Error(`coli ${args.join(" ")} --help timed out`))); }, 10000);
      p.stdout?.on("data", d => { out+=d; }); p.stderr?.on("data", d => { out+=d; });
      p.on("error", e => finish(() => reject(e))); p.on("exit", c => finish(() => c===0 ? resolve(out) : reject(new Error(out.slice(0,400)))));
    } catch (e) { reject(e); }
  });
}

function save(cachePath: string, help: ColiHelp): void { try { writeFileSync(cachePath, JSON.stringify(help)+"\n"); } catch { /* cache is best-effort */ } }

export async function loadHelp(coli: string, cachePath: string): Promise<ColiHelp> {
  let key = ""; try { const s = statSync(coli); key = `${s.mtimeMs}:${s.size}`; } catch (e) { throw new Error(`coli not found/statable at ${coli}: ${e instanceof Error ? e.message : e}`); }
  try { if (existsSync(cachePath)) { const c = JSON.parse(readFileSync(cachePath,"utf8")) as ColiHelp; if (c?.key===key && c.commands && c.subs) return c; } } catch { /* corrupt cache -> rebuild */ }
  const top = parseHelpText(await runHelp(coli,[])); const help: ColiHelp = { key, commands: top.commands, globals: top.flags, subs: {} };
  for (const cmd of CORE_SUBS.filter(c => c in top.commands)) {
    try { const sub = parseHelpText(await runHelp(coli,[cmd])); help.subs[cmd] = { flags: sub.flags, positionals: sub.positionals }; } catch { /* leave unparsed */ }
  } save(cachePath, help); return help;
}

export async function ensureSub(coli: string, cachePath: string, help: ColiHelp, cmd: string): Promise<ColiSubHelp | null> {
  if (help.subs[cmd]) return help.subs[cmd]; if (!(cmd in help.commands)) return null;
  try { const sub = parseHelpText(await runHelp(coli,[cmd])); help.subs[cmd] = { flags: sub.flags, positionals: sub.positionals }; save(cachePath, help); return help.subs[cmd]; }
  catch { return null; }
}

export function formatFlag(f: ColiFlag): string {
  const head = `--${f.name}${f.metavar ? ` ${f.metavar}` : ""}${f.choices ? ` {${f.choices.join(",")}}` : ""}`; const def = f.def ? ` (default ${f.def})` : "";
  return f.description ? `${head}${def}  ${f.description}` : head + def;
}