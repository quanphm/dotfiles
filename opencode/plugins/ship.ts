import { Plugin } from "@opencode/plugin";
import { spawnSync } from "node:child_process";
import { dirname, resolve } from "node:path";

type ShipInput = {
	title?: string;
	body?: string;
	base?: string;
	branch?: string;
	noCommit?: boolean;
	noMerge?: boolean;
	keepBranch?: boolean;
	keepWorktree?: boolean;
	dryRun?: boolean;
};

type ShipRuntime = {
	cwd: string;
	moveSession?: (directory: string) => Promise<void>;
};

class ApiError extends Error {
	constructor(
		message: string,
		readonly status: number,
	) {
		super(message);
	}
}

type GitResult = { stdout: string; stderr: string; exitCode: number };

function gitSync(args: string[], cwd: string, input?: string): GitResult {
	const proc = spawnSync("git", args, {
		cwd,
		encoding: "utf8",
		input,
	});
	return {
		stdout: (proc.stdout ?? "").trim(),
		stderr: (proc.stderr ?? "").trim(),
		exitCode: proc.status ?? 1,
	};
}

function gitOk(args: string[], cwd: string): string {
	const result = gitSync(args, cwd);
	if (result.exitCode !== 0) {
		throw new Error(`git ${args.join(" ")} failed:\n${result.stderr || result.stdout}`);
	}
	return result.stdout;
}

function slugify(value: string): string {
	return value
		.toLowerCase()
		.replace(/[^a-z0-9]+/g, "-")
		.replace(/^-+|-+$/g, "")
		.slice(0, 48)
		.replace(/-+$/g, "");
}

function branchNameFromTitle(title: string): string {
	const match = title.match(/^([a-z]+)(?:\([^)]*\))?!?:\s*(.+)$/i);
	const type = match ? match[1]!.toLowerCase() : "work";
	const slug = slugify(match ? match[2]! : title);
	return `${type}/${slug || "changes"}`;
}

function parseRemote(url: string): { host: string; owner: string; repo: string } {
	const cleaned = url.replace(/\.git$/, "");
	const match = cleaned.match(/^(?:https?:\/\/|ssh:\/\/)?(?:[^@/]+@)?([^:/]+)(?::\d+)?[:/](.+)$/);
	if (!match) throw new Error(`cannot parse origin URL: ${url}`);
	const host = match[1]!;
	const parts = match[2]!.split("/").filter(Boolean);
	if (parts.length < 2) throw new Error(`cannot parse owner/repo from origin URL: ${url}`);
	return { host, owner: parts.at(-2)!, repo: parts.at(-1)! };
}

function credentialAuth(host: string, cwd: string): string {
	const token = process.env.GITEA_TOKEN || process.env.GIT_TOKEN;
	if (token) return `token ${token}`;

	const result = gitSync(["credential", "fill"], cwd, `protocol=https\nhost=${host}\n\n`);
	if (result.exitCode !== 0) {
		throw new Error(`git credential fill failed for ${host}: ${result.stderr}`);
	}
	const lines = result.stdout.split("\n");
	const username = lines.find((line) => line.startsWith("username="))?.slice("username=".length);
	const password = lines.find((line) => line.startsWith("password="))?.slice("password=".length);
	if (!username || !password) throw new Error(`no git credentials found for https://${host}`);
	return `Basic ${Buffer.from(`${username}:${password}`).toString("base64")}`;
}

type RepoInfo = {
	default_branch: string;
	allow_merge_commits?: boolean;
	allow_squash_merge?: boolean;
	allow_rebase?: boolean;
	allow_rebase_explicit?: boolean;
};

type PullInfo = {
	number: number;
	html_url: string;
	title: string;
	state: string;
	merged: boolean;
	mergeable?: boolean | null;
	head?: { ref?: string };
	base?: { ref?: string };
};

function chooseMergeStyle(repo: RepoInfo): string | null {
	if (repo.allow_squash_merge) return "squash";
	if (repo.allow_merge_commits) return "merge";
	if (repo.allow_rebase) return "rebase";
	if (repo.allow_rebase_explicit) return "rebase-merge";
	return null;
}

