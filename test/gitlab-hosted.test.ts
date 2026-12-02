import Ajv2020 from "ajv/dist/2020.js";
import addFormats from "ajv-formats";
import { describe, expect, it } from "vitest";
import { detectCi } from "../src/ci/index.js";
import { main } from "../src/cli.js";
import { Exit } from "../src/exit.js";
import { redact } from "../src/redact.js";
import { buildRequest, requestBody } from "../src/request.js";
import { VERSION } from "../src/version.js";
import { captureIo, fakeDeps, fixture, readContract, type Scripted, TOKEN } from "./helpers.js";

// A fake ID token of the real shape (three base64url parts); never a real value.
const ID_TOKEN = "eyJhbGciOiJSUzI1NiIsImtpZCI6ImsxIn0.eyJzdWIiOiJwcm9qZWN0In0.c2lnbmF0dXJlLXZhbHVl";
const SHA = "a".repeat(40);

// release-gate-request-gitlab.v1.json's values, as a GitLab runner sets them.
const RUNNER = {
  CI: "true",
  GITLAB_CI: "true",
  CI_SERVER_URL: "https://gitlab.example.com",
  CI_PROJECT_ID: "42",
  CI_PROJECT_PATH: "example-group/sub/shop",
  CI_COMMIT_SHA: SHA,
  CI_COMMIT_REF_NAME: "main",
  CI_MERGE_REQUEST_IID: "7",
  CI_PIPELINE_ID: "123456",
  CI_JOB_ID: "9001",
  CI_JOB_NAME: "zof-gate-prod-eu",
  CI_JOB_URL: "https://gitlab.example.com/example-group/sub/shop/-/jobs/9001",
  CI_ENVIRONMENT_NAME: "prod-eu",
};
const ENV = { ...RUNNER, ZOF_ID_TOKEN: ID_TOKEN, ZOF_API_URL: "https://cp.example.com" };
const noFiles = { readFile: () => undefined };

const answer = (over: Record<string, unknown> = {}) => ({
  ...fixture("release-gate-answer-fail-observe-gitlab"),
  ...over,
});
const subject = (over: Record<string, unknown> = {}) => ({
  ...(fixture("release-gate-answer-fail-observe-gitlab").subject as Record<string, unknown>),
  ...over,
});
const enforced = (over: Record<string, unknown> = {}) =>
  answer({ enforcement: "enforce", ...over });

async function run(script: Scripted[], env: Record<string, string> = ENV, args: string[] = []) {
  const net = fakeDeps(script);
  const out = captureIo();
  const exit = await main(args, env, out.io, net.deps);
  return { exit, sent: net.sent, out };
}

function requestValidator() {
  const ajv = new Ajv2020.default({ strict: false, allErrors: true });
  addFormats.default(ajv);
  return ajv.compile(readContract("schemas/release_gate_request.v1.json") as object);
}

describe("GitLab-hosted mode: the request", () => {
  it("reads the project, server and merge request from the runner", () => {
    expect(detectCi(RUNNER, noFiles).gitlab).toEqual({
      base: "https://gitlab.example.com",
      projectId: 42,
      mergeRequestIid: 7,
    });
  });

  it("builds the CP-1 GitLab request fixture, valid by the schema", () => {
    const built = buildRequest({}, detectCi(RUNNER, noFiles), "gitlab");
    if (!built.ok) throw new Error(built.error);
    const body = JSON.parse(requestBody(built.request));
    expect(body).toEqual(fixture("release-gate-request-gitlab"));
    expect(requestValidator()(body)).toBe(true);
    expect(built.key).toBe("gitlab_ci:123456:9001:zof-gate-prod-eu:prod-eu");
  });

  it("sends CI_SERVER_URL exactly as the runner sets it", () => {
    for (const base of ["https://gitlab.example.com/", "https://Git.Example.com:8443/gitlab"]) {
      const ci = detectCi({ ...RUNNER, CI_SERVER_URL: base }, noFiles);
      const built = buildRequest({}, ci, "gitlab");
      if (!built.ok) throw new Error(built.error);
      expect(built.request.gitlab?.base).toBe(base);
      expect(requestValidator()(JSON.parse(requestBody(built.request)))).toBe(true);
    }
  });

  it("a branch pipeline sends no pull request; --pr still overrides", () => {
    const { CI_MERGE_REQUEST_IID: _, ...branch } = RUNNER;
    const built = buildRequest({}, detectCi(branch, noFiles), "gitlab");
    if (!built.ok) throw new Error(built.error);
    expect(built.request.pull_request).toBeNull();
    expect(JSON.parse(requestBody(built.request))).not.toHaveProperty("pull_request");
    const flagged = buildRequest({ pr: "9" }, detectCi(RUNNER, noFiles), "gitlab");
    if (!flagged.ok) throw new Error(flagged.error);
    expect(flagged.request.pull_request).toBe(9);
  });

  it.each([
    ["CI_SERVER_URL missing", { CI_SERVER_URL: "" }, "CI_SERVER_URL"],
    [
      "CI_SERVER_URL on plain http",
      { CI_SERVER_URL: "http://gitlab.example.com" },
      "CI_SERVER_URL",
    ],
    [
      "CI_SERVER_URL with a query",
      { CI_SERVER_URL: "https://g.example.com/?x=1" },
      "CI_SERVER_URL",
    ],
    ["CI_PROJECT_ID missing", { CI_PROJECT_ID: "" }, "CI_PROJECT_ID"],
    ["CI_PROJECT_ID not a number", { CI_PROJECT_ID: "shop" }, "CI_PROJECT_ID"],
    ["CI_PROJECT_ID zero", { CI_PROJECT_ID: "0" }, "CI_PROJECT_ID"],
  ])("%s is a usage error and sends nothing", async (_, over, named) => {
    const r = await run([], { ...ENV, ...over });
    expect(r.exit).toBe(Exit.Usage);
    expect(r.sent).toHaveLength(0);
    expect(r.out.all()).toContain(named);
  });
});

