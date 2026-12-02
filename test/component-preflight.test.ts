import { spawnSync } from "node:child_process";
import { chmodSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { afterEach, describe, expect, it } from "vitest";

const dirs: string[] = [];
afterEach(() => {
  for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true });
});
function run(token: string, status: number, version = "1.2.0") {
  const dir = mkdtempSync(join(tmpdir(), "gate-preflight-"));
  dirs.push(dir);
  writeFileSync(
    join(dir, "git"),
    `#!/bin/sh
[ "$GIT_TERMINAL_PROMPT" = 0 ] || exit 88
[ "$GIT_CONFIG_COUNT" = 1 ] || exit 89
case "$*" in *ls-remote*refs/tags/1.2.0*) exit ${status};; *) exit 87;; esac
`,
  );
  chmodSync(join(dir, "git"), 0o755);
  return spawnSync("bash", [resolve("scripts/component-preflight.sh")], {
    encoding: "utf8",
    env: {
      ...process.env,
      PATH: `${dir}:${process.env.PATH}`,
      GITLAB_TOKEN: token,
      VERSION: version,
    },
  });
}
describe("GitLab publication prerequisites", () => {
  it("refuses a missing credential before any publication", () => {
    const result = run("", 2);
    expect(result.status).toBe(1);
    expect(result.stderr).toContain("GITLAB_COMPONENT_TOKEN is not set");
  });
  it.each([0, 1, 128])("refuses an existing tag or a Git transport failure (%s)", (status) => {
    const result = run("fixture-credential", status);
    expect(result.status).toBe(1);
    expect(result.stderr).toContain(status === 0 ? "already has tag" : "Could not check");
    expect(result.stderr).not.toContain("fixture-credential");
  });
  it("accepts only a successful query reporting no matching tag", () => {
    expect(run("fixture-credential", 2).status).toBe(0);
  });
  it("refuses a malformed version", () => {
    expect(run("fixture-credential", 2, "--upload-pack=unexpected").status).toBe(1);
  });
  it("gates both publishing jobs behind the protected prerequisite job", () => {
    const yaml = readFileSync(".github/workflows/release.yml", "utf8");
    for (const job of ["npm", "image"])
      expect(yaml).toContain(`  ${job}:\n    needs: [candidate, release-ready]`);
    const ready = yaml.split("  release-ready:")[1]?.split("\n  npm:")[0] ?? "";
    expect(ready).toContain("environment: release");
    expect(ready).toContain("if: inputs.publish && github.ref == 'refs/heads/main'");
    expect(ready).toContain("bash scripts/component-preflight.sh");
  });
  it("publishes the immutable version without an unauthorized protected-alias write", () => {
    const yaml = readFileSync(".github/workflows/release.yml", "utf8");
    const tagJob = yaml.split("\n  tag:")[1]?.split("\n  component:")[0] ?? "";
    const block = tagJob.match(/ {8}run: \|\n((?: {10}.*\n|\n)+)/)?.[1];
    expect(block).toBeDefined();
    const dir = mkdtempSync(join(tmpdir(), "gate-tag-"));
    dirs.push(dir);
    const calls = join(dir, "calls");
    writeFileSync(
      join(dir, "gh"),
      `#!/bin/sh\necho "$*" >> "$CALLS"\ncase "$*" in *PATCH*) echo 'protected v1 refuses this actor' >&2; exit 1;; esac\n`,
    );
    chmodSync(join(dir, "gh"), 0o755);
    const result = spawnSync("bash", ["-e", "-c", (block ?? "").replace(/^ {10}/gm, "")], {
      encoding: "utf8",
      env: {
        ...process.env,
        PATH: `${dir}:${process.env.PATH}`,
        CALLS: calls,
        VERSION: "1.2.0",
        SHA: "a".repeat(40),
        GITHUB_REPOSITORY: "Zof-AI/gate",
      },
    });
    expect(result.status, result.stderr).toBe(0);
    const invoked = readFileSync(calls, "utf8");
    expect(invoked).toContain("ref=refs/tags/v1.2.0");
    expect(invoked).not.toContain("PATCH");
  });
});
