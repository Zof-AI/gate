// The gate.v1 vocabulary this client was built against (Control Plane docs/openapi/gate.v1.json).
// test/contract.test.ts fails when these drift from the copied schemas in fixtures/gate.v1.

export const SCHEMA_VERSION = 1;
export const CONTRACT = "gate.v1";
export const CONTRACT_REVISION = "1.9";

export const PROVIDERS = [
  "github_actions",
  "gitlab_ci",
  "bitbucket",
  "azure_pipelines",
  "jenkins",
  "circleci",
  "other",
] as const;
export type Provider = (typeof PROVIDERS)[number];

export const GATE_STATES = ["waiting", "final"] as const;
export type GateState = (typeof GATE_STATES)[number];

export const GATE_RESULTS = ["waiting", "pass", "fail"] as const;
export type GateResult = (typeof GATE_RESULTS)[number];

export const BASES = ["decision", "baseline", "break_glass"] as const;
export type Basis = (typeof BASES)[number];

// The company's gate mode (gate.v1 1.4). `observe`: Zof says what it would decide; the job passes.
export const ENFORCEMENTS = ["observe", "enforce"] as const;
export type Enforcement = (typeof ENFORCEMENTS)[number];

export const FAILURE_CODES = [
  "denied",
  "not_waitable",
  "evidence_timeout",
  "approval_timeout",
  "decision_timeout",
  "change_closed",
  "repo_inactive",
  "stale_decision",
  "action_expired",
  "action_already_used",
  "authorization_invalid",
  "gate_expired",
  "ref_not_protected",
  "unit_timeout",
] as const;

export const ERROR_CODES = [
  "unauthorized",
  "token_expired",
  "insufficient_scope",
  "gate_not_enabled",
  "company_unbound",
  "environment_not_allowed",
  "break_glass_not_allowed",
  "repo_not_found",
  "not_found",
  "commit_unknown",
  "commit_ambiguous",
  "idempotency_conflict",
  "payload_too_large",
  "idempotency_key_required",
  "invalid_body",
  "unknown_environment",
  "rate_limited",
  "unavailable",
  "policy_lagging",
  "verification_unavailable",
  "oidc_invalid",
  "oidc_replayed",
  "oidc_issuer_mismatch",
  "source_disabled",
  "project_not_connected",
  "project_ambiguous",
  "claims_mismatch",
  "ref_mismatch",
  "bitbucket_oidc_audience_mismatch",
  "bitbucket_oidc_token_reused",
  "bitbucket_oidc_keys_pending",
  "bitbucket_app_token_waiting",
  "repo_not_selected",
] as const;
export type ErrorCode = (typeof ERROR_CODES)[number];

// Answered before the token's company, and so its mode, is known: these never read as observed.
export const TOKEN_ERROR_CODES: readonly ErrorCode[] = [
  "unauthorized",
  "token_expired",
  "insufficient_scope",
  "gate_not_enabled",
  "company_unbound",
];

// gate.v1 1.5: "Zof doesn't know this deploy". Bound to this request, it names the mode.
export const DEPLOY_REFUSAL_CODES: readonly string[] = [
  "repo_not_found",
  "commit_unknown",
  "commit_ambiguous",
  "unknown_environment",
];
// Zof can't answer right now; bound to this request, it names the mode too.
export const UNAVAILABLE_REFUSAL_CODES: readonly string[] = [
  "rate_limited",
  "unavailable",
  "policy_lagging",
  "verification_unavailable",
];

export const REPO_PATTERN = /^[A-Za-z0-9-]{1,39}\/[A-Za-z0-9._-]{1,100}$/;
// The request's gitlab.base (gate.v1 1.5): CI_SERVER_URL as the runner sets it.
export const GITLAB_BASE_PATTERN =
  /^https:\/\/[A-Za-z0-9.-]+(?::[0-9]{1,5})?(?:\/[A-Za-z0-9._~-]+)*\/?$/;
