import { describe, expect, it } from "vitest";
import { bindingMatches, parseError } from "../src/answer.js";
import { detectCi } from "../src/ci/index.js";
import { main } from "../src/cli.js";
import { buildRequest } from "../src/request.js";
import { captureIo, fakeDeps, fixture, type Scripted, TOKEN } from "./helpers.js";

const OIDC = "eyJhbGciOiJSUzI1NiIsImtpZCI6ImsxIn0.eyJzdWIiOiJzdGVwIn0.c2lnbmF0dXJlLXZhbHVl";
const WORKSPACE = "{11111111-2222-4333-8444-555555555555}";
const REPOSITORY = "{aaaaaaaa-bbbb-4ccc-8ddd-eeeeeeeeeeee}";
const ENV = {
  BITBUCKET_BUILD_NUMBER: "12",
  BITBUCKET_WORKSPACE_UUID: WORKSPACE,
  BITBUCKET_REPO_UUID: REPOSITORY,
  BITBUCKET_REPO_FULL_NAME: "example-workspace/shop",
  BITBUCKET_PIPELINE_UUID: "{20000000-0000-4000-8000-000000000002}",
  BITBUCKET_STEP_UUID: "zof-gate-prod-eu",
  BITBUCKET_STEP_RUN_NUMBER: "1",
  BITBUCKET_COMMIT: "a".repeat(40),
  BITBUCKET_BRANCH: "main",
  BITBUCKET_PR_ID: "7",
  BITBUCKET_DEPLOYMENT_ENVIRONMENT: "prod-eu",
  BITBUCKET_STEP_OIDC_TOKEN: OIDC,
  ZOF_API_URL: "https://cp.example.com",
};
async function run(script: Scripted[], env: Record<string, string> = ENV, args: string[] = []) {
  const net = fakeDeps(script);
  const out = captureIo();
  const exit = await main(args, env, out.io, net.deps);
  return { exit, sent: net.sent, out };
}
const unauthorized = { status: 401, body: { code: "oidc_invalid", detail: "invalid" } };
describe("Bitbucket native request preparation", () => {
  it("uses the exact CP request fixture and step token, without a Zof token", async () => {
    const r = await run([unauthorized]);
    expect(r.exit).toBe(4);
    expect(r.sent).toHaveLength(1);
    expect(JSON.parse(r.sent[0]?.body ?? "{}")).toEqual(fixture("release-gate-request-bitbucket"));
    expect(r.sent[0]?.headers.Authorization).toBe(`Bearer ${OIDC}`);
  });
  it.each(["BITBUCKET_WORKSPACE_UUID", "BITBUCKET_REPO_UUID"])(
    "refuses malformed %s before sending",
    async (name) => {
      for (const value of [
        "",
        "slug",
        "{11111111-2222-4333-8444-555555555555",
        "11111111-2222-4333-8444-555555555555}",
      ]) {
        const r = await run([unauthorized], { ...ENV, [name]: value });
        expect(r.exit).toBe(2);
        expect(r.sent).toHaveLength(0);
      }
    },
  );
  it("keeps --repo on the existing GitHub token path", async () => {
    const r = await run([unauthorized], { ...ENV, ZOF_GATE_TOKEN: TOKEN }, [
      "--repo",
      "example-org/shop",
    ]);
    expect(r.sent[0]?.headers.Authorization).toBe(`Bearer ${TOKEN}`);
    expect(JSON.parse(r.sent[0]?.body ?? "{}")).not.toHaveProperty("bitbucket");
  });
  it("refuses ambiguous native tokens", async () => {
    const r = await run([unauthorized], { ...ENV, ZOF_ID_TOKEN: OIDC });
    expect(r.exit).toBe(2);
    expect(r.sent).toHaveLength(0);
  });
  it("refuses a token outside the Bitbucket runner", async () => {
    const r = await run([unauthorized], { ...ENV, BITBUCKET_BUILD_NUMBER: "" });
    expect(r.exit).toBe(2);
    expect(r.sent).toHaveLength(0);
  });
  it.each(["no.jwt", "secret-malformed-token"])("redacts malformed token %s", async (token) => {
    const r = await run([unauthorized], { ...ENV, BITBUCKET_STEP_OIDC_TOKEN: token });
    expect(r.exit).toBe(4);
    expect(r.sent).toHaveLength(0);
    expect(r.out.all()).not.toContain(token);
  });
  it("uses the actual step run number in the idempotency key", async () => {
    const r = await run([unauthorized], { ...ENV, BITBUCKET_STEP_RUN_NUMBER: "2" });
    expect(r.sent[0]?.headers["Idempotency-Key"]).toContain(":2:");
  });
  it.each(["0", "nan", "9007199254740992"])(
    "refuses invalid explicit step attempt %s",
    async (value) => {
      const r = await run([unauthorized], { ...ENV, BITBUCKET_STEP_RUN_NUMBER: value });
      expect(r.exit).toBe(2);
      expect(r.sent).toHaveLength(0);
    },
  );
  it("refuses malformed PR selectors rather than silently dropping them", async () => {
    const r = await run([unauthorized], { ...ENV, BITBUCKET_PR_ID: "not-a-pr" });
    expect(r.exit).toBe(2);
    expect(r.sent).toHaveLength(0);
  });
});
describe("Bitbucket unbound answers and caller refusals", () => {
  it.each([
    "release-gate-answer-pass",
    "release-gate-answer-pass-baseline",
    "release-gate-answer-fail-observe",
    "release-gate-answer-waiting",
  ])("never accepts unbound %s", async (name) => {
    const r = await run([{ status: 200, body: fixture(name) }]);
    expect(r.exit).toBe(3);
    expect(r.sent).toHaveLength(1);
  });
  it.each([
    ["bitbucket_oidc_audience_mismatch", 401, 4],
    ["bitbucket_oidc_token_reused", 401, 4],
    ["repo_not_selected", 404, 2],
    ["bitbucket_oidc_keys_pending", 503, 3],
    ["bitbucket_app_token_waiting", 503, 3],
  ] as const)("%s remains nonzero", async (code, status, exit) => {
    const r = await run([{ status, body: { code, detail: `refused ${OIDC}` } }], ENV, [
      "--max-wait",
      "1",
    ]);
    expect(r.exit).toBe(exit);
    expect(r.out.all()).not.toContain(OIDC);
    for (const sent of r.sent) expect(sent.headers.Authorization).toBe(`Bearer ${OIDC}`);
  });
});

