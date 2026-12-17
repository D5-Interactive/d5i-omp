// Integration check for the /colibri command surface and server lifecycle,
// driving the real factory + handlers through a minimal ExtensionAPI shim.
// Run: node --experimental-strip-types test/cmd-check.ts   (cwd = repo root)
import { strict as assert } from "node:assert";
import { readFileSync, statSync } from "node:fs";
import main from "../src/main.ts";
import { coliPath } from "../src/config.ts";
import { startServer, stopServerAsync } from "../src/servers.ts";

const configPath = "./config.json";
const cfgBefore = readFileSync(configPath, "utf8");

const captured: string[] = [];
const appended: any[] = [];
const commands: Record<string, any> = {};
const hooks: Record<string, (e: any, ctx: any) => Promise<void>> = {};
let provider: any = null;
const pi: any = {
  on: (n: string, fn: any) => {
    hooks[n] = fn;
  },
  registerCommand: (n: string, d: any) => {
    commands[n] = d;
  },
  registerProvider: (_n: string, cfg: any) => {
    provider = cfg;
  },
  setThinkingLevel: () => {},
  appendEntry: (type: string, data?: any) => {
    appended.push({ type, data });
  },
};
const ctx = {
  ui: { notify: (m: string, t = "info") => captured.push(`[${t}] ${m}`) },
};
const all = () => captured.join("\n");
const viewLines = () => appended.map(e => [e.data?.title, ...(e.data?.lines || [])].join("\n")).join("\n");
const clear = () => { captured.length = 0; appended.length = 0; };

async function until(fn: () => Promise<boolean>, ms: number): Promise<boolean> {
  const end = Date.now() + ms;
  while (Date.now() < end) {
    if (await fn()) return true;
    await new Promise(r => setTimeout(r, 500));
  }
  return false;
}
const modelUp = (baseUrl: string, id: string) => async () => {
  try {
    const r = await fetch(`${baseUrl}/models`, { signal: AbortSignal.timeout(1500) });
    const j: any = await r.json();
    return (j?.data ?? []).some((m: any) => m.id === id);
  } catch {
    return false;
  }
};

// 1. factory: provider registered with all 6 models and truthful metadata
await main(pi);
assert.ok(provider, "provider registered in factory");
assert.equal(provider.models.length, 6, `6 models (got ${provider.models.length})`);
const lfm3 = provider.models.find((m: any) => m.id === "lfm3-omni-2b");
assert.ok(lfm3, "lfm3 registered");
assert.equal(lfm3.contextWindow, 16384, "lfm3 contextWindow from config");
assert.deepEqual(lfm3.input, ["text", "image"], "lfm3 is vision (mmproj)");
assert.equal(lfm3.reasoning, true);
assert.ok(/^http:\/\/127\.0\.0\.1:\d+\/v1$/.test(lfm3.baseUrl), `per-model baseUrl: ${lfm3.baseUrl}`);

// 2. session_start with prewarm:false - nothing heavy spawned
const qwenLog = "/tmp/omp-colibri-qwen4-35b-iq3.log";
const qwenMtime = (() => {
  try {
    return statSync(qwenLog).mtimeMs;
  } catch {
    return 0;
  }
})();
clear();
await hooks.session_start({}, ctx);
await new Promise(r => setTimeout(r, 1500));
const qwenAfter = (() => {
  try {
    return statSync(qwenLog).mtimeMs;
  } catch {
    return 0;
  }
})();
assert.equal(qwenAfter, qwenMtime, "prewarm=false: qwen4 server not spawned at session_start");

// 3. status - shows help index + per-model settings
clear();
await commands.colibri.handler("status", ctx);
assert.match(viewLines(), /coli help index: \d+ commands, serve \d+ flags/, "status shows help index");
assert.match(viewLines(), /lfm3-omni-2b: port=\d+.*down.*ram=2G.*ctx=16384/, "status shows lfm3 settings");