export const GITLAB_BASE_MAX = 255;
export const COMMIT_PATTERN = /^[0-9a-f]{40}$/;
export const ENVIRONMENT_PATTERN = /^[a-z][a-z0-9-]{0,62}$/;
export const PRINTABLE_PATTERN = /^[\x21-\x7e]+$/;
export const GATE_ID_PATTERN = /^gate_[0-9a-f]{32}$/;
export const RUN_URL_PATTERN = /^https:\/\/[\x21-\x7e]+$/;
export const IDEMPOTENCY_KEY_MAX = 200;
export const RUN_ID_MAX = 128;
export const JOB_MAX = 100;
export const REF_MAX = 255;
export const RUN_URL_MAX = 2048;
export const BREAK_GLASS_REASON_MAX = 500;
export const LONG_POLL_MAX_SECONDS = 20;

export interface GatePipeline {
  provider: Provider;
  run_id: string;
  run_attempt: number;
  job: string;
  run_url: string | null;
}

export const BITBUCKET_UUID_PATTERN =
  /^(\{[0-9A-Fa-f]{8}-[0-9A-Fa-f]{4}-[0-9A-Fa-f]{4}-[0-9A-Fa-f]{4}-[0-9A-Fa-f]{12}\}|[0-9A-Fa-f]{8}-[0-9A-Fa-f]{4}-[0-9A-Fa-f]{4}-[0-9A-Fa-f]{4}-[0-9A-Fa-f]{12})$/;

export interface BitbucketRepository {
  workspace_uuid: string;
  repository_uuid: string;
}

export interface GitlabProject {
  base: string;
  project_id: number;
}

/** Exactly one of the GitHub, GitLab or Bitbucket repository subjects is set. */
export interface GateRequest {
  schema_version: typeof SCHEMA_VERSION;
  repo: string | null;
  gitlab: GitlabProject | null;
  bitbucket?: BitbucketRepository | null;
  commit_sha: string;
  ref: string | null;
  pull_request: number | null;
  environment: string;
  pipeline: GatePipeline;
  break_glass_reason: string | null;
}

export interface GateReason {
  code: string;
  requirement_key: string | null;
  message: string;
  remedy: string | null;
}

export interface GateFailure {
  code: string;
  message: string;
}

export interface GateAnswer {
  schema_version: typeof SCHEMA_VERSION;
  kind: "gate_check";
  gate_id: string;
  tenant_id: string;
  change_id: string | null;
  correlation_id: string;
  repo: string;
  commit_sha: string;
  environment: string;
  policy_environment: string;
  /** Stable native provider identity; null on a GitHub answer. */
  subject: GateSubject | BitbucketGateSubject | null;
  /** Absent from a Control Plane before 1.4, and then read as `enforce`. */
  enforcement: Enforcement;
  state: GateState;
  result: GateResult;
  basis: Basis | null;
  verdict: string | null;
  waiting_for: string | null;
  reasons: GateReason[];
  reasons_total: number;
  failure: GateFailure | null;
  decision_id: string | null;
  inputs_hash: string | null;
  authorization_id: string | null;
  console_url: string | null;
  approve_url: string | null;
  wait_until: string;
  poll_after_seconds: number | null;
  answered_at: string;
}

export interface GateSubject {
  provider: "gitlab";
  base: string;
  project_id: number;
  project_path: string;
  mr_iid: number | null;
}

export interface BitbucketGateSubject {
  provider: "bitbucket";
  workspace_uuid: string;
  repository_uuid: string;
}

/** The request a refusal answers, echoed as sent (gate.v1 1.5); a guard against mix-ups. */
export interface GateBinding {
  repo: string | null;
  gitlab: GitlabProject | null;
  bitbucket?: BitbucketRepository | null;
  commit_sha: string;
  environment: string;
}

export interface GateError {
  code: string;
  detail: string;
  /** Set once the token's company is known (gate.v1 1.4); null otherwise. */
  enforcement: Enforcement | null;
  /** Set with `enforcement` on a deploy-level or unavailable refusal (gate.v1 1.5). */
  binding: GateBinding | null;
}
