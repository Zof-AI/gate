import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { hashes, IMAGE, render, renderAll } from "../scripts/render-component.mjs";
import { main } from "../src/cli.js";
import { ENVIRONMENT_PATTERN } from "../src/contract.js";
import { Exit } from "../src/exit.js";
import { VERSION } from "../src/version.js";
import { captureIo, fakeDeps, readContract } from "./helpers.js";

const read = (path: string) => readFileSync(new URL(`../${path}`, import.meta.url), "utf8");
const TEMPLATE = read("gitlab/templates/zof-gate.yml");
const [SPEC = "", JOB = ""] = TEMPLATE.split(/^---$/m);
const DIGEST = `sha256:${"0123456789abcdef".repeat(4)}`;

/** The spec's inputs as {name: {key: value}}, read from its fixed two-level layout. */
function inputs(): Record<string, Record<string, string>> {
  const out: Record<string, Record<string, string>> = {};
  let current: Record<string, string> | null = null;
  for (const line of SPEC.split("\n")) {
    const name = /^ {4}([a-z_]+):$/.exec(line);
    if (name?.[1] !== undefined) {
      current = {};
      out[name[1]] = current;
      continue;
    }
    const kv = /^ {6}([a-z_]+): (.*)$/.exec(line);
    if (current !== null && kv?.[1] !== undefined && kv[2] !== undefined) {
      current[kv[1]] = kv[2].replace(/^"(.*)"$|^'(.*)'$/, "$1$2");
    }
  }
  return out;
}
const INPUTS = inputs();
const rule = (name: string) => new RegExp(INPUTS[name]?.regex ?? "(?!)");

describe("the component's inputs", () => {
  it("are the documented six, and only environment is required", () => {
    expect(Object.keys(INPUTS)).toEqual([
      "environment",
      "stage",
      "job_prefix",
      "api_url",
      "max_wait",
      "image",
    ]);
    expect(Object.keys(INPUTS).filter((n) => INPUTS[n]?.default === undefined)).toEqual([
      "environment",
    ]);
  });

  it("environment is the Control Plane's name rule, as the client and the schema have it", () => {
    const schema = readContract("schemas/release_gate_request.v1.json") as {
      properties: { environment: { pattern: string } };
    };
    expect(INPUTS.environment?.regex).toBe(ENVIRONMENT_PATTERN.source);
    expect(INPUTS.environment?.regex).toBe(schema.properties.environment.pattern);
  });

  it("api_url is https with no trailing slash, so the ID token's audience is exact", () => {
    expect(rule("api_url").test(INPUTS.api_url?.default ?? "")).toBe(true);
    for (const bad of [
      "http://control.zof.ai",
      "https://control.zof.ai/",
      "https://a b",
      "https://",
      "",
    ]) {
      expect(rule("api_url").test(bad), bad).toBe(false);
    }
  });

  it("max_wait accepts exactly what the client accepts, 1 to 60 minutes", async () => {
    expect(rule("max_wait").test(INPUTS.max_wait?.default ?? "")).toBe(true);
    for (let m = 0; m <= 61; m += 1) {
      const out = captureIo();
      const exit = await main(
        ["--max-wait", String(m), "--environment", "x", "--repo", "o/r"],
        { ZOF_GATE_TOKEN: `zgt_${"A".repeat(43)}`, ZOF_API_URL: "https://cp.example.com" },
        out.io,
        fakeDeps([]).deps,
      );
      const clientAccepts = !out.all().includes("--max-wait must be");
      expect(rule("max_wait").test(String(m)), String(m)).toBe(clientAccepts);
      expect(exit).not.toBe(Exit.Pass);
    }
  });

  it("image must carry a digest, so the unrendered placeholder can never run", () => {
    expect(rule("image").test(INPUTS.image?.default ?? "")).toBe(false);
    expect(rule("image").test(`${IMAGE}:${VERSION}@${DIGEST}`)).toBe(true);
    expect(rule("image").test(`${IMAGE}:${VERSION}`)).toBe(false);
    expect(rule("image").test(`registry.example.com/mirror/gate@${DIGEST}`)).toBe(true);
  });
});

