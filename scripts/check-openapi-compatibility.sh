#!/usr/bin/env bash
set -euo pipefail

: "${BASE_SHA:?BASE_SHA must identify the pull request base commit}"
tmpdir="$(mktemp -d)"
trap 'rm -rf "$tmpdir"' EXIT

if ! git show "$BASE_SHA:openapi.yaml" > "$tmpdir/base.yaml"; then
  echo "::error::OpenAPI baseline $BASE_SHA is missing openapi.yaml" >&2
  exit 2
fi
cp openapi.yaml "$tmpdir/revision.yaml"

# Pin the CLI release so rule changes happen only with a reviewed version bump.
if ! docker run --rm -v "$tmpdir:/specs:ro" tufin/oasdiff:1.39.0 validate /specs/base.yaml; then
  echo "::error::OpenAPI baseline at $BASE_SHA is invalid" >&2
  exit 2
fi
if ! docker run --rm -v "$tmpdir:/specs:ro" tufin/oasdiff:1.39.0 validate /specs/revision.yaml; then
  echo "::error::Proposed OpenAPI document is invalid" >&2
  exit 2
fi

set +e
docker run --rm -v "$tmpdir:/specs:ro" tufin/oasdiff:1.39.0 breaking \
  --format json /specs/base.yaml /specs/revision.yaml > "$tmpdir/breaking.json"
status=$?
set -e
{
  echo '## OpenAPI compatibility report (oasdiff 1.39.0)'
  echo '```json'
  cat "$tmpdir/breaking.json"
  echo '```'
} >> "$GITHUB_STEP_SUMMARY"
if [[ "$status" -eq 0 ]]; then
  echo 'OpenAPI compatibility check passed.'
elif [[ "$status" -eq 1 ]]; then
  echo '::error::Breaking OpenAPI changes detected; affected operations are listed in the job summary.' >&2
  exit 1
else
  echo "::error::oasdiff failed with status $status; check the baseline, spec and runner diagnostics." >&2
  exit "$status"
fi
