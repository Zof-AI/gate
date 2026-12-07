import { createHash } from "node:crypto";
import { parseArgs } from "node:util";
import type { Env } from "./ci/index.js";
import type { GateDeps, HttpResponse } from "./client.js";
import { retryAfterMs } from "./client.js";
import { Exit, type ExitCode } from "./exit.js";
import { parsePrAnswer, parsePrError, requestFromEnvironment } from "./pr-protocol.js";
import { createLogger } from "./redact.js";
import { VERSION } from "./version.js";

export const PR_USAGE = `Usage: zof-gate pr [--max-wait <seconds>] [--no-wait] [--json] [--api-url <https-url>]

Checks the current Bitbucket pull request MERGE decision. Only a current policy pass exits 0.
Uses BITBUCKET_STEP_OIDC_TOKEN and workspace/repository/pipeline/step UUIDs, PR ID and commit from Pipelines.
No deployment environment, merge execution, break-glass or observe-mode override.
Wait defaults to 60 seconds, bounded 1-300. Existing zof-gate deployment commands are unchanged.`;

const RESPONSE_MAX = 16_384;

async function boundedText(response: HttpResponse): Promise<string> {
  const length = response.headers.get("Content-Length");
  if (length !== null && /^\d+$/.test(length) && Number(length) > RESPONSE_MAX) {
    void response.body?.cancel().catch(() => {});
    throw new Error("oversized");
  }
  if (response.body === undefined || response.body === null) {
    const text = await response.text();
    if (Buffer.byteLength(text, "utf8") > RESPONSE_MAX) throw new Error("oversized");
    return text;
  }
  const reader = response.body.getReader();
  const chunks: Uint8Array[] = [];
  let size = 0;
  try {
    for (;;) {
      const chunk = await reader.read();
      if (chunk.done) break;
      size += chunk.value.byteLength;
      if (size > RESPONSE_MAX) {
        void reader.cancel().catch(() => {});
        throw new Error("oversized");
      }
      chunks.push(chunk.value);
    }
    return new TextDecoder("utf-8", { fatal: true }).decode(Buffer.concat(chunks));
  } finally {
    reader.releaseLock();
  }
}

function apiOrigin(value: string): string | null {
  try {
    const url = new URL(value);
    if (url.username || url.password || url.search || url.hash) return null;
    const local = ["localhost", "127.0.0.1", "[::1]"].includes(url.hostname);
    if (url.protocol !== "https:" && !(local && url.protocol === "http:")) return null;
    return url.toString().replace(/\/+$/, "");
  } catch {
    return null;
  }
}

function parsePrArgs(argv: readonly string[]) {
  return parseArgs({
    args: [...argv],
    strict: true,
    allowPositionals: false,
    options: {
      help: { type: "boolean" },
      json: { type: "boolean" },
      "no-wait": { type: "boolean" },
      "max-wait": { type: "string" },
      "api-url": { type: "string" },
    },
  });
}

