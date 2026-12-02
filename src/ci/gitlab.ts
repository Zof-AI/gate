import { type CiContext, type CiDetector, type Env, nonEmpty, positiveInt } from "./types.js";

// With --repo, Zof gates a GitHub repo: CI_PROJECT_PATH and CI_MERGE_REQUEST_IID never stand in for
// it. GitLab-hosted mode (an ID token, no --repo) sends the project and merge request instead.
export const gitlab: CiDetector = {
  provider: "gitlab_ci",
  label: "GitLab CI",
  detect: (env) => env.GITLAB_CI === "true",
  read(env: Env): CiContext {
    return {
      provider: "gitlab_ci",
      label: "GitLab CI",
      repo: undefined,
      commit: nonEmpty(env.CI_COMMIT_SHA),
      ref: nonEmpty(env.CI_COMMIT_REF_NAME),
      pullRequest: undefined,
      runId: nonEmpty(env.CI_PIPELINE_ID),
      // A retried GitLab job gets a new CI_JOB_ID, so it serves as the attempt.
      runAttempt: positiveInt(env.CI_JOB_ID),
      job: nonEmpty(env.CI_JOB_NAME),
      runUrl: nonEmpty(env.CI_JOB_URL),
      environment: nonEmpty(env.CI_ENVIRONMENT_NAME),
      gitlab: {
        // Sent as the runner sets it; the Control Plane canonicalises it for its own comparisons.
        base: nonEmpty(env.CI_SERVER_URL),
        projectId: positiveInt(env.CI_PROJECT_ID),
        mergeRequestIid: positiveInt(env.CI_MERGE_REQUEST_IID),
      },
    };
  },
};
