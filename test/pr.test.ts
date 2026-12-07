import { afterEach, describe, expect, it, vi } from "vitest";
import { main } from "../src/cli.js";
import type { GateDeps } from "../src/client.js";
import { parsePrAnswer, requestFromEnvironment } from "../src/pr-protocol.js";

const UUIDS = [
  "11111111-1111-4111-8111-111111111111",
  "22222222-2222-4222-8222-222222222222",
  "33333333-3333-4333-8333-333333333333",
  "44444444-4444-4444-8444-444444444444",
];
const TOKEN = "eyJhbGciOiJSUzI1NiJ9.eyJzdWIiOiJ0ZXN0In0.c2lnbmF0dXJl";
const ENV = {
  BITBUCKET_WORKSPACE_UUID: `{${UUIDS[0]}}`,
  BITBUCKET_REPO_UUID: UUIDS[1],
  BITBUCKET_PIPELINE_UUID: UUIDS[2],
  BITBUCKET_STEP_UUID: UUIDS[3],
  BITBUCKET_PR_ID: "2",
  BITBUCKET_COMMIT: "a".repeat(40),
  BITBUCKET_STEP_OIDC_TOKEN: TOKEN,
};
const NOW = Date.parse("2026-12-07T18:00:00Z");
const REQUEST = requestFromEnvironment(ENV);
if (REQUEST === null) throw new Error("bad fixture");
function answer(overrides: Record<string, unknown> = {}) {
  return {
    schema_version: "bitbucket_pr_gate/1",
    provider: "bitbucket",
    action: "merge",
    environment: null,
    subject: REQUEST?.subject,
    pipeline: REQUEST?.pipeline,
    change_id: UUIDS[0],
    source_revision: 1,
    state: "final",
    result: "pass",
    verdict: "allow",
    reason: "decision_allow",
    decision_id: "decision-1",
    inputs_hash: `sha256:${"b".repeat(64)}`,
    answered_at: new Date(NOW).toISOString(),
    valid_until: new Date(NOW + 30_000).toISOString(),
    poll_after_seconds: null,
    execution_authorized: false,
    ...overrides,
  };
}
function waiting() {
  return answer({
    state: "waiting",
    result: "waiting",
    verdict: null,
    reason: "decision_pending",
    decision_id: null,
    inputs_hash: null,
    valid_until: null,
    poll_after_seconds: 2,
  });
}
type Reply = {
  status?: number;
  value?: unknown;
  text?: string;
  retryAfter?: string;
  stream?: ReadableStream<Uint8Array>;
};
function setup(replies: Reply[]) {
  let clock = NOW;
  const sent: { url: string; init: Parameters<GateDeps["fetch"]>[1] }[] = [];
  const stdout: string[] = [];
  const stderr: string[] = [];
  const sleeps: number[] = [];
  const deps: GateDeps = {
    now: () => clock,
    random: () => 0,
    sleep: async (ms) => {
      sleeps.push(ms);
      clock += ms;
    },
    fetch: async (url, init) => {
      sent.push({ url, init });
      const reply = replies.shift();
      if (!reply) throw new Error("unexpected request");
      return {
        status: reply.status ?? 200,
        headers: { get: (name) => (name === "Retry-After" ? (reply.retryAfter ?? null) : null) },
        ...(reply.stream ? { body: reply.stream } : {}),
        text: async () => reply.text ?? JSON.stringify(reply.value),
      };
    },
  };
  const run = (args: string[] = [], env: Record<string, string | undefined> = ENV) =>
    main(
      ["pr", ...args],
      env,
      { stdout: (s) => stdout.push(s), stderr: (s) => stderr.push(s), readFile: () => undefined },
      deps,
    );
  return { run, sent, stdout, stderr, sleeps, deps };
}
afterEach(() => vi.useRealTimers());

