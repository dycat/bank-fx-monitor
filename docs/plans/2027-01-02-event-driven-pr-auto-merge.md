# Event-Driven PR Auto-Merge (Hybrid Option A)

- **Status:** Implemented
- **Date:** 2027-01-02
- **Scope:** Zero-delay GitHub Actions auto-merge when Gemini App approves a PR and CI passes, paired with Antigravity `pr-review-watcher` fallback for blocking auto-fixes.

## Architecture

1. **Fast Path — Instant Event-Driven Auto-Merge (`.github/workflows/pr-auto-merge.yml`)**
   - Triggers on `pull_request_review` (`submitted`) and `workflow_run` (`CI` `completed`), serialized per `head_sha` via `concurrency`.
   - Runs directly via `actions/github-script@v7` with **no checkout of untrusted PR code**.
   - Safety guards before calling atomic `pulls.merge(..., sha: headSha, merge_method: "squash")`:
     - PR must be `open`, non-draft, targeting `main`, and originating from the same repository (rejects external forks).
     - Review author must be repository owner or trusted collaborator (`OWNER` / `MEMBER` / `COLLABORATOR`).
     - Structured `<!-- gemini-app-pr-review: target=... sha=... verdict=approved -->` marker must match the exact PR target and current `HEAD` SHA, with no subsequent `CHANGES_REQUESTED` review on that SHA.
     - Latest `CI` workflow run for `headSha` must be `completed` with `conclusion: "success"`.
     - PR must report `mergeable === true`.
   - Automatically deletes the merged head branch after squash merge.

2. **Fallback Path — Antigravity `pr-review-watcher` (Auto-Fix & Deployment Confirmation)**
   - Continues to fire ~10 minutes after PR creation/push (with up to 3 automatic `+3m` retries if review hasn't landed yet).
   - If the PR was already auto-merged by GitHub Actions, syncs local `main`, verifies Cloudflare Workers Builds live deployment, and reports deferred non-blocking suggestions.
   - If the review returned blocking issues (`verdict=changes_requested`) or CI failed, checks out the PR branch with full conversation context, applies minimal TDD fixes, pushes, and schedules the next check.
