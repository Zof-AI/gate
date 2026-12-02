#!/usr/bin/env bash
# Read-only prerequisite check; GitLab permissions and Catalog configuration still need review.
set -euo pipefail
if [[ ! "${VERSION:-}" =~ ^[0-9]+\.[0-9]+\.[0-9]+$ ]]; then
  echo "::error::Version must be x.y.z" >&2
  exit 1
fi
if [ -z "${GITLAB_TOKEN:-}" ]; then
  echo "::error::GITLAB_COMPONENT_TOKEN is not set in the release environment" >&2
  exit 1
fi
basic="$(printf 'oauth2:%s' "$GITLAB_TOKEN" | base64 | tr -d '\r\n')"
# Mask the derived header as well as GitHub's existing secret mask.
echo "::add-mask::$basic"
export GIT_TERMINAL_PROMPT=0
export GIT_CONFIG_COUNT=1
export GIT_CONFIG_KEY_0=http.https://gitlab.com/.extraheader
export GIT_CONFIG_VALUE_0="Authorization: Basic $basic"
status=0
git ls-remote --exit-code --tags https://gitlab.com/zof-ai/gate.git "refs/tags/$VERSION" > /dev/null || status=$?
if [ "$status" -eq 0 ]; then
  echo "::error::gitlab.com/zof-ai/gate already has tag $VERSION; a released tag is never moved" >&2
  exit 1
fi
if [ "$status" -ne 2 ]; then
  echo "::error::Could not check the GitLab publishing destination; nothing may be published" >&2
  exit 1
fi