const BINDING = {
  bitbucket: { workspace_uuid: WORKSPACE, repository_uuid: REPOSITORY },
  commit_sha: "a".repeat(40),
  environment: "prod-eu",
};
describe("Bitbucket refusal binding", () => {
  it("binds the exact subject, commit and environment and rejects mixed subjects", () => {
    const built = buildRequest({}, detectCi(ENV, { readFile: () => undefined }), "bitbucket");
    if (!built.ok) throw new Error(built.error);
    const parse = (binding: unknown) =>
      parseError({ code: "commit_unknown", detail: "unknown", binding })?.binding ?? null;
    expect(bindingMatches(parse(BINDING), built.request)).toBe(true);
    for (const binding of [
      { ...BINDING, repo: "example-org/shop" },
      { ...BINDING, gitlab: { base: "https://gitlab.example.com", project_id: 1 } },
      { ...BINDING, commit_sha: "b".repeat(40) },
      { ...BINDING, environment: "staging" },
      { ...BINDING, bitbucket: { ...BINDING.bitbucket, workspace_uuid: WORKSPACE.slice(1, -1) } },
      { ...BINDING, bitbucket: { ...BINDING.bitbucket, repository_uuid: WORKSPACE } },
    ])
      expect(bindingMatches(parse(binding), built.request)).toBe(false);
  });
  it("an observe refusal cannot turn this incomplete native mode into a pass", async () => {
    const r = await run([
      {
        status: 422,
        body: {
          code: "commit_unknown",
          detail: "unknown",
          enforcement: "observe",
          binding: BINDING,
        },
      },
    ]);
    expect(r.exit).toBe(1);
  });
});

it("labels the native subject as Bitbucket, never GitLab", async () => {
  const r = await run([unauthorized]);
  expect(r.out.all()).toContain(`Bitbucket repository ${REPOSITORY}`);
  expect(r.out.all()).not.toContain("GitLab project");
});
it.each([{ args: [] }, { args: ["--json"] }])(
  "redacts native tokens in transport/error output %j",
  async ({ args }) => {
    const r = await run(
      [{ status: 401, body: { code: "oidc_invalid", detail: `bad ${OIDC}` } }],
      ENV,
      args,
    );
    expect(r.exit).toBe(4);
    expect(r.out.all()).not.toContain(OIDC);
  },
);

