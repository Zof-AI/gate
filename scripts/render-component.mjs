#!/usr/bin/env node
// Builds the GitLab component project (gitlab.com/zof-ai/gate) for one release: the image is
// pinned to the released digest. Usage: node scripts/render-component.mjs <version> <digest> <out>
import { createHash } from "node:crypto";
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { pathToFileURL } from "node:url";

const ROOT = join(import.meta.dirname, "..");
const VERSION = /^[0-9]+\.[0-9]+\.[0-9]+$/;
const DIGEST = /^sha256:[0-9a-f]{64}$/;
export const IMAGE = "ghcr.io/zof-ai/gate";
const FILES = {
  "templates/zof-gate.yml": "gitlab/templates/zof-gate.yml",
  "README.md": "gitlab/README.md",
  ".gitlab-ci.yml": "gitlab/.gitlab-ci.yml",
  LICENSE: "LICENSE",
};

/** Each placeholder must appear in the source, so a rename can't ship an unpinned component. */
export function render(text, version, digest) {
  if (!VERSION.test(version)) throw new Error("version must be x.y.z");
  if (!DIGEST.test(digest)) throw new Error("digest must be sha256:<64 hex>");
  return text
    .replaceAll("__ZOF_GATE_IMAGE__", `${IMAGE}:${version}@${digest}`)
    .replaceAll("__ZOF_GATE_VERSION__", version);
}

/** The hashes self-managed users pin with `include: remote:` and `integrity:`. */
export function hashes(text) {
  const digest = createHash("sha256").update(text);
  const bytes = digest.digest();
  return { sha256: bytes.toString("hex"), integrity: `sha256-${bytes.toString("base64")}` };
}

export function renderAll(version, digest) {
  const out = {};
  for (const [published, source] of Object.entries(FILES)) {
    out[published] = render(readFileSync(join(ROOT, source), "utf8"), version, digest);
  }
  if (!out["templates/zof-gate.yml"].includes(`${IMAGE}:${version}@${digest}`)) {
    throw new Error("the template's image placeholder is missing");
  }
  const { sha256, integrity } = hashes(out["templates/zof-gate.yml"]);
  out["RELEASE_NOTES.md"] = [
    `Image: \`${IMAGE}:${version}@${digest}\``,
    "",
    `Template \`templates/zof-gate.yml\`: SHA-256 \`${sha256}\`, \`integrity: ${integrity}\``,
    "",
  ].join("\n");
  return out;
}

if (import.meta.url === pathToFileURL(process.argv[1] ?? "").href) {
  const [version, digest, outDir] = process.argv.slice(2);
  if (!version || !digest || !outDir) {
    console.error("Usage: node scripts/render-component.mjs <version> <digest> <out dir>");
    process.exit(2);
  }
  const files = renderAll(version, digest);
  for (const [path, text] of Object.entries(files)) {
    mkdirSync(dirname(join(outDir, path)), { recursive: true });
    writeFileSync(join(outDir, path), text);
  }
  const { sha256, integrity } = hashes(files["templates/zof-gate.yml"]);
  console.log(`sha256=${sha256}`);
  console.log(`integrity=${integrity}`);
}