function changedPaths(status: string): string[] {
	const paths: string[] = [];
	for (const line of status.split("\n")) {
		if (!line) continue;
		const raw = line.slice(3).trim();
		const parts = raw.includes(" -> ") ? raw.split(" -> ") : [raw];
		for (const part of parts) paths.push(part.replace(/^"|"$/g, ""));
	}
	return paths;
}

function basename(path: string): string {
	return path.split("/").at(-1) ?? path;
}

function titleFromChanges(branch: string, paths: string[]): string {
	const branchMatch = branch.match(/^(feat|fix|chore|refactor|docs|test|perf|build|ci|style)\/(.+)$/);
	if (branchMatch) {
		const subject = branchMatch[2]!.replace(/[-_]+/g, " ").trim();
		if (subject) return `${branchMatch[1]}: ${subject}`;
	}
	if (paths.length === 1) return `chore: update ${paths[0]}`;
	const topLevels = [...new Set(paths.map((path) => path.split("/")[0] ?? path))];
	if (topLevels.length === 1) return `chore: update ${topLevels[0]}`;
	return `chore: update ${paths.length} files`;
}

async function runShip(input: ShipInput, runtime: ShipRuntime): Promise<{ content: string; metadata: Record<string, unknown> }> {
	const logs: string[] = [];
	const log = (message: string) => logs.push(message);

	const root = gitOk(["rev-parse", "--show-toplevel"], runtime.cwd);
	const commonDir = resolve(root, gitOk(["rev-parse", "--git-common-dir"], root));
	const mainRoot = dirname(commonDir);
	const inWorktree = root !== mainRoot;

	const remoteUrl = gitOk(["remote", "get-url", "origin"], root);
	const { host, owner, repo } = parseRemote(remoteUrl);
	const auth = credentialAuth(host, root);
	const baseUrl = `https://${host}/api/v1`;
	const repoPath = `/repos/${encodeURIComponent(owner)}/${encodeURIComponent(repo)}`;

	async function api<T>(method: string, path: string, body?: unknown): Promise<T> {
		const response = await fetch(`${baseUrl}${path}`, {
			method,
			headers: {
				Authorization: auth,
				...(body === undefined ? {} : { "Content-Type": "application/json" }),
			},
			body: body === undefined ? undefined : JSON.stringify(body),
		});
		const text = await response.text();
		if (!response.ok) {
			throw new ApiError(`${method} ${path} failed (${response.status}): ${text || response.statusText}`, response.status);
		}
		if (!text) return undefined as T;
		try {
			return JSON.parse(text) as T;
		} catch {
			throw new ApiError(`${method} ${path} returned invalid JSON`, response.status);
		}
	}

	let repoInfo: RepoInfo;
	try {
		repoInfo = await api<RepoInfo>("GET", repoPath);
	} catch (error) {
		if (error instanceof ApiError) {
			throw new Error(`cannot access Gitea repository ${owner}/${repo}: ${error.message}`);
		}
		throw error;
	}
	const base = input.base || repoInfo.default_branch || "main";

	let branch = gitOk(["branch", "--show-current"], root);
	const latestSubject = gitSync(["log", "-1", "--format=%s"], root).stdout;
	if (!branch) {
		const name = input.branch || branchNameFromTitle(input.title || latestSubject);
		if (gitSync(["show-ref", "--verify", "--quiet", `refs/heads/${name}`], root).exitCode === 0) {
			throw new Error(`branch ${name} already exists; switch to it or pass branch`);
		}
		if (input.dryRun) {
			log(`Would create branch: ${name}`);
		} else {
			gitOk(["switch", "-c", name], root);
		}
		branch = name;
	}
	if (branch === base) throw new Error(`refusing to ship directly from the default branch (${base})`);

	const status = gitOk(["status", "--porcelain"], root);
	if (status) {
		const paths = changedPaths(status);
		const envFiles = paths.filter((path) => /^\.env(?:\.|$)/.test(basename(path)));
		if (envFiles.length > 0) throw new Error(`refusing to stage .env file(s): ${envFiles.join(", ")}`);
		if (input.noCommit) throw new Error("working tree has uncommitted changes; commit them or omit noCommit");
		if (!input.title) {
			input.title = titleFromChanges(branch, paths);
			log(`Derived title: ${input.title}`);
		}
		log(`Committing ${paths.length} changed file(s)...`);
		if (!input.dryRun) {
			gitOk(["add", "-A"], root);
			const commitArgs = ["commit", "-m", input.title];
			if (input.body) commitArgs.push("-m", input.body);
			const commit = gitSync(commitArgs, root);
			if (commit.exitCode !== 0) {
				throw new Error(`git commit failed:\n${commit.stderr || commit.stdout}`);
			}
		}
	}

	const title = input.title || gitOk(["log", "-1", "--format=%s"], root);
	const body = input.body || gitSync(["log", "-1", "--format=%b"], root).stdout;
	if (!title) throw new Error("could not determine a commit/PR title");

	gitOk(["fetch", "origin", base], root);
	if (!(input.dryRun && status)) {
		const ahead = Number(gitOk(["rev-list", "--count", `origin/${base}..HEAD`], root));
		if (ahead === 0) throw new Error(`no commits ahead of origin/${base}`);
	}

	log(`Repository: ${owner}/${repo} (${host})`);
	log(`Branch: ${branch} -> ${base}`);
	log(`Title: ${title}`);

	if (input.dryRun) {
		log("Dry run complete; nothing was pushed or changed on the remote.");
		return { content: logs.join("\n"), metadata: { dryRun: true } };
	}

	log(`Pushing ${branch}...`);
	const push = gitSync(["push", "-u", "origin", branch], root);
	if (push.exitCode !== 0) {
		throw new Error(`git push failed:\n${push.stderr || push.stdout}`);
	}

	const openPrs = await api<PullInfo[]>("GET", `${repoPath}/pulls?state=open&limit=50`);
	let pr = openPrs.find((candidate) => candidate.head?.ref === branch && candidate.base?.ref === base);
	if (pr) {
		log(`Using existing PR #${pr.number}: ${pr.html_url}`);
	} else {
		pr = await api<PullInfo>("POST", `${repoPath}/pulls`, {
			head: branch,
			base,
			title,
			body,
		});
		log(`Created PR #${pr.number}: ${pr.html_url}`);
	}

	if (input.noMerge) {
		log("PR created; noMerge was set, so stopping before merge.");
		return { content: logs.join("\n"), metadata: { prURL: pr.html_url, merged: false } };
	}

	let current = await api<PullInfo>("GET", `${repoPath}/pulls/${pr.number}`);
	if (!current.merged) {
		if (current.mergeable === false) throw new Error(`PR #${pr.number} is not mergeable; resolve conflicts and retry`);
		const style = chooseMergeStyle(repoInfo);
		if (!style) throw new Error(`repository ${owner}/${repo} has no allowed merge style`);
		try {
			await api("POST", `${repoPath}/pulls/${pr.number}/merge`, { Do: style });
		} catch (error) {
			if (error instanceof ApiError) throw new Error(`merge failed: ${error.message}`);
			throw error;
		}
		current = await api<PullInfo>("GET", `${repoPath}/pulls/${pr.number}`);
		if (!current.merged) throw new Error(`PR #${pr.number} did not report merged after merge request`);
		log(`Merged PR #${pr.number} using ${style}`);
	} else {
		log(`PR #${pr.number} was already merged`);
	}

	if (!input.keepBranch) {
		try {
			await api("DELETE", `${repoPath}/branches/${encodeURIComponent(branch)}`);
			log(`Deleted remote branch ${branch}`);
		} catch (error) {
			if (!(error instanceof ApiError) || error.status !== 404) {
				const message = error instanceof Error ? error.message : String(error);
				log(`warning: could not delete remote branch ${branch}: ${message}`);
			}
		}
	}

	if (inWorktree && !input.keepWorktree) {
		const worktreeDirty = gitOk(["status", "--porcelain"], root);
		if (worktreeDirty) throw new Error(`worktree ${root} is not clean; refusing to remove it`);
		if (runtime.moveSession) {
			await runtime.moveSession(mainRoot);
			log(`Moved session to ${mainRoot}`);
		}
		gitOk(["worktree", "remove", root], mainRoot);
		log(`Removed worktree ${root}`);
	}

	if (!inWorktree) {
		const currentMainBranch = gitOk(["branch", "--show-current"], mainRoot);
		if (currentMainBranch === branch) {
			gitOk(["switch", base], mainRoot);
			log(`Switched to ${base}`);
		}
	}

	if (!input.keepBranch) {
		if (inWorktree && input.keepWorktree) {
			log(`Keeping local branch ${branch} (worktree still uses it)`);
		} else {
			const localBranch = gitSync(["show-ref", "--verify", "--quiet", `refs/heads/${branch}`], mainRoot);
			if (localBranch.exitCode === 0) {
				gitOk(["branch", "-D", branch], mainRoot);
				log(`Deleted local branch ${branch}`);
			}
		}
	} else {
		log(`Keeping local branch ${branch}`);
	}

	gitOk(["fetch", "--prune", "origin"], mainRoot);
	const mainBranch = gitOk(["branch", "--show-current"], mainRoot);
	const mainStatus = gitOk(["status", "--porcelain"], mainRoot);
	if (mainBranch === base && mainStatus === "") {
		const pull = gitSync(["pull", "--ff-only", "origin", base], mainRoot);
		if (pull.exitCode === 0) {
			const head = gitOk(["rev-parse", "--short", "HEAD"], mainRoot);
			log(`Updated ${base} to ${head}`);
		} else {
			log(`warning: could not fast-forward ${base}: ${pull.stderr || pull.stdout}`);
		}
	}
	gitSync(["worktree", "prune"], mainRoot);

	if (inWorktree && input.keepWorktree) {
		log(`Worktree kept at ${root}; local branch ${branch} kept`);
	}
	log(`Done: ${current.html_url}`);

	return {
		content: logs.join("\n"),
		metadata: {
			prURL: current.html_url,
			prNumber: current.number,
			merged: current.merged,
			branch,
			base,
			mainRoot,
			removedWorktree: inWorktree && !input.keepWorktree,
		},
	};
}