// Actual producer fixtures describe shape; the transport is deliberately synthetic.
describe("reviewed Bitbucket answer identity", () => {
  it.each([
    { name: "release-gate-answer-pass-bitbucket", exit: 0 },
    { name: "release-gate-answer-fail-bitbucket", exit: 1 },
  ])("reads producer $name", async ({ name, exit }) => {
    const r = await run([{ status: 201, body: fixture(name) }]);
    expect(r.exit).toBe(exit);
    expect(r.sent).toHaveLength(1);
  });
  it("canonicalizes only the sent UUIDs and ignores display renames", async () => {
    const r = await run(
      [
        {
          status: 201,
          body: {
            ...fixture("release-gate-answer-pass-bitbucket"),
            repo: "renamed-workspace/new-display",
          },
        },
      ],
      {
        ...ENV,
        BITBUCKET_WORKSPACE_UUID: WORKSPACE.toUpperCase(),
        BITBUCKET_REPO_UUID: REPOSITORY.toUpperCase(),
      },
    );
    expect(r.exit).toBe(0);
  });
  it("retains a valid native observe verdict's ordinary mode", async () => {
    const r = await run([
      {
        status: 201,
        body: { ...fixture("release-gate-answer-fail-bitbucket"), enforcement: "observe" },
      },
    ]);
    expect(r.exit).toBe(0);
    expect(r.out.all()).toContain("observe");
  });
  it.each([
    { subject: null },
    {
      subject: {
        provider: "gitlab",
        base: "https://gitlab.example",
        project_id: 42,
        project_path: "same/display",
      },
    },
    { tenant_id: "github:org:1001" },
    { environment: "another-env" },
    { commit_sha: "b".repeat(40) },
    { authorization_id: null },
    { verdict: "deny" },
  ])("refuses an inconsistent or foreign native answer %j", async (change) => {
    const r = await run([
      { status: 201, body: { ...fixture("release-gate-answer-pass-bitbucket"), ...change } },
    ]);
    expect(r.exit).toBe(3);
  });
  it.each([
    { workspace_uuid: "99999999-2222-4333-8444-555555555555" },
    { repository_uuid: "99999999-bbbb-4ccc-8ddd-eeeeeeeeeeee" },
    { repository_uuid: REPOSITORY },
    { repository_uuid: REPOSITORY.slice(1, -1).toUpperCase() },
    { repository_uuid: `${REPOSITORY.slice(1, -1)}\n` },
    { project_id: 42 },
    { provider: "Bitbucket" },
  ])("never repairs a malformed or foreign successful subject %j", async (change) => {
    const answer = fixture("release-gate-answer-pass-bitbucket");
    const r = await run([
      {
        status: 201,
        body: { ...answer, subject: { ...(answer.subject as Record<string, unknown>), ...change } },
      },
    ]);
    expect(r.exit).toBe(3);
  });
});

it("keeps the native gate id bound while polling", async () => {
  const pass = fixture("release-gate-answer-pass-bitbucket");
  const waiting = {
    ...fixture("release-gate-answer-waiting"),
    subject: pass.subject,
    tenant_id: pass.tenant_id,
    repo: pass.repo,
  };
  const good = await run([
    { status: 202, body: waiting },
    { status: 200, body: pass },
  ]);
  expect(good.exit).toBe(0);
  expect(good.sent).toHaveLength(2);
  expect(good.sent[1]?.method).toBe("GET");
  const wrong = await run([
    { status: 202, body: waiting },
    {
      status: 200,
      body: {
        ...pass,
        gate_id: `gate_${"2".repeat(32)}`,
      },
    },
  ]);
  expect(wrong.exit).toBe(3);
  expect(wrong.sent).toHaveLength(2);
});

it("cannot use a native answer to authorize the GitHub mirror path", async () => {
  const r = await run(
    [{ status: 201, body: fixture("release-gate-answer-pass-bitbucket") }],
    { ...ENV, ZOF_GATE_TOKEN: TOKEN },
    ["--repo", "example-workspace/shop"],
  );
  expect(r.exit).toBe(3);
});

function nativeWatching() {
  const pass = fixture("release-gate-answer-pass-bitbucket");
  return {
    ...fixture("release-gate-answer-waiting"),
    subject: pass.subject,
    tenant_id: pass.tenant_id,
    repo: pass.repo,
    enforcement: "observe",
  };
}

describe("native Watching never relaxes a later invalid answer", () => {
  const pass = fixture("release-gate-answer-pass-bitbucket");
  const subject = pass.subject as Record<string, unknown>;
  it.each([
    { subject: { ...subject, repository_uuid: "99999999-bbbb-4ccc-8ddd-eeeeeeeeeeee" } },
    { tenant_id: "github:org:1001" },
    { gate_id: `gate_${"2".repeat(32)}` },
    { commit_sha: "b".repeat(40) },
    { environment: "another-env" },
    { subject: { ...subject, repository_uuid: REPOSITORY } },
    { subject: null },
    { authorization_id: null },
    { verdict: "deny" },
  ])("blocks invalid polled native answer %j", async (change) => {
    const result = await run([
      { status: 202, body: nativeWatching() },
      { status: 200, body: { ...pass, enforcement: "observe", ...change } },
    ]);
    expect(result.sent).toHaveLength(2);
    expect(result.exit).toBe(3);
  });
  it.each([
    { status: 200, raw: "not JSON" },
    { status: 202, body: pass },
    { status: 200, body: null },
  ])("blocks malformed/status-inconsistent polled response %j", async (reply) => {
    const result = await run([{ status: 202, body: nativeWatching() }, reply]);
    expect(result.sent).toHaveLength(2);
    expect(result.exit).toBe(3);
  });
  it.each(["pass", "fail"])("preserves matching observe %s after waiting", async (result) => {
    const answer = fixture(`release-gate-answer-${result}-bitbucket`);
    const response = await run([
      { status: 202, body: nativeWatching() },
      { status: 200, body: { ...answer, enforcement: "observe" } },
    ]);
    expect(response.exit).toBe(0);
    expect(response.sent).toHaveLength(2);
  });
  it("preserves the known-mode outage policy without treating it as a valid verdict", async () => {
    const response = await run([{ status: 202, body: nativeWatching() }, { throws: true }]);
    expect(response.exit).toBe(0);
    expect(response.out.all()).toContain("couldn't check this deploy");
  });
});