// 4. /colibri help (usage) lists indexed coli commands
clear();
await commands.colibri.handler("help", ctx);
assert.match(viewLines(), /coli commands \(\d+\): .*serve.*import/, "usage lists coli commands");
assert.match(viewLines(), /help \[coli-cmd\]/, "usage documents help subcommand");

// 5. /colibri help serve - parsed flag table
clear();
await commands.colibri.handler("help serve", ctx);
assert.match(viewLines(), /--ram RAM/, "serve help: --ram");
assert.match(viewLines(), /--policy \{quality,balanced,experimental-fast\}/, "serve help: choices");
assert.match(viewLines(), /\(default auto\)/, "serve help: default extracted");
assert.match(viewLines(), /--model-id MODEL_ID/, "serve help: hyphenated flag");

// 6. set validation via the registry: bogus extraArgs rejected
clear();
await commands.colibri.handler("set lfm3-omni-2b extraArgs --bogus-flag", ctx);
assert.match(all(), /does not accept --bogus-flag/, "bogus flag rejected");

// 7. set/unset round-trip persists and restores
clear();
await commands.colibri.handler('set lfm3-omni-2b extraArgs ["--temp","0.5"]', ctx);
assert.match(all(), /lfm3-omni-2b\.extraArgs/, "set accepted");
clear();
await commands.colibri.handler("unset lfm3-omni-2b extraArgs", ctx);
assert.match(all(), /unset lfm3-omni-2b\.extraArgs/, "unset accepted");

// 8. start lfm3 minimal profile, then session_shutdown stops it (stopOnExit)
clear();
await commands.colibri.handler("start lfm3-omni-2b", ctx);
const up = await until(modelUp(lfm3.baseUrl, "lfm3-omni-2b"), 90000);
assert.ok(up, "server became ready via /colibri start (<=90s)");
await new Promise(r => setTimeout(r, 1500));
assert.match(all(), /lfm3-omni-2b ready/, "start completion notified");

await hooks.session_shutdown({}, ctx);
const down = await until(async () => !(await modelUp(lfm3.baseUrl, "lfm3-omni-2b")()), 20000);
assert.ok(down, "session_shutdown stopped the server (stopOnExit)");

// 8b. ownership guard: omp fires session_shutdown on EVERY invocation (a bare
// `omp models` killed a running session's server) - a server this process did
// NOT start must survive a later shutdown.
const rawCfg: any = JSON.parse(readFileSync(configPath, "utf8"));
const coli = coliPath(rawCfg);
assert.ok(coli, "coli path resolved");
const extPort = Number(new URL(lfm3.baseUrl).port);
const extModel = { id: "lfm3-omni-2b", dir: `${rawCfg.modelsDir}/lfm3-omni-2b`, ready: true, mmproj: true };
assert.ok(startServer(coli!, extModel as any, { ram: 2, ctx: 16384 }, extPort, null), "external server spawned");
assert.ok(await until(modelUp(lfm3.baseUrl, "lfm3-omni-2b"), 60000), "external server up");
await hooks.session_shutdown({}, ctx); // startedByUs is now empty - must be a no-op
assert.ok(
  await until(modelUp(lfm3.baseUrl, "lfm3-omni-2b"), 3000),
  "server NOT started by this process survives shutdown",
);
await stopServerAsync(coli!, extPort);
assert.ok(
  await until(async () => !(await modelUp(lfm3.baseUrl, "lfm3-omni-2b")()), 20000),
  "external server cleaned up",
);
const st = JSON.parse(readFileSync("./state.json", "utf8"));
assert.ok(st.lastSessionStartAt && st.lastSessionShutdownAt, "session hook timestamps recorded in state.json");

// 9. config.json content unchanged after the set/unset round-trip
// (persist may re-canonicalize formatting, so compare parsed content)
assert.deepEqual(
  JSON.parse(readFileSync(configPath, "utf8")),
  JSON.parse(cfgBefore),
  "config.json content unchanged after set/unset",
);

console.log("cmd-check: all assertions passed");