export default Plugin.define({
	id: "ship",
	async setup(ctx) {
		await ctx.tool.transform((editor) => {
			editor.add({
				name: "ship",
				description:
					"Commit current changes, push the branch, create/reuse a Gitea pull request, merge it using an allowed style, delete branches, remove the linked worktree, and update the base branch.",
				input: {
					type: "object",
					properties: {
						title: {
							type: "string",
							description: "Commit and PR title. Defaults to the latest commit subject when the tree is clean.",
						},
						body: { type: "string", description: "Commit and PR body." },
						base: { type: "string", description: "Base branch. Defaults to the repository default branch." },
						branch: { type: "string", description: "Branch to create when HEAD is detached." },
						noCommit: { type: "boolean", description: "Fail if the working tree has uncommitted changes." },
						noMerge: { type: "boolean", description: "Push and create the PR but do not merge it." },
						keepBranch: { type: "boolean", description: "Keep the remote and local branch after merging." },
						keepWorktree: { type: "boolean", description: "Keep the current linked worktree after merging." },
						dryRun: { type: "boolean", description: "Print the plan without pushing or changing the remote." },
					},
					additionalProperties: false,
				},
				async execute(input, context) {
					const args = (input ?? {}) as ShipInput;
					const session = (await ctx.session.get({ sessionID: context.sessionID })) as {
						location?: { directory?: string };
					};
					const directory = session.location?.directory ?? ctx.location.directory;
					const result = await runShip(args, {
						cwd: directory,
						moveSession: async (target) => {
							await ctx.session.move({ sessionID: context.sessionID, directory: target });
						},
					});
					return result;
				},
			});
		});
	},
});
