# zof-gate

Ask [Zof](https://zof.ai) whether a commit may deploy to an environment, before the deploy job
runs. The job's GitLab ID token proves which project, pipeline, job and environment is asking,
so there is no Zof secret to store.

## Use

Connect your GitLab group in Zof first (Integrations › GitLab), then connect deploy checks
from GitLab CI/CD. Deploy checks are off until connected. Then:

```yaml
include:
  - component: $CI_SERVER_FQDN/zof-ai/gate/zof-gate@__ZOF_GATE_VERSION__
    inputs:
      environment: production

deploy:
  stage: deploy
  needs: [zof-gate-production]
  environment: production
  script: ./deploy.sh
```

The deploy job keeps its own `rules:`; give the gate job the same ones so it runs whenever the
deploy does. `needs: optional: true` would let the deploy run without the gate, so don't use it.
Pin an exact version (or `@<commit sha>`), never `~latest` or a partial version.

## Inputs

| Input         | Default                        | What it is                                                    |
| ------------- | ------------------------------ | ------------------------------------------------------------- |
| `environment` | (required)                     | The environment as Zof knows it, for example `production`     |
| `stage`       | `deploy`                       | The gate job's stage                                          |
| `job_prefix`  | `zof-gate`                     | The gate job is `<job_prefix>-<environment>`                  |
| `api_url`     | `https://control.zof.ai`       | The Zof address and the ID token's audience                   |
| `max_wait`    | `10`                           | Minutes to wait for evidence, approval or a decision, 1 to 60 |
| `image`       | the release's image, by digest | The gate client image; a mirror must keep a digest            |

## What it does

The job runs `zof-gate` with `environment: action: prepare`. That puts the environment and
whether it is protected into the ID token, without creating a GitLab deployment. Enforce
needs a protected branch.

- **Watching** (after connecting, while observe mode is selected): Zof never blocks a deploy for its verdict, for not
  knowing the commit, or for a hiccup once it has seen the call. It blocks a job it can't
  identify, and a job it can't reach at all.
- **Blocking:** the job passes only when Zof allows the deploy.

With deployment approvals, start the zof-gate job yourself. Approve the deploy after Zof
answers.

Exit codes: 0 pass, 1 blocked, 2 configuration, 3 Zof unavailable, 4 token.

## Self-managed GitLab

Mirror this project into your instance and release it in your Catalog, with the image mirrored
into your registry by digest. Or include the template with `include: remote:` and the
`integrity:` hash from the release notes.
