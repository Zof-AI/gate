/** Producer-owned bitbucket_pr_gate/1; separate from deploy gate.v1. */
export interface PrRequest {
  schema_version: "bitbucket_pr_gate_request/1";
  provider: "bitbucket";
  subject: {
    workspace_uuid: string;
    repository_uuid: string;
    pull_request: number;
    commit_sha: string;
  };
  pipeline: { pipeline_uuid: string; step_uuid: string };
}

export interface PrAnswer {
  schema_version: "bitbucket_pr_gate/1";
  provider: "bitbucket";
  action: "merge";
  environment: null;
  subject: PrRequest["subject"];
  pipeline: PrRequest["pipeline"];
  change_id: string;
  source_revision: number;
  state: "waiting" | "final";
  result: "waiting" | "pass" | "fail";
  verdict: string | null;
  reason: string;
  decision_id: string | null;
  inputs_hash: string | null;
  answered_at: string;
  valid_until: string | null;
  poll_after_seconds: 2 | null;
  execution_authorized: false;
}

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;
const SHA = /^[0-9a-f]{40}$/;
const HASH = /^sha256:[0-9a-f]{64}$/;

export function normalizedUuid(value: string | undefined): string | null {
  if (value === undefined) return null;
  const bare = value.startsWith("{") && value.endsWith("}") ? value.slice(1, -1) : value;
  const normalized = bare.toLowerCase();
  return UUID.test(normalized) ? normalized : null;
}

export function exactObject(
  value: unknown,
  keys: readonly string[],
): value is Record<string, unknown> {
  return (
    value !== null &&
    typeof value === "object" &&
    !Array.isArray(value) &&
    Object.keys(value).length === keys.length &&
    keys.every((key) => Object.hasOwn(value, key))
  );
}

function positive(value: unknown): value is number {
  return typeof value === "number" && Number.isSafeInteger(value) && value > 0;
}

function timestamp(value: unknown): value is string {
  if (typeof value !== "string") return false;
  const m = /^(\d{4})-(\d{2})-(\d{2})T(\d{2}):(\d{2}):(\d{2})(?:\.\d+)?(?:Z|[+-]\d{2}:\d{2})$/.exec(
    value,
  );
  if (m === null || !Number.isFinite(Date.parse(value))) return false;
  const year = Number(m[1]);
  const month = Number(m[2]);
  const day = Number(m[3]);
  const leap = year % 4 === 0 && (year % 100 !== 0 || year % 400 === 0);
  const days = [31, leap ? 29 : 28, 31, 30, 31, 30, 31, 31, 30, 31, 30, 31];
  return (
    month >= 1 &&
    month <= 12 &&
    day >= 1 &&
    day <= (days[month - 1] ?? 0) &&
    Number(m[4]) <= 23 &&
    Number(m[5]) <= 59 &&
    Number(m[6]) <= 59
  );
}

export function requestFromEnvironment(env: Record<string, string | undefined>): PrRequest | null {
  const workspace = normalizedUuid(env.BITBUCKET_WORKSPACE_UUID);
  const repository = normalizedUuid(env.BITBUCKET_REPO_UUID);
  const pipeline = normalizedUuid(env.BITBUCKET_PIPELINE_UUID);
  const step = normalizedUuid(env.BITBUCKET_STEP_UUID);
  const pr = env.BITBUCKET_PR_ID ?? "";
  const commit = env.BITBUCKET_COMMIT ?? "";
  if (
    workspace === null ||
    repository === null ||
    pipeline === null ||
    step === null ||
    !/^[1-9]\d*$/.test(pr) ||
    !positive(Number(pr)) ||
    !SHA.test(commit)
  )
    return null;
  return {
    schema_version: "bitbucket_pr_gate_request/1",
    provider: "bitbucket",
    subject: {
      workspace_uuid: workspace,
      repository_uuid: repository,
      pull_request: Number(pr),
      commit_sha: commit,
    },
    pipeline: { pipeline_uuid: pipeline, step_uuid: step },
  };
}