describe("GitLab-hosted mode: the caller", () => {
  it("sends the ID token as the bearer on every call, with no Zof token needed", async () => {
    const r = await run([
      {
        status: 202,
        body: enforced({
          state: "waiting",
          result: "waiting",
          failure: null,
          poll_after_seconds: 1,
          verdict: null,
        }),
      },
      { status: 200, body: enforced() },
    ]);
    expect(r.exit).toBe(Exit.Blocked);
    expect(r.sent.length).toBe(2);
    for (const s of r.sent) expect(s.headers.Authorization).toBe(`Bearer ${ID_TOKEN}`);
    expect(r.sent[0]?.headers["User-Agent"]).toBe(`zof-gate/${VERSION} (gitlab_ci)`);
    expect(JSON.parse(r.sent[0]?.body ?? "{}")).toEqual(fixture("release-gate-request-gitlab"));
  });

  it("prefers the ID token over a Zof token when no --repo is given", async () => {
    const r = await run([{ status: 200, body: enforced() }], { ...ENV, ZOF_GATE_TOKEN: TOKEN });
    expect(r.sent[0]?.headers.Authorization).toBe(`Bearer ${ID_TOKEN}`);
  });

  it("--repo keeps the GitHub-repo path with the Zof token, byte for byte", async () => {
    const r = await run(
      [{ status: 503, body: { code: "unavailable", detail: "x" } }],
      {
        ...ENV,
        ZOF_GATE_TOKEN: TOKEN,
      },
      ["--repo", "example-org/shop"],
    );
    const body = JSON.parse(r.sent[0]?.body ?? "{}");
    expect(r.sent[0]?.headers.Authorization).toBe(`Bearer ${TOKEN}`);
    expect(body.repo).toBe("example-org/shop");
    expect(body).not.toHaveProperty("gitlab");
    expect(body).not.toHaveProperty("pull_request");
  });

  it("--repo without a Zof token says so, even with an ID token", async () => {
    const r = await run([], ENV, ["--repo", "example-org/shop"]);
    expect(r.exit).toBe(Exit.Usage);
    expect(r.sent).toHaveLength(0);
    expect(r.out.all()).toContain("ZOF_GATE_TOKEN is not set.");
  });

  it.each(["not-a-jwt", "a.b", "a.b.c.d", `zgt_${"A".repeat(43)}`])(
    "an ID token that isn't a JWT (%s) is a token error and sends nothing",
    async (bad) => {
      const r = await run([], { ...ENV, ZOF_ID_TOKEN: bad });
      expect(r.exit).toBe(Exit.Token);
      expect(r.sent).toHaveLength(0);
      expect(r.out.all()).toContain("ZOF_ID_TOKEN is not a GitLab ID token");
      expect(r.out.all()).not.toContain(bad);
    },
  );

  it("an ID token outside GitLab CI is a usage error and sends nothing", async () => {
    const r = await run([], { ZOF_ID_TOKEN: ID_TOKEN }, [
      "--environment",
      "prod-eu",
      "--commit",
      SHA,
      "--run-id",
      "1",
    ]);
    expect(r.exit).toBe(Exit.Usage);
    expect(r.sent).toHaveLength(0);
    expect(r.out.all()).toContain("ZOF_ID_TOKEN works only in GitLab CI");
  });
});

describe("GitLab-hosted mode: the ID token never reaches the output", () => {
  it("redacts any JWT", () => {
    expect(redact(`token ${ID_TOKEN} end`)).toBe("token eyJ*** end");
    expect(redact("not.a.jwt")).toBe("not.a.jwt");
  });

  it("even when the server echoes it or a network error carries the header", async () => {
    const echoed = await run([
      { status: 401, body: { code: "oidc_invalid", detail: `bad token ${ID_TOKEN}` } },
    ]);
    expect(echoed.exit).toBe(Exit.Token);
    expect(echoed.out.all()).toContain("oidc_invalid: bad token");
    const failed = await run([{ throws: true }]);
    expect(failed.exit).toBe(Exit.Unavailable);
    for (const r of [echoed, failed]) {
      expect(r.out.all()).not.toContain(ID_TOKEN);
      expect(r.out.all()).not.toContain(ID_TOKEN.split(".")[2]);
    }
  });
});