/** Separate PR command: no deployment mode or credential fallback can enter this path. */
export async function runPr(
  argv: readonly string[],
  env: Env,
  io: { stdout(line: string): void; stderr(line: string): void },
  deps: GateDeps,
): Promise<ExitCode> {
  const token = env.BITBUCKET_STEP_OIDC_TOKEN ?? "";
  const secrets = [
    token,
    env.ZOF_GATE_TOKEN ?? "",
    env.ZOF_ID_TOKEN ?? "",
    env.ZOF_BREAK_GLASS_TOKEN ?? "",
  ];
  const log = createLogger(io.stderr, secrets);
  const out = createLogger(io.stdout, secrets);
  let options: ReturnType<typeof parsePrArgs>["values"];
  try {
    options = parsePrArgs(argv).values;
  } catch {
    log.line("Invalid PR command arguments. Run zof-gate pr --help.");
    return Exit.Usage;
  }
  if (options.help) {
    out.line(PR_USAGE);
    return Exit.Pass;
  }
  const seconds = options["max-wait"] ?? "60";
  const api = apiOrigin(
    options["api-url"] ?? (env.ZOF_API_URL?.trim() || "https://control.zof.ai"),
  );
  const request = requestFromEnvironment(env);
  if (
    !/^[1-9]\d*$/.test(seconds) ||
    Number(seconds) > 300 ||
    api === null ||
    request === null ||
    !/^[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+$/.test(token)
  ) {
    log.line("Missing or invalid Bitbucket PR identity, OIDC token, URL or wait limit.");
    return Exit.Usage;
  }
  const body = JSON.stringify(request);
  const key = `bitbucket-pr:${createHash("sha256").update(body).digest("hex")}`;
  const deadline = deps.now() + Number(seconds) * 1000;
  let lastExit: ExitCode = Exit.Unavailable;
  let stopped = false;
  const totalTimer = setTimeout(() => {
    stopped = true;
  }, Number(seconds) * 1000);
  try {
    for (;;) {
      const remaining = deadline - deps.now();
      if (stopped || remaining <= 0) {
        log.line(
          lastExit === Exit.Blocked ? "PR decision is still waiting." : "PR check unavailable.",
        );
        return lastExit;
      }
      const controller = new AbortController();
      let timer: ReturnType<typeof setTimeout> | undefined;
      let response: HttpResponse;
      let raw: unknown;
      try {
        const operation = async () => {
          const reply = await deps.fetch(`${api}/v1/gate/pr-checks`, {
            method: "POST",
            redirect: "error",
            signal: controller.signal,
            headers: {
              Authorization: `Bearer ${token}`,
              Accept: "application/json",
              "Content-Type": "application/json",
              "Idempotency-Key": key,
              "User-Agent": `zof-gate/${VERSION}`,
            },
            body,
          });
          return { response: reply, text: await boundedText(reply) };
        };
        const timeout = new Promise<never>((_, reject) => {
          timer = setTimeout(
            () => {
              controller.abort();
              reject(new Error("timeout"));
            },
            Math.min(10_000, remaining),
          );
        });
        const received = await Promise.race([operation(), timeout]);
        response = received.response;
        raw = JSON.parse(received.text);
      } catch {
        controller.abort();
        log.line("PR check unavailable: invalid response or request did not complete.");
        return Exit.Unavailable;
      } finally {
        clearTimeout(timer);
      }
      if (stopped || deps.now() >= deadline) return Exit.Unavailable;
      let waitMs = 2000;
      if (response.status === 200) {
        const answer = parsePrAnswer(raw, request, deps.now());
        if (answer === null) {
          log.line("PR check unavailable: invalid or expired answer.");
          return Exit.Unavailable;
        }
        if (answer.state === "final" || options["no-wait"]) {
          if (options.json) out.line(JSON.stringify(answer));
          else
            out.line(
              answer.result === "pass"
                ? "PR policy passed. No merge or deployment was executed."
                : `PR policy: ${answer.reason}.`,
            );
          return answer.result === "pass" ? Exit.Pass : Exit.Blocked;
        }
        lastExit = Exit.Blocked;
      } else {
        const code = parsePrError(raw);
        if (code === null) {
          log.line("PR check unavailable: invalid error response.");
          return Exit.Unavailable;
        }
        if (response.status === 429 || (response.status >= 500 && response.status <= 599)) {
          lastExit = Exit.Unavailable;
          waitMs = Math.max(
            2000,
            retryAfterMs(response.headers.get("Retry-After"), deps.now()) ?? 0,
          );
        } else {
          log.line(`PR check refused: ${code}.`);
          if (response.status === 401 || response.status === 403) return Exit.Token;
          if ([404, 409, 413, 422].includes(response.status))
            return code === "commit_unknown" ? Exit.Blocked : Exit.Usage;
          return Exit.Unavailable;
        }
      }
      const left = deadline - deps.now();
      if (waitMs >= left) {
        log.line(
          lastExit === Exit.Blocked ? "PR decision is still waiting." : "PR check unavailable.",
        );
        return lastExit;
      }
      await deps.sleep(waitMs);
    }
  } finally {
    clearTimeout(totalTimer);
  }
}
