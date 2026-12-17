// Self-check for src/help.ts - run: node --experimental-strip-types test/help-check.ts
import { strict as assert } from "node:assert";
import { rmSync } from "node:fs";
import { loadHelp, ensureSub, parseHelpText, formatFlag } from "../src/help.ts";

const COLI = "/mnt/models/Tools/colibri/c/coli";
const CACHE = "/tmp/omp-colibri-help-check.json";
rmSync(CACHE, { force: true });

// 1. eager index: commands + core subs
const h = await loadHelp(COLI, CACHE);
for (const c of ["serve", "stop", "import", "info", "convert", "status"])
  assert.ok(c in h.commands, `command ${c} indexed`);

// 2. serve flags: typed, choices, hyphenated names
const serve = h.subs.serve!;
assert.equal(serve.flags.ram.takesValue, true);
assert.equal(serve.flags.ram.metavar, "RAM");
assert.equal(serve.flags.ctx.metavar, "CTX");
assert.ok("model-id" in serve.flags, "hyphenated flag --model-id");
assert.ok("port" in serve.flags);
assert.deepEqual(serve.flags.policy.choices, ["quality", "balanced", "experimental-fast"]);
assert.equal(serve.flags.think.takesValue, false, "--think is a boolean");
assert.ok(serve.flags.vram.description.length > 0, "flag description captured");

// 3. defaults extracted from descriptions
const stop = h.subs.stop!;
assert.equal(stop.flags.port.def, "8000", `stop --port default (got ${stop.flags.port.def})`);
assert.equal(h.subs.serve!.flags.cap.def, "auto");

// 4. import positionals + out default
const imp = h.subs.import!;
assert.ok("gguf" in imp.positionals, "positional gguf");
assert.ok(imp.flags.out.def?.includes("next to the GGUF"), "out default text");

// 5. multiline description continuation joined
assert.ok(
  h.subs.serve!.flags["cors-origin"].description.includes("repeatable"),
  "wrapped description continuation",
);

// 6. cache hit returns identical content
const h2 = await loadHelp(COLI, CACHE);
assert.deepEqual(h2, h, "cache hit equals fresh index");

// 7. cache invalidation: wrong key forces reindex
const { writeFileSync, readFileSync } = await import("node:fs");
const raw = JSON.parse(readFileSync(CACHE, "utf8"));
raw.key = "0:0";
writeFileSync(CACHE, JSON.stringify(raw));
const h3 = await loadHelp(COLI, CACHE);
assert.deepEqual(h3.subs, h.subs, "stale cache rebuilt to same content");

// 8. lazy subcommand parse
const bench = await ensureSub(COLI, CACHE, h3, "bench");
assert.ok(bench && Object.keys(bench.flags).length > 0, "lazy sub help parsed");
assert.equal(await ensureSub(COLI, CACHE, h3, "nope"), null, "unknown sub -> null");

// 9. pure parser edge cases
const p = parseHelpText(
  ["usage: coli [-h]", "", "positional arguments:", "  x                   thing", "", "options:", "  -h, --help            show this help", "  --foo FOO", "  --bar {a,b}"].join("\n"),
);
assert.equal(p.flags.foo.takesValue, true);
assert.deepEqual(p.flags.bar.choices, ["a", "b"]);
assert.ok(formatFlag(p.flags.foo).includes("--foo FOO"));

console.log("help-check: all assertions passed");
