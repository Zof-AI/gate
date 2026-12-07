# Release preparation: 1.3.0

Version 1.3.0 adds `zof-gate pr`; native Bitbucket deployment support remains separate.
Source approval and candidate checks do not establish publication or live PR/CI acceptance.

1. Merge the reviewed producer and client sources, and qualify the candidate with the unchanged
   protected workflow: `version=1.3.0`, `publish=false`. Retain its source SHA, tarball hash and checks.
2. Establish the matching deployed PR producer and its authorized company/workspace connection,
   repository selection, current source analysis, policy and evidence. Confirm the actual pipeline
   test setup is ready; a missing-decision refusal alone is not end-to-end acceptance.
3. Under the existing publication authorization and protected `release` approval, run the workflow
   with `version=1.3.0`, `publish=true`. Verify the resulting registry bytes, provenance, image and tags.
   The workflow qualifies its exact current source again before publishing. A prior candidate result
   must not be attributed to changed source or a different tarball.
4. Run the real Bitbucket PR pipeline using the exact **published** package. Bind the actual current
   PR head, authenticated identity, stored decision, evidence and exit status, including legitimate
   pass and refusal behavior. Declare end-to-end readiness only after this acceptance succeeds.

Published-artifact acceptance necessarily follows publication. If it fails, report the released
version and incomplete acceptance separately, preserve the failure and prepare a normal corrective
release. Never republish 1.2.0 or 1.3.0, move immutable tags, weaken checks or substitute a local
fixture for the real runner. Protected major-alias promotion retains the owner step below.

## Prior release: 1.2.0

The following records the prior release and its existing publication machinery. Use the 1.3.0
sequence above for this release; do not treat historical version pins as the new candidate.

This source prepares one version for npm, the Action and the container. It does not publish
a package, create tags, enable a gate or change account settings.

| Surface       | This release                                                    |
| ------------- | --------------------------------------------------------------- |
| npm           | `@zof-ai/gate@1.2.0`                                            |
| GitHub Action | `Zof-AI/gate@v1.2.0`; owner promotes protected `v1`             |
| Container     | `ghcr.io/zof-ai/gate:1.2.0`, aliases `1.2` and `1`; linux/amd64 |
| CLI wrapper   | `@zof-ai/cli` depends on `@zof-ai/gate@1.2.0`                   |
| GitLab        | Catalog component `gitlab.com/zof-ai/gate/zof-gate@1.2.0`       |

## Order

This candidate is synchronized with deployed gate.v1 1.7, including `ref_mismatch` and
`unit_timeout`. GitLab ID tokens require at least gate.v1 1.5 (CP-1 to CP-5b). An older Control
Plane answers a GitLab ID token `401 unauthorized` (exit 4). Deploy checks start off until a CI
is connected; only an explicit observe answer permits a non-blocking result.

## Public API address

From 1.0.1 the CLI and Action default to `https://control.zof.ai`, a fixed constant. The
`--api-url` flag, the `api-url` input or `ZOF_API_URL` override it (flag or input first, then the
environment) and must be https; plain http is accepted only for localhost. An invalid override
fails closed with exit 2 and sends nothing.

## Owner setup

1. The GitHub owner creates the `release` environment, requires reviewer approval, and limits
   its deployments to `main`. Confirm public GHCR publication and the permissions declared in
   `.github/workflows/release.yml`. The environment exists and requires a reviewer as checked on 2026-12-02.
2. The npm owner establishes the first package, then configures its trusted publisher:
   organization `Zof-AI`, repository `gate`, filename `release.yml`, environment `release`,
   allowing the direct `npm publish` operation used by this workflow. Version1.1.0 is already published; preserve the existing trust configuration and verify it
   before releasing1.2.0.
3. npm's staged-publication option creates a public `0.0.0-stage` placeholder. If selected,
   the workflow's version check (`scripts/version-check.mjs`) ignores it and other prereleases,
   comparing only against real `x.y.z` releases. Do not treat a staged placeholder as a completed
   release.

See [npm trust prerequisites](https://docs.npmjs.com/cli/v11/commands/npm-trust/),
[trusted publishers](https://docs.npmjs.com/trusted-publishers/) and
[staged publishing](https://docs.npmjs.com/staged-publishing/).

## GitLab component: owner setup (once)

The `component` job renders `gitlab/` with the released image digest. It pushes the result to
`gitlab.com/zof-ai/gate` and tags the version there. That project's pipeline checks the
component at its own commit and publishes the tag to the CI/CD Catalog.

1. In the `zof-ai` group on gitlab.com, create the public project `gate`.
2. **Project settings:**
   - Settings › General › Visibility: turn on **CI/CD Catalog project**. Give it the
     description "Zof release gate".
   - Settings › Repository › Protected tags: protect `*`. Only Maintainers may create.
   - Protected branches: protect `main`. Only Maintainers may push, and force push is off.
3. **Token:**
   - Create a project access token: role Maintainer, scope `write_repository` only, with a
     yearly expiry.
   - Store it as `GITLAB_COMPONENT_TOKEN` in this repo's GitHub `release` environment, never
     elsewhere. Nobody pushes to that project by hand.
4. After the first release, check three things:
   - the Catalog lists `zof-ai/gate` at the version;
   - the release shows the image digest and the template's SHA-256 and `integrity:` hash;
   - `include: component: gitlab.com/zof-ai/gate/zof-gate@<version>` passes CI Lint in a test
     project.

Before publishing npm or the image, `release-ready` requires the protected release environment,
a configured component token and a successful read of the destination with no existing version
tag. This read-only check does not prove write permission, protected-ref access or Catalog setup;
verify those owner prerequisites above. Publication can still fail after preflight.

A failed `component` job leaves npm, the image and the GitHub tag released. Fix the cause and
push the component with a reviewed manual run of the same steps; never move a GitLab tag.

## Candidate and publication

After the URL and owner setup are resolved, dispatch `release.yml` from the reviewed final
`main` revision with `version=1.2.0`, `publish=false`. Record the exact source SHA, workflow
run and `npm-tarball` SHA256. The candidate checks source, generated Action bundle, packed
package, image version and non-root execution. A local validation tarball is not a release
artifact.

Publication needs explicit authorization and `release` approval. The workflow publishes the
checked tarball with provenance, then signs and attests the image; Git tags and release notes
follow only after both publishing jobs succeed. Record the npm integrity and GHCR digest,
verify npm signatures, cosign and GitHub provenance, and confirm the Action tag's exact SHA.

If npm succeeds but image publication or tagging fails, inspect the partial release and
prepare a reviewed recovery: a normal rerun rejects an already-published version. Never
republish an immutable npm version or move a release tag without checking the existing bytes.

After the real package is available, the CLI owner refreshes its registry lockfile integrity
and runs normal Node 22/24 CI before releasing the wrapper. Creation and production gate
activation are separate from publishing these clients.

## Protected Action alias promotion

The workflow publishes the immutable version tag and release notes, then the GitLab component.
It does not mutate protected `v1`: the workflow token is not allowed to do that, as confirmed by
the1.1.0 release. Keep that protection. Release notes and the workflow summary explicitly leave
alias promotion pending, so a successful workflow is not proof that `v1` moved.

After verifying npm provenance, image signature, immutable GitHub version tag and published
GitLab Catalog component, the authorized repository owner promotes `v1` to the same reviewed
commit using their existing owner identity. Re-read the immutable tag and compare its SHA to
the approved source before updating the alias. Verify the alias SHA afterwards and update the
release notes to record completion. Do not rerun immutable publication jobs to move an alias,
do not change the version tag, and do not weaken the tag ruleset or add a broad workflow token.
