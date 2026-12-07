# Zof gate

`@zof-ai/gate` lets any CI/CD pipeline block a deploy on the [Zof](https://zof.ai) Control Plane's
decision: one step and one secret ask Zof whether this commit may go to this environment, and the
job passes or fails on the answer.

Source version **1.3.0** adds a separate Bitbucket PR command. A source version does not
establish package availability or live backend support. Check the published registry version
and release notes before installing; see [RELEASE.md](RELEASE.md) for the publication and
end-to-end validation sequence. The GitHub/GitLab examples below retain their existing 1.2.0 pins.

## Embedding the command

Other Zof CLIs can import `runGateCli` from `@zof-ai/gate`. It accepts the argument array,
environment, `CliIo` and `GateDeps`, and returns the exit code without exiting the process.
This is the same command used by `zof-gate`: detection, validation, redaction, waiting and
exit-code handling stay in this package. The caller supplies file, output, network and clock
adapters and must preserve the returned exit code.

## GitHub Actions

Create a pipeline token in Zof (Settings › Pipeline tokens), save it as the repo secret
`ZOF_GATE_TOKEN`, and add this step to the deploy job before the deploy:

```yaml
- uses: zof-ai/gate@v1
  with:
    environment: production
    token: ${{ secrets.ZOF_GATE_TOKEN }}
```

The gate talks to `https://control.zof.ai` by default. For an on-prem or staging Control Plane,
add `api-url: https://<your Control Plane>` (or set `ZOF_API_URL`); it must be https.

The step fails the job unless Zof allows this commit to this environment, and writes the verdict,
reasons and console link to the job summary. Optional inputs: `api-url` (see above), `max-wait`
(minutes, 1-60, default 10) and `break-glass` (a reason; needs `ZOF_BREAK_GLASS_TOKEN`). Outputs:
`result` (`pass`, `fail` or `error`), `exit-code`, `enforcement` (`observe` or `enforce`) and
`console-url`. For the strictest pinning, use a release tag's full commit SHA instead of `@v1`.

## GitLab CI

For a project hosted on GitLab, Zof gates the project itself. Use the CI/CD Catalog component:

```yaml
include:
  - component: $CI_SERVER_FQDN/zof-ai/gate/zof-gate@1.2.0
    inputs:
      environment: production

deploy:
  stage: deploy
  needs: [zof-gate-production]
  script: ./deploy.sh
```

The component's README ([gitlab/README.md](gitlab/README.md)) lists its inputs. The job's
GitLab ID token proves which project, pipeline and environment is asking, so there is no Zof
secret to store. Without the component, the same job by hand is:

```yaml
zof-gate-production:
  stage: deploy
  image: ghcr.io/zof-ai/gate:1.2.0@sha256:<digest from the release notes>
  id_tokens:
    ZOF_ID_TOKEN:
      aud: https://control.zof.ai
  environment:
    name: production
    action: prepare
  script:
    - zof-gate --environment production
```

Connect the GitLab group in Zof first. The client sends `CI_SERVER_URL`, `CI_PROJECT_ID`, the
commit and the pipeline, and binds Zof's answer on the server and project ID, so renaming the
project never breaks a call. A merge request pipeline also sends `CI_MERGE_REQUEST_IID`. The ID
token is never printed. `--repo` with `ZOF_GATE_TOKEN` (a masked, protected CI/CD variable) still
gates a GitHub repo from GitLab CI, as before 1.2.0.

## Any other CI

With the image (Bitbucket Pipelines, Jenkins, CircleCI, Azure Pipelines and others). The image is
linux/amd64 only for now.

```sh
docker run --rm -e ZOF_GATE_TOKEN \
  ghcr.io/zof-ai/gate:1@sha256:<digest from the release notes> \
  zof-gate --environment production --repo owner/name --commit "$GIT_COMMIT" --run-id "$BUILD_ID"
```

Or with Node 22+: `npx @zof-ai/gate --environment production`.

The CLI reads the repo, commit, run and environment from GitHub Actions, GitLab CI, Bitbucket
Pipelines, Azure Pipelines, Jenkins and CircleCI. It takes a repo only from a github.com remote; on
any other CI, or when a value is missing, it exits 2 naming the flag to pass (`--repo`, `--commit`,
`--run-id`, `--environment`). The CLI also uses `https://control.zof.ai` unless `--api-url` or
`ZOF_API_URL` names another https Control Plane. `zof-gate --help` lists every flag.

## Verify what you run

Each release's notes give the image digest and these commands:

```sh
cosign verify ghcr.io/zof-ai/gate@sha256:<digest> \
  --certificate-identity https://github.com/Zof-AI/gate/.github/workflows/release.yml@refs/heads/main \
  --certificate-oidc-issuer https://token.actions.githubusercontent.com
gh attestation verify oci://ghcr.io/zof-ai/gate@sha256:<digest> --repo Zof-AI/gate
npm audit signatures   # in a project that installs @zof-ai/gate
```

The npm package is published with provenance through npm trusted publishing; no npm token exists.

## Observe mode

Each company's deploy checks start off. Connecting a CI turns them on in observe mode; a
company admin can then turn on blocking in Zof. In
observe mode, Zof never blocks a deploy for its verdict, for not knowing the commit, or for a
hiccup once it has seen the call:

- a would-be block prints "Zof would block this deploy (observe mode). The deploy goes on.", with
  the reasons and the console link;
- a commit, repo or environment Zof doesn't know, or Zof becoming unavailable after it answered,
  prints "Zof couldn't check this deploy (observe mode). The deploy goes on.";

then the step exits 0, the job summary says the same and the `enforcement` output is `observe`.
It still blocks a job Zof can't identify (a token, request or caller problem) and a job that
can't reach Zof at all. The mode is taken only from an answer for this call, or from a refusal
that names this exact request. A version before 1.1.0 ignores the mode and blocks.

## Exit codes

| Code | Meaning                                                           |
| ---- | ----------------------------------------------------------------- |
| 0    | Pass: a stored Zof decision, a baseline or a recorded break-glass |
| 1    | Blocked                                                           |
| 2    | Usage or configuration error                                      |
| 3    | Zof unavailable (never a pass)                                    |
| 4    | Token problem                                                     |

With blocking on there is no fail-open mode: anything other than a valid pass fails the job.

## Docs

See the Zof docs at <https://zof.ai/docs>.

## Development

Node 22 or 24.

```sh
npm ci
npm run check   # lint, typecheck, tests
npm run bundle  # rebuild dist/index.mjs (the Action) after changing src/; CI fails if it's stale
```

Releases run only from `.github/workflows/release.yml` (manual dispatch from `main`, `release`
environment approval).

The `gate.v1` contract (OpenAPI, JSON schemas and the Control Plane's fixtures) is copied byte for
byte into `fixtures/gate.v1/`, with its source commit in `SOURCE.json`. Refresh it from a
`control_plane` checkout with `npm run contract:sync -- <path> [ref]`; the contract tests fail if
the copy is edited or drifts from the schema version this client speaks.

## License

Apache-2.0. See [LICENSE](LICENSE).

## Bitbucket PR checks (1.3.0)

`zof-gate pr` checks the current policy decision for a pull request's **merge** action.
It never merges a PR or authorizes a deployment. It requires the matching deployed
`POST /v1/gate/pr-checks` producer, an authorized company/workspace connection, a selected
repository, and an existing current analysis and decision. Missing evidence stays blocked.

Run it in a Bitbucket pull-request Pipelines step with `oidc: true`. It reads
`BITBUCKET_STEP_OIDC_TOKEN`, `BITBUCKET_WORKSPACE_UUID`, `BITBUCKET_REPO_UUID`,
`BITBUCKET_PIPELINE_UUID`, `BITBUCKET_STEP_UUID`, `BITBUCKET_PR_ID` and `BITBUCKET_COMMIT`.
If the runner does not supply `BITBUCKET_WORKSPACE_UUID`, configure the actual public workspace
UUID as a repository variable; the server checks it against the signed identity. Do not put
the token in arguments or print it. UUID braces and case are normalized; commit SHA is exact.

For published-artifact runner validation and subsequent use, the pinned command is
`npx --yes @zof-ai/gate@1.3.0 pr --max-wait 60`. `--max-wait` is **seconds** for this command,
bounded 1–300. `--no-wait`, `--json` and the existing `--api-url` override are supported.
Deployment arguments such as `--environment`, `--repo` and `--break-glass` are rejected.

Only a validated, current final pass exits 0. A blocked or still-waiting decision exits 1;
invalid inputs exit 2, unavailable/invalid/expired responses exit 3, and authentication
refusals exit 4. Deploy observe mode never changes these PR exits. Polling repeats the
same authenticated POST and idempotency key; it does not create a lease or extend evidence expiry.
No package, Pipelines enforcement or production acceptance is claimed by this source change.

## Bitbucket native deployment preparation (unreleased)

This source contains a request/refusal and reviewed answer-contract reader for gate.v1 1.9. It is **not working
native Bitbucket deployment support**. Publishing the PR command does not enable native
deployment support. With a Pipelines
`oidc: true` step and no `--repo`, it sends `BITBUCKET_STEP_OIDC_TOKEN` as the bearer, and
`BITBUCKET_WORKSPACE_UUID` / `BITBUCKET_REPO_UUID` as the subject. `BITBUCKET_PR_ID` selects
the pull request; `BITBUCKET_STEP_RUN_NUMBER` separates step attempts. Invalid identifiers
fail before sending. No Zof secret is required for that native mode.

The copied producer contract defines a tagged, canonical workspace/repository UUID subject.
The client accepts a matching subject only with the ordinary gate-id, commit, environment,
verdict and authorization checks. Display slugs never establish identity. Malformed,
foreign-tenant, missing or GitLab-shaped subjects fail closed, including in observe mode.
Native HTTP observe refusals remain conservative until the producer runtime is integrated.
The Control Plane still lacks the native success producer and Forge authority wiring; real
Forge/Pipelines acceptance and the corresponding release review remain required.
No successful native result is inferred from unit fixtures. Explicit `--repo owner/name`
still selects the existing GitHub mirror mode with `ZOF_GATE_TOKEN`.

Runner variables: [Atlassian documentation](https://support.atlassian.com/bitbucket-cloud/docs/variables-and-secrets/).
