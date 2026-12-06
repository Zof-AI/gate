import {
  BASES,
  type Basis,
  BITBUCKET_UUID_PATTERN,
  type Enforcement,
  GATE_ID_PATTERN,
  GATE_RESULTS,
  GATE_STATES,
  type GateAnswer,
  type GateBinding,
  type GateError,
  type GateFailure,
  type GateReason,
  type GateRequest,
  type GateResult,
  type GateState,
  GITLAB_BASE_PATTERN,
  SCHEMA_VERSION,
} from "./contract.js";

export type Parsed<T> = { ok: true; value: T } | { ok: false; error: string };

type Json = Record<string, unknown>;

class Invalid extends Error {}

function isObject(value: unknown): value is Json {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function str(obj: Json, key: string): string {
  const v = obj[key];
  if (typeof v !== "string") throw new Invalid(`${key} is not a string`);
  return v;
}

function strOrNull(obj: Json, key: string): string | null {
  if (!(key in obj)) throw new Invalid(`${key} is missing`);
  const v = obj[key];
  if (v === null) return null;
  if (typeof v !== "string") throw new Invalid(`${key} is not a string or null`);
  return v;
}

function oneOf<T extends string>(obj: Json, key: string, allowed: readonly T[]): T {
  const v = str(obj, key);
  if (!(allowed as readonly string[]).includes(v)) throw new Invalid(`${key} is not recognised`);
  return v as T;
}

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

function uuidOrNull(obj: Json, key: string): string | null {
  const v = strOrNull(obj, key);
  if (v !== null && !UUID.test(v)) throw new Invalid(`${key} is not a UUID`);
  return v;
}

function date(obj: Json, key: string): string {
  const v = str(obj, key);
  if (Number.isNaN(Date.parse(v))) throw new Invalid(`${key} is not a date-time`);
  return v;
}

function reason(value: unknown): GateReason {
  if (!isObject(value)) throw new Invalid("a reason is not an object");
  return {
    code: str(value, "code"),
    requirement_key: strOrNull(value, "requirement_key"),
    message: str(value, "message"),
    // Display only: a remedy added in a later contract revision must not become an outage.
    remedy: strOrNull(value, "remedy"),
  };
}

function failure(obj: Json): GateFailure | null {
  if (!("failure" in obj)) throw new Invalid("failure is missing");
  const value = obj.failure;
  if (value === null) return null;
  if (!isObject(value)) throw new Invalid("failure is not an object");
  return { code: str(value, "code"), message: str(value, "message") };
}

// Only an exact `observe` relaxes the exit; anything else, or nothing, is the blocking gate.
function enforcementOf(value: unknown): Enforcement {
  return value === "observe" ? "observe" : "enforce";
}

function canonicalSubjectUuid(value: unknown): value is string {
  return (
    typeof value === "string" &&
    value.length === 36 &&
    /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/.test(value)
  );
}

function canonicalRequestUuid(value: string): string | null {
  if (!BITBUCKET_UUID_PATTERN.test(value)) return null;
  const bare = value.startsWith("{") ? value.slice(1, -1) : value;
  return bare.length === 36 ? bare.toLowerCase() : null;
}

// Native successful subjects are canonical on the wire; only the request may use braces/case.
function subjectOf(raw: unknown): GateAnswer["subject"] {
  if (!isObject(raw)) return null;
  if (raw.provider === "bitbucket") {
    const { workspace_uuid, repository_uuid } = raw;
    if (
      Object.keys(raw).length !== 3 ||
      !canonicalSubjectUuid(workspace_uuid) ||
      !canonicalSubjectUuid(repository_uuid)
    ) {
      throw new Invalid("Bitbucket subject must contain exactly canonical UUID identity");
    }
    return { provider: "bitbucket", workspace_uuid, repository_uuid };
  }
  if (raw.provider !== "gitlab") return null;
  const { base, project_id, project_path, mr_iid } = raw;
  if (typeof base !== "string" || typeof project_path !== "string") return null;
  if (typeof project_id !== "number" || !Number.isSafeInteger(project_id) || project_id < 1) {
    return null;
  }
  if (mr_iid !== null && mr_iid !== undefined && typeof mr_iid !== "number") return null;
  return { provider: "gitlab", base, project_id, project_path, mr_iid: mr_iid ?? null };
}

function answerFrom(raw: unknown): GateAnswer {
  if (!isObject(raw)) throw new Invalid("the answer is not a JSON object");
  if (raw.schema_version !== SCHEMA_VERSION) throw new Invalid("schema_version is not 1");
  if (raw.kind !== "gate_check") throw new Invalid("kind is not gate_check");
  const gateId = str(raw, "gate_id");
  if (!GATE_ID_PATTERN.test(gateId)) throw new Invalid("gate_id is malformed");

  const state = oneOf<GateState>(raw, "state", GATE_STATES);
  const result = oneOf<GateResult>(raw, "result", GATE_RESULTS);
  const basisRaw = raw.basis;
  if (basisRaw !== null && !(typeof basisRaw === "string" && BASES.includes(basisRaw as Basis))) {
    throw new Invalid("basis is not recognised");
  }
  const reasonsRaw = raw.reasons;
  if (!Array.isArray(reasonsRaw)) throw new Invalid("reasons is not a list");
  const total = raw.reasons_total;
  if (typeof total !== "number" || !Number.isInteger(total) || total < 0) {
    throw new Invalid("reasons_total is not a count");
  }
  const poll = raw.poll_after_seconds;
  if (poll !== null && (typeof poll !== "number" || !Number.isInteger(poll) || poll < 0)) {
    throw new Invalid("poll_after_seconds is not a whole number of seconds");
  }

  return {
    schema_version: SCHEMA_VERSION,
    kind: "gate_check",
    gate_id: gateId,
    tenant_id: str(raw, "tenant_id"),
    change_id: strOrNull(raw, "change_id"),
    correlation_id: str(raw, "correlation_id"),
    repo: str(raw, "repo"),
    commit_sha: str(raw, "commit_sha"),
    environment: str(raw, "environment"),
    policy_environment: str(raw, "policy_environment"),
    subject: subjectOf(raw.subject),
    enforcement: enforcementOf(raw.enforcement),
    state,
    result,
    basis: basisRaw as Basis | null,
    verdict: strOrNull(raw, "verdict"),
    waiting_for: strOrNull(raw, "waiting_for"),
    reasons: reasonsRaw.map(reason),
    reasons_total: total,
    failure: failure(raw),
    decision_id: uuidOrNull(raw, "decision_id"),
    inputs_hash: strOrNull(raw, "inputs_hash"),
    authorization_id: uuidOrNull(raw, "authorization_id"),
    console_url: strOrNull(raw, "console_url"),
    approve_url: strOrNull(raw, "approve_url"),
    wait_until: date(raw, "wait_until"),
    poll_after_seconds: poll,
    answered_at: date(raw, "answered_at"),
  };
}

// The rules that decide the exit are strict; a pass that breaks any of them is not a pass.
function checkConsistent(a: GateAnswer): void {
  if (
    a.subject?.provider === "bitbucket" &&
    a.tenant_id !== `bitbucket:workspace:${a.subject.workspace_uuid}`
  ) {
    throw new Invalid("Bitbucket subject belongs to another tenant");
  }
  if ((a.state === "waiting") !== (a.result === "waiting")) {
    throw new Invalid("state and result disagree");
  }
  if (a.result === "fail" && a.failure === null) throw new Invalid("a fail has no failure");
  if (a.result !== "fail" && a.failure !== null) throw new Invalid("failure set on a non-fail");
  if (a.result === "pass" && a.basis === null) throw new Invalid("a pass has no basis");
  if (a.result !== "pass" && a.basis !== null) throw new Invalid("basis set on a non-pass");
  if (a.basis === "decision") {
    if (a.verdict !== "allow") throw new Invalid("a decision pass without an allow verdict");
    if (a.authorization_id === null || a.decision_id === null) {
      throw new Invalid("a decision pass without its decision and authorization");
    }
  }
}

/**
 * Parses a gate.v1 answer. Unknown extra fields and display-only values (remedy, reason and
 * failure codes, verdict, waiting_for) are tolerated so an additive contract change is not an
 * outage; none of them can turn a non-pass into a pass.
 */
export function parseAnswer(raw: unknown): Parsed<GateAnswer> {
  try {
    const answer = answerFrom(raw);
    checkConsistent(answer);
    return { ok: true, value: answer };
  } catch (err) {
    if (err instanceof Invalid) return { ok: false, error: err.message };
    throw err;
  }
}

/**
 * The Control Plane's form of a base (lower-case host, no :443, no trailing slash), so the
 * runner's CI_SERVER_URL compares with the subject it answers. Null for a base we'd never send.
 */
export function canonicalBase(base: string): string | null {
  if (!GITLAB_BASE_PATTERN.test(base)) return null;
  const m = /^https:\/\/([^/:]+)(?::([0-9]+))?(.*?)\/?$/.exec(base);
  if (m === null) return null;
  const port = m[2] === undefined || m[2] === "443" ? "" : `:${m[2]}`;
  return `https://${(m[1] ?? "").toLowerCase()}${port}${m[3] ?? ""}`;
}

function subjectMismatch(answer: GateAnswer, request: GateRequest): string | null {
  if (request.bitbucket != null) {
    const s = answer.subject;
    if (s?.provider !== "bitbucket") return "subject";
    if (s.workspace_uuid !== canonicalRequestUuid(request.bitbucket.workspace_uuid))
      return "subject.workspace_uuid";
    if (s.repository_uuid !== canonicalRequestUuid(request.bitbucket.repository_uuid))
      return "subject.repository_uuid";
    return null;
  }
  if (request.gitlab === null) {
    // A GitHub-repo call: the repo binds it, and an answer about a GitLab project never does.
    if (answer.subject !== null) return "subject";
    return answer.repo.toLowerCase() === (request.repo ?? "").toLowerCase() ? null : "repo";
  }
  // GitLab-hosted: bound on the server and project ID, never the path, so a rename isn't a mix-up.
  const s = answer.subject;
  if (s?.provider !== "gitlab") return "subject";
  const sent = canonicalBase(request.gitlab.base);
  if (sent === null || canonicalBase(s.base) !== sent) return "subject.base";
  if (s.project_id !== request.gitlab.project_id) return "subject.project_id";
  return null;
}

/** An answer must be about what we asked: same call, subject, commit and environment (§3.6). */
export function mismatch(
  answer: GateAnswer,
  request: GateRequest,
  gateId: string | null,
): string | null {
  if (gateId !== null && answer.gate_id !== gateId) return "gate_id";
  const subject = subjectMismatch(answer, request);
  if (subject !== null) return subject;
  if (answer.commit_sha !== request.commit_sha) return "commit_sha";
  if (answer.environment !== request.environment) return "environment";
  if (answer.basis === "break_glass" && request.break_glass_reason === null) return "basis";
  return null;
}

/** A binding that isn't exactly the documented shape is no binding: it can name no mode. */
function bindingOf(raw: unknown): GateBinding | null {
  if (!isObject(raw)) return null;
  const { repo, gitlab, bitbucket, commit_sha, environment } = raw;
  if (typeof commit_sha !== "string" || typeof environment !== "string") return null;
  if (repo !== undefined && typeof repo !== "string") return null;
  let project: GateBinding["gitlab"] = null;
  if (gitlab !== undefined) {
    if (!isObject(gitlab)) return null;
    const { base, project_id } = gitlab;
    if (typeof base !== "string" || typeof project_id !== "number") return null;
    project = { base, project_id };
  }
  let repository: GateBinding["bitbucket"] = null;
  if (bitbucket !== undefined) {
    if (
      !isObject(bitbucket) ||
      typeof bitbucket.workspace_uuid !== "string" ||
      typeof bitbucket.repository_uuid !== "string"
    )
      return null;
    repository = {
      workspace_uuid: bitbucket.workspace_uuid,
      repository_uuid: bitbucket.repository_uuid,
    };
  }
  if (Number(repo !== undefined) + Number(project !== null) + Number(repository !== null) !== 1)
    return null;
  return {
    repo: repo ?? null,
    gitlab: project,
    ...(repository === null ? {} : { bitbucket: repository }),
    commit_sha,
    environment,
  };
}

export function parseError(raw: unknown): GateError | null {
  if (!isObject(raw)) return null;
  const { code, detail } = raw;
  if (typeof code !== "string" || typeof detail !== "string") return null;
  const enforcement = raw.enforcement === undefined ? null : enforcementOf(raw.enforcement);
  return { code, detail, enforcement, binding: bindingOf(raw.binding) };
}

/** Byte for byte: the Control Plane echoes the request's values exactly as sent. */
export function bindingMatches(binding: GateBinding | null, request: GateRequest): boolean {
  if (binding === null) return false;
  const sameSubject =
    request.bitbucket != null
      ? binding.repo === null &&
        binding.gitlab === null &&
        binding.bitbucket?.workspace_uuid === request.bitbucket.workspace_uuid &&
        binding.bitbucket.repository_uuid === request.bitbucket.repository_uuid
      : binding.bitbucket == null &&
        (request.gitlab === null
          ? binding.gitlab === null && binding.repo === request.repo
          : binding.repo === null &&
            binding.gitlab?.base === request.gitlab.base &&
            binding.gitlab.project_id === request.gitlab.project_id);
  return (
    sameSubject &&
    binding.commit_sha === request.commit_sha &&
    binding.environment === request.environment
  );
}