const ANSWER_KEYS = [
  "schema_version",
  "provider",
  "action",
  "environment",
  "subject",
  "pipeline",
  "change_id",
  "source_revision",
  "state",
  "result",
  "verdict",
  "reason",
  "decision_id",
  "inputs_hash",
  "answered_at",
  "valid_until",
  "poll_after_seconds",
  "execution_authorized",
];

export function parsePrAnswer(value: unknown, request: PrRequest, now: number): PrAnswer | null {
  if (
    !exactObject(value, ANSWER_KEYS) ||
    value.schema_version !== "bitbucket_pr_gate/1" ||
    value.provider !== "bitbucket" ||
    value.action !== "merge" ||
    value.environment !== null ||
    value.execution_authorized !== false ||
    !positive(value.source_revision) ||
    typeof value.change_id !== "string" ||
    !UUID.test(value.change_id) ||
    !timestamp(value.answered_at) ||
    (value.valid_until !== null && !timestamp(value.valid_until))
  )
    return null;
  if (
    !exactObject(value.subject, Object.keys(request.subject)) ||
    !Object.entries(request.subject).every(
      ([key, item]) => (value.subject as Record<string, unknown>)[key] === item,
    ) ||
    !exactObject(value.pipeline, Object.keys(request.pipeline)) ||
    !Object.entries(request.pipeline).every(
      ([key, item]) => (value.pipeline as Record<string, unknown>)[key] === item,
    )
  )
    return null;
  const stored =
    typeof value.decision_id === "string" &&
    value.decision_id.length >= 1 &&
    value.decision_id.length <= 128 &&
    typeof value.inputs_hash === "string" &&
    HASH.test(value.inputs_hash);
  if (value.state === "final" && value.result === "pass") {
    if (
      !stored ||
      value.verdict !== "allow" ||
      value.reason !== "decision_allow" ||
      value.poll_after_seconds !== null ||
      typeof value.valid_until !== "string" ||
      Date.parse(value.valid_until) <= Date.parse(value.answered_at) ||
      Date.parse(value.valid_until) <= now
    )
      return null;
  } else if (
    value.state === "waiting" &&
    value.result === "waiting" &&
    value.poll_after_seconds === 2
  ) {
    if (value.verdict === null) {
      if (
        value.reason !== "decision_pending" ||
        value.decision_id !== null ||
        value.inputs_hash !== null ||
        value.valid_until !== null
      )
        return null;
    } else if (
      !stored ||
      !(
        (value.verdict === "require_evidence" && value.reason === "decision_requires_evidence") ||
        (value.verdict === "require_approval" && value.reason === "decision_requires_approval")
      )
    )
      return null;
  } else if (
    value.state === "final" &&
    value.result === "fail" &&
    value.poll_after_seconds === null
  ) {
    if (
      !stored ||
      value.reason !== "decision_blocked" ||
      typeof value.verdict !== "string" ||
      !["deny", "limit", "canary", "rollback", "remediate"].includes(value.verdict)
    )
      return null;
  } else return null;
  return value as unknown as PrAnswer;
}

const ERROR_CODES = new Set([
  "unauthorized",
  "token_expired",
  "gate_not_enabled",
  "company_unbound",
  "oidc_invalid",
  "oidc_issuer_mismatch",
  "bitbucket_oidc_audience_mismatch",
  "bitbucket_oidc_token_reused",
  "bitbucket_oidc_keys_pending",
  "source_disabled",
  "repo_not_selected",
  "claims_mismatch",
  "commit_unknown",
  "commit_ambiguous",
  "idempotency_conflict",
  "payload_too_large",
  "idempotency_key_required",
  "invalid_body",
  "rate_limited",
  "unavailable",
  "policy_lagging",
  "verification_unavailable",
]);

export function parsePrError(value: unknown): string | null {
  return exactObject(value, ["schema_version", "code"]) &&
    value.schema_version === "bitbucket_pr_gate_error/1" &&
    typeof value.code === "string" &&
    ERROR_CODES.has(value.code)
    ? value.code
    : null;
}
