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
describe("Bitbucket fail-closed pending producer response contract", () => {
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
