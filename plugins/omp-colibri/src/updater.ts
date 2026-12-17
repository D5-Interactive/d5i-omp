import { execFile } from "node:child_process";

export interface UpdateStatus { state: "uptodate"|"behind"|"diverged"|"local-ahead"|"no-git"|"error"; local?: string; behind?: number; ahead?: number; detail?: string; }

function git(dir: string, args: string[], timeoutMs = 15000): Promise<{ code: number|null; out: string }> {
  return new Promise(resolve => execFile("git",["-C",dir,...args],{timeout:timeoutMs},(err,stdout,stderr) => resolve({ code: err && !stdout ? 1 : 0, out: (stdout||stderr||String(err||"")).trim() })));
}

export function shortSha(sha: string): string { return sha.slice(0,7); }

export async function checkUpdate(dir: string, remote = "origin", branch = "main"): Promise<UpdateStatus> {
  const head = await git(dir,["rev-parse","HEAD"]); if (head.code !== 0) return { state: "no-git", detail: head.out };
  const local = head.out.split("\n")[0]; const fetch = await git(dir,["fetch","--quiet",remote,branch]); if (fetch.code !== 0) return { state: "error", local, detail: fetch.out };
  const cnt = await git(dir,["rev-list","--left-right","--count","HEAD...FETCH_HEAD"]); if (cnt.code !== 0) return { state: "error", local, detail: cnt.out };
  const [ahead,behind] = cnt.out.split(/\s+/).map(n => parseInt(n,10)||0);
  if (!ahead && !behind) return { state: "uptodate", local }; if (!ahead) return { state: "behind", local, behind };
  if (!behind) return { state: "local-ahead", local, ahead }; return { state: "diverged", local, ahead, behind };
}

export async function pullUpdate(dir: string, remote = "origin", branch = "main"): Promise<{ ok: boolean; sha?: string; detail?: string }> {
  const pull = await git(dir,["pull","--ff-only","--quiet",remote,branch]); if (pull.code !== 0) return { ok: false, detail: pull.out };
  const head = await git(dir,["rev-parse","HEAD"]); if (head.code !== 0) return { ok: false, detail: head.out };
  return { ok: true, sha: head.out.split("\n")[0] };
}