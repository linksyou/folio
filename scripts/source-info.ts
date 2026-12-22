import { execFileSync } from "node:child_process";
import { existsSync } from "node:fs";

/** An unpacked source archive has no revision, even if extracted inside another repository. */
export function sourceInfo() {
  if (!existsSync(".git")) return { commit: null, dirty: null };
  return {
    commit: execFileSync("git", ["rev-parse", "HEAD"], { encoding: "utf8" }).trim(),
    dirty: !!execFileSync("git", ["status", "--porcelain"], { encoding: "utf8" }).trim(),
  };
}