describe("Bitbucket PR command", () => {
  it("sends a normalized PR-only request with in-memory OIDC and no deployment authority", async () => {
    const r = setup([{ value: answer() }]);
    expect(await r.run(["--json"])).toBe(0);
    expect(r.sent).toHaveLength(1);
    const call = r.sent[0];
    expect(call?.url).toBe("https://control.zof.ai/v1/gate/pr-checks");
    expect(call?.init).toMatchObject({
      method: "POST",
      redirect: "error",
      headers: { Authorization: `Bearer ${TOKEN}` },
    });
    expect(JSON.parse(call?.init.body ?? "")).toEqual(REQUEST);
    expect(call?.init.headers["Idempotency-Key"]).toMatch(/^bitbucket-pr:[0-9a-f]{64}$/);
    expect([...r.stdout, ...r.stderr].join("\n")).not.toContain(TOKEN);
    expect(JSON.parse(r.stdout[0] ?? "null")).toMatchObject({
      action: "merge",
      environment: null,
      execution_authorized: false,
    });
  });

  it("polls identical POSTs and does not mint a GET lease", async () => {
    const evidence = answer({
      state: "waiting",
      result: "waiting",
      verdict: "require_evidence",
      reason: "decision_requires_evidence",
      poll_after_seconds: 2,
    });
    const r = setup([{ value: waiting() }, { value: evidence }, { value: answer() }]);
    expect(await r.run()).toBe(0);
    expect(r.sleeps).toEqual([2000, 2000]);
    expect(new Set(r.sent.map((x) => x.init.body)).size).toBe(1);
    expect(new Set(r.sent.map((x) => x.init.headers["Idempotency-Key"])).size).toBe(1);
    expect(
      r.sent.every(
        (x) => x.init.method === "POST" && x.init.headers.Authorization === `Bearer ${TOKEN}`,
      ),
    ).toBe(true);
  });

  it.each(["deny", "limit", "canary", "rollback", "remediate"])(
    "blocks %s without deploy observe override",
    async (verdict) => {
      const r = setup([{ value: answer({ result: "fail", verdict, reason: "decision_blocked" }) }]);
      expect(await r.run()).toBe(1);
    },
  );
  it("blocks a still-waiting result with no-wait and at the deadline", async () => {
    const r = setup([{ value: waiting() }]);
    expect(await r.run(["--no-wait"])).toBe(1);
    const timeout = setup([{ value: waiting() }, { value: waiting() }]);
    expect(await timeout.run(["--max-wait", "3"])).toBe(1);
    expect(timeout.sent).toHaveLength(2);
  });
  it("does not inherit a pass or observe mode after an invalid poll", async () => {
    const r = setup([{ value: waiting() }, { value: { ...answer(), enforcement: "observe" } }]);
    expect(await r.run()).toBe(3);
  });
  it.each([
    ["--environment", "production"],
    ["--break-glass", "reason"],
    ["--repo", "owner/name"],
    ["--commit", "a".repeat(40)],
    ["--max-wait", "0"],
    ["--max-wait", "301"],
    ["--api-url", "https://user:password@example.com"],
    ["--api-url", "http://evil.example"],
  ])("refuses invalid/deployment arguments before transport: %j", async (...args) => {
    const r = setup([]);
    expect(await r.run(args)).toBe(2);
    expect(r.sent).toHaveLength(0);
  });
  it.each(Object.keys(ENV))("requires %s before transport", async (key) => {
    const r = setup([]);
    expect(await r.run([], { ...ENV, [key]: undefined, ZOF_GATE_TOKEN: "zgt_fallback" })).toBe(2);
    expect(r.sent).toHaveLength(0);
  });
  it.each(["0", "02", "-1", "1e2", "9007199254740992"])("refuses PR identifier %s", async (pr) => {
    const r = setup([]);
    expect(await r.run([], { ...ENV, BITBUCKET_PR_ID: pr })).toBe(2);
  });
  it.each([
    { state: "waiting" },
    { verdict: "deny" },
    { reason: "decision_pending" },
    { decision_id: null },
    { inputs_hash: "bad" },
    { poll_after_seconds: 2 },
    { environment: "production" },
    { action: "deploy" },
    { execution_authorized: true },
    { schema_version: "gate.v1" },
    { extra: true },
    { source_revision: 0 },
    { valid_until: null },
    { valid_until: new Date(NOW).toISOString() },
    { answered_at: "2026-02-30T00:00:00Z" },
    { valid_until: "bad" },
    { change_id: "not-a-uuid" },
    { subject: { ...REQUEST.subject, commit_sha: "c".repeat(40) } },
    { pipeline: { ...REQUEST.pipeline, step_uuid: UUIDS[0] } },
  ])("refuses contradictory, malformed or foreign results: %j", async (delta) => {
    const r = setup([{ value: answer(delta) }]);
    expect(await r.run()).toBe(3);
  });
  it("checks freshness again after polling", async () => {
    const r = setup([
      { value: waiting() },
      { value: answer({ valid_until: new Date(NOW + 1000).toISOString() }) },
    ]);
    expect(await r.run()).toBe(3);
  });
  it.each([
    [401, "token_expired", 4],
    [403, "repo_not_selected", 4],
    [409, "idempotency_conflict", 2],
    [404, "commit_unknown", 1],
    [422, "invalid_body", 2],
    [413, "payload_too_large", 2],
  ])("maps finite HTTP refusal %s/%s", async (status, code, expected) => {
    const r = setup([
      { status: Number(status), value: { schema_version: "bitbucket_pr_gate_error/1", code } },
    ]);
    expect(await r.run()).toBe(expected);
  });
  it("retries a bounded rate limit with the same request", async () => {
    const r = setup([
      {
        status: 429,
        value: { schema_version: "bitbucket_pr_gate_error/1", code: "rate_limited" },
        retryAfter: "3",
      },
      { value: answer() },
    ]);
    expect(await r.run()).toBe(0);
    expect(r.sleeps).toEqual([3000]);
  });
  it("does not sleep past its budget for Retry-After", async () => {
    const r = setup([
      {
        status: 503,
        value: { schema_version: "bitbucket_pr_gate_error/1", code: "unavailable" },
        retryAfter: "99999",
      },
    ]);
    expect(await r.run()).toBe(3);
    expect(r.sleeps).toEqual([]);
  });
  it("refuses redirects and arbitrary error text without logging it", async () => {
    for (const reply of [
      { status: 302, text: TOKEN },
      {
        status: 401,
        value: { schema_version: "bitbucket_pr_gate_error/1", code: "unauthorized", detail: TOKEN },
      },
    ]) {
      const r = setup([reply]);
      expect(await r.run()).toBe(3);
      expect([...r.stdout, ...r.stderr].join()).not.toContain(TOKEN);
    }
  });
  it("bounds streamed response bytes and cancels excess", async () => {
    let canceled = false;
    const stream = new ReadableStream<Uint8Array>({
      start(controller) {
        controller.enqueue(new Uint8Array(16_385));
      },
      cancel() {
        canceled = true;
      },
    });
    const r = setup([{ stream }]);
    expect(await r.run()).toBe(3);
    expect(canceled).toBe(true);
  });
  it("bounds a stalled headers/body operation by the remaining request deadline", async () => {
    vi.useFakeTimers();
    const r = setup([]);
    let signal: AbortSignal | undefined;
    r.deps.fetch = async (_url, init) => {
      signal = init.signal;
      return new Promise(() => {});
    };
    const running = r.run(["--max-wait", "1"]);
    await vi.advanceTimersByTimeAsync(1001);
    expect(await running).toBe(3);
    expect(signal?.aborted).toBe(true);
  });
  it("keeps the timeout active while a response body stalls after headers", async () => {
    vi.useFakeTimers();
    const r = setup([]);
    let aborted = false;
    r.deps.fetch = async (_url, init) => ({
      status: 200,
      headers: { get: () => null },
      body: new ReadableStream<Uint8Array>({
        start(controller) {
          controller.enqueue(new TextEncoder().encode("{"));
          init.signal?.addEventListener(
            "abort",
            () => {
              aborted = true;
              controller.error(new Error("aborted"));
            },
            { once: true },
          );
        },
      }),
      text: async () => {
        throw new Error("stream must be used");
      },
    });
    const running = r.run(["--max-wait", "1"]);
    await vi.advanceTimersByTimeAsync(1001);
    expect(await running).toBe(3);
    expect(aborted).toBe(true);
  });
  it("validates leap dates and rejects JSON type coercions", () => {
    expect(parsePrAnswer(answer({ source_revision: "1" }), REQUEST, NOW)).toBeNull();
    expect(parsePrAnswer(answer({ answered_at: "2025-02-29T00:00:00Z" }), REQUEST, NOW)).toBeNull();
    expect(
      requestFromEnvironment({ ...ENV, BITBUCKET_WORKSPACE_UUID: `{${UUIDS[0]?.toUpperCase()}}` }),
    ).toEqual(REQUEST);
  });
});
