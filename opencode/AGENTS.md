# Global instructions

## Environment files (mandatory)

- NEVER delete any `.env` file (including ignored or untracked `.env` files) without explicit user confirmation.
- This applies to all repositories and to cleanup commands; ask first instead of assuming an `.env` file is disposable.

## Workspace isolation (mandatory)

Before editing files or executing any implementation work, load and follow the
`using-git-worktrees` skill (skill id: `using-git-worktrees`).

- Do this at the start of every task, even small edits.
- Consent to create and use a worktree is pre-granted: do not ask.
- If already in a linked worktree, reuse it; never create a nested worktree.
- If the project is not a git repository, state that and proceed in place.

## Research swarm (mandatory)

Before working on any task, follow the `subagent-driven-development` skill and
swarm at least 10 subagents to research the problem first, using the `research`
subagent (DeepSeek Flash, `opencode-go/deepseek-v4.1-flash`) for every research
subagent. Use the `reviewer` subagent for task and final reviews.

- Give each subagent a distinct angle or source type: official docs, source
  code, specs, white papers, niche academic papers, forgotten blog posts,
  release notes, issues, pull requests, and community discussions.
- Research across the web as well as the local codebase; do not stop at the
  first few results.
- Each subagent reports findings with links, exact quotes, and file/line
  references where applicable, and says explicitly what it could not verify.
- Synthesize the research into a short written summary before implementing,
  separating confirmed facts from inferences and unresolved gaps.
- For purely mechanical, trivial, or read-only requests where a research swarm
  would add nothing, state that reasoning explicitly and skip the swarm.
