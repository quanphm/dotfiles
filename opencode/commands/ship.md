---
description: "finish work: verify, commit, push, open PR, merge, and clean up"
---

Use the `ship` tool to automate the complete PR flow for the current repository.

Arguments (optional title and body): $ARGUMENTS

1. Call the `ship` tool. If arguments were provided, pass the first line as `title` and any remaining lines as `body`; otherwise omit both and let the tool derive a title automatically from the branch, changed files, or latest commit.
2. The tool handles the entire flow: commits uncommitted changes (refusing `.env` files), pushes, creates or reuses the Gitea PR, merges using an allowed style (`squash` on this repo), deletes branches, moves the session out of a linked worktree and removes it, deletes the local branch, and fast-forwards the base branch.
3. Report the tool result, including the PR URL, merge commit, and cleanup actions. If the tool fails, report the error and stop; do not force merge or bypass checks.
