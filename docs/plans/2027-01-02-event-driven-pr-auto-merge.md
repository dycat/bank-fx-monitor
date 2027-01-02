# Event-Driven PR Auto-Merge (Hybrid Option A + Reusable Workflow)

- **Status:** Implemented
- **Date:** 2027-01-02
- **Scope:** Zero-delay GitHub Actions auto-merge when Gemini App approves a PR and CI passes, exposed as a cross-repository Reusable Workflow and paired with Antigravity `pr-review-watcher` fallback for blocking auto-fixes.

## Architecture

1. **Shared Reusable Workflow (`.github/workflows/reusable-pr-auto-merge.yml`)**
   - Parameterized via `workflow_call` inputs (`ci_workflow_name`, `base_branch`, `merge_method`), passed safely via `env:` (no direct `${{ inputs.* }}` interpolation into JavaScript).
   - Runs via `actions/github-script@v7` with **no checkout of untrusted PR code**.
   - Safety guards before calling atomic `pulls.merge(..., sha: headSha, merge_method)`:
     - PR must be `open`, non-draft, targeting `base_branch`, and originating from the same repository (rejects external forks).
     - Review author must be repository owner or trusted collaborator (`OWNER` / `MEMBER` / `COLLABORATOR`), `state !== "DISMISSED"`, and `commit_id === headSha`.
     - Final `<!-- gemini-app-pr-review: target=... sha=... verdict=approved -->` marker in the review body must match the exact PR target and current `HEAD` SHA, with no subsequent `CHANGES_REQUESTED` review on that SHA.
     - Latest configured CI workflow run (`ci_workflow_name`) for `headSha` must be `completed` with `conclusion: "success"`.
     - PR must report `mergeable === true`.
   - Deletes the merged head branch after merge when `pr.head.ref !== pr.base.ref`.

2. **Per-Repository Caller (`.github/workflows/pr-auto-merge.yml`)**
   - Triggers on `pull_request_review` (`submitted`) and `workflow_run` (`completed`), serialized per `head_sha` via `concurrency`.
   - Inside this repository, calls `./.github/workflows/reusable-pr-auto-merge.yml`.
   - Any other repository under `dycat` enables the same auto-merge gate in ~20 lines with zero extra secrets:

```yaml
name: PR Auto-Merge on Review

on:
  pull_request_review:
    types: [submitted]
  workflow_run:
    workflows: ["CI"]
    types: [completed]

permissions:
  contents: write
  pull-requests: write
  actions: read

concurrency:
  group: pr-auto-merge-${{ github.event.pull_request.head.sha || github.event.workflow_run.head_sha || github.run_id }}
  cancel-in-progress: false

jobs:
  auto-merge:
    uses: dycat/bank-fx-monitor/.github/workflows/reusable-pr-auto-merge.yml@main
    with:
      ci_workflow_name: CI
      base_branch: main
      merge_method: squash
```

3. **Post-Merge Push Behavior & Fallback Path**
   - Per GitHub Actions design, merges performed by `GITHUB_TOKEN` do not cascade into `on: push` GitHub Actions workflows on `main` (CI already verified `headSha` on the PR prior to merge). External GitHub App webhooks (such as Cloudflare Workers Builds) continue to trigger normally on push to `main`.
   - Antigravity `pr-review-watcher` still fires ~10 minutes after PR creation/push (with up to 3 automatic `+3m` retries): if already merged by Actions, it syncs local `main`, verifies live deployment, and reports deferred non-blocking comments; if blocked (`changes_requested` / CI failure), it checks out the branch and applies TDD auto-fixes.