describe("GitLab-hosted mode: the answer is bound on the project, not its path", () => {
  it("an observe fail for this project exits 0 and says Zof would block", async () => {
    const r = await run([{ status: 201, body: answer() }]);
    expect(r.exit).toBe(Exit.Pass);
    expect(r.out.all()).toContain(
      "Zof would block this deploy (observe mode). The deploy goes on.",
    );
  });

  it.each(["observe", "enforce"])(
    "a unit timeout keeps its reason and %s mode",
    async (enforcement) => {
      const r = await run([
        {
          status: 201,
          body: answer({
            enforcement,
            failure: { code: "unit_timeout", message: "The unit tests timed out." },
          }),
        },
      ]);
      expect(r.exit).toBe(enforcement === "observe" ? Exit.Pass : Exit.Blocked);
      expect(r.out.all()).toContain("The unit tests timed out.");
    },
  );

  it("a renamed project (a new path) still matches", async () => {
    const renamed = enforced({
      repo: "new-group/shop",
      subject: subject({ project_path: "new-group/shop" }),
    });
    expect((await run([{ status: 201, body: renamed }])).exit).toBe(Exit.Blocked);
  });

  it("the CP's canonical base matches what the runner sent", async () => {
    const env = { ...ENV, CI_SERVER_URL: "https://GitLab.Example.com:443/" };
    expect((await run([{ status: 201, body: enforced() }], env)).exit).toBe(Exit.Blocked);
  });

  it.each([
    ["no subject", { subject: null }],
    ["another project", { subject: subject({ project_id: 43 }) }],
    ["another server", { subject: subject({ base: "https://gitlab.other.example" }) }],
    ["another commit", { commit_sha: "b".repeat(40) }],
    ["another environment", { environment: "staging" }],
    ["a malformed subject", { subject: { provider: "gitlab", base: 1 } }],
  ])("an answer about %s is never taken: exit 3, and no mode from it", async (_, over) => {
    const r = await run([{ status: 201, body: answer(over) }]);
    expect(r.exit).toBe(Exit.Unavailable);
  });

  it("a GitHub request never takes an answer about a GitLab project", async () => {
    const net = fakeDeps([
      { status: 201, body: { ...fixture("release-gate-answer-pass"), subject: subject() } },
    ]);
    const out = captureIo();
    const exit = await main(
      ["--environment", "prod-eu", "--repo", "example-org/shop", "--commit", SHA, "--run-id", "1"],
      { ZOF_GATE_TOKEN: TOKEN, ZOF_API_URL: "https://cp.example.com" },
      out.io,
      net.deps,
    );
    expect(exit).toBe(Exit.Unavailable);
  });
});

describe("GitLab-hosted mode: refusals", () => {
  const BOUND = {
    gitlab: { base: "https://gitlab.example.com", project_id: 42 },
    commit_sha: SHA,
    environment: "prod-eu",
  };

  it("a deploy-level refusal bound to this project exits 0 in observe", async () => {
    const body = {
      code: "commit_unknown",
      detail: "No change.",
      enforcement: "observe",
      binding: BOUND,
    };
    const r = await run([{ status: 409, body }]);
    expect(r.exit).toBe(Exit.Pass);
    expect(r.out.all()).toContain(
      "Zof couldn't check this deploy (observe mode). The deploy goes on.",
    );
  });

  it.each([
    ["another project", { ...BOUND, gitlab: { ...BOUND.gitlab, project_id: 43 } }],
    [
      "a canonicalised base",
      { ...BOUND, gitlab: { ...BOUND.gitlab, base: "https://gitlab.example.com/" } },
    ],
    ["a repo", { repo: "example-group/shop", commit_sha: SHA, environment: "prod-eu" }],
    ["another commit", { ...BOUND, commit_sha: "b".repeat(40) }],
  ])("a refusal bound to %s names no mode and blocks", async (_, binding) => {
    const body = { code: "commit_unknown", detail: "x", enforcement: "observe", binding };
    expect((await run([{ status: 409, body }])).exit).toBe(Exit.Blocked);
  });

  it.each([
    [401, "oidc_invalid", Exit.Token],
    [401, "oidc_replayed", Exit.Token],
    [401, "oidc_issuer_mismatch", Exit.Token],
    [403, "source_disabled", Exit.Token],
    [404, "project_not_connected", Exit.Usage],
    [409, "project_ambiguous", Exit.Usage],
    [422, "claims_mismatch", Exit.Usage],
    [422, "ref_mismatch", Exit.Usage],
  ])("%i %s blocks with its exit, in observe and bound too", async (status, code, expected) => {
    const body = { code, detail: "x", enforcement: "observe", binding: BOUND };
    expect((await run([{ status, body }])).exit).toBe(expected);
  });
});