describe("the component's job", () => {
  it("authenticates with an ID token for the api_url audience and passes it to the client", () => {
    expect(JOB).toContain('"$[[ inputs.job_prefix ]]-$[[ inputs.environment ]]":');
    expect(JOB).toMatch(/id_tokens:\n {4}ZOF_ID_TOKEN:\n {6}aud: \$\[\[ inputs\.api_url \]\]\n/);
    expect(JOB).toContain(
      'zof-gate --environment "$[[ inputs.environment ]]" --api-url "$[[ inputs.api_url ]]" --max-wait "$[[ inputs.max_wait ]]"',
    );
    expect(JOB).not.toMatch(/ZOF_GATE_TOKEN|--repo/);
  });

  it("puts the environment into the token with prepare, and can't be skipped by a failure", () => {
    expect(JOB).toMatch(
      /environment:\n {4}name: \$\[\[ inputs\.environment \]\]\n {4}action: prepare\n/,
    );
    expect(JOB).toMatch(/^ {2}allow_failure: false$/m);
  });

  it("sets no rules, default, workflow or when, so the deploy job owns when it runs", () => {
    expect(JOB).not.toMatch(/^\s*(rules|default|workflow|when|include|only|except):/m);
    expect(TEMPLATE).not.toMatch(/^(default|workflow|include|variables|stages):/m);
    expect(JOB.match(/^\S.*:$/gm)).toHaveLength(1);
  });
});

describe("rendering a release", () => {
  it("pins the released image by digest and the README's version, leaving no placeholder", () => {
    const files = renderAll(VERSION, DIGEST);
    expect(Object.keys(files).sort()).toEqual([
      ".gitlab-ci.yml",
      "LICENSE",
      "README.md",
      "RELEASE_NOTES.md",
      "templates/zof-gate.yml",
    ]);
    expect(files["templates/zof-gate.yml"]).toContain(`default: ${IMAGE}:${VERSION}@${DIGEST}`);
    expect(files["README.md"]).toContain(`zof-ai/gate/zof-gate@${VERSION}`);
    for (const [path, text] of Object.entries(files)) {
      expect(text, path).not.toMatch(/__ZOF_GATE_[A-Z]+__/);
    }
    const { sha256, integrity } = hashes(files["templates/zof-gate.yml"] ?? "");
    expect(files["RELEASE_NOTES.md"]).toContain(sha256);
    expect(files["RELEASE_NOTES.md"]).toContain(`integrity: ${integrity}`);
  });

  it("is deterministic, so the notes' hash is the pushed template's", () => {
    expect(renderAll(VERSION, DIGEST)).toEqual(renderAll(VERSION, DIGEST));
    expect(hashes("abc")).toEqual({
      sha256: "ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad",
      integrity: "sha256-ungWv48Bz+pBQUDeXa4iI7ADYaOWF3qctBD/YfIAFa0=",
    });
  });

  it.each([
    ["1.2", DIGEST],
    ["v1.2.0", DIGEST],
    [VERSION, "sha256:abc"],
    [VERSION, `sha512:${"0".repeat(64)}`],
    [VERSION, ""],
  ])("refuses version %s with digest %s", (version, digest) => {
    expect(() => render("x", version, digest)).toThrow();
  });

  it("the component project's pipeline checks the component at its own commit", () => {
    const ci = read("gitlab/.gitlab-ci.yml");
    expect(ci).toContain("- component: $CI_SERVER_FQDN/$CI_PROJECT_PATH/zof-gate@$CI_COMMIT_SHA");
    // The check job is the gate job's name for its environment input; it is never run.
    expect(ci).toMatch(/environment: component-check\n/);
    expect(ci).toMatch(/^zof-gate-component-check:\n {2}rules:\n {4}- when: never$/m);
    expect(ci).toMatch(/image: \S+:v[0-9.]+@sha256:[0-9a-f]{64}/);
    expect(ci).toContain("if: $CI_COMMIT_TAG =~ /^[0-9]+\\.[0-9]+\\.[0-9]+$/");
  });
});
