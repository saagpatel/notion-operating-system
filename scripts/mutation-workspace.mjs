// Copies of one commit for running tests with a check removed, and a child environment
// without the caller's settings. Notion code reads a `.env` from its working folder, and
// Node can preload one through NODE_OPTIONS, so stripping token variables is not enough.

import { spawnSync } from "node:child_process";
import { randomUUID } from "node:crypto";
import {
	chmodSync,
	lstatSync,
	mkdirSync,
	mkdtempSync,
	readdirSync,
	readFileSync,
	realpathSync,
	rmSync,
	symlinkSync,
} from "node:fs";
import os from "node:os";
import path from "node:path";

/** Git without the caller's settings: GIT_INDEX_FILE and the like would mislead it. */
export function gitEnv(more = {}) {
	const env = {
		...more,
		HOME: os.tmpdir(),
		GIT_CONFIG_GLOBAL: os.devNull,
		GIT_CONFIG_NOSYSTEM: "1",
	};
	for (const key of ["PATH", "TMPDIR"]) {
		if (process.env[key] !== undefined) env[key] = process.env[key];
	}
	return env;
}

function command(name, args, options) {
	const done = spawnSync(name, args, {
		env: gitEnv(),
		maxBuffer: 1024 * 1024 * 1024,
		...options,
	});
	if (done.status !== 0) {
		throw done.error ?? new Error(`${name} ${args[0]}: ${done.stderr}`);
	}
	return done.stdout;
}

/** The id of the last commit, and whether the working folder holds anything beyond it. */
export function lastCommit(root) {
	const commit = String(
		command("git", ["rev-parse", "--verify", "HEAD^{commit}"], { cwd: root }),
	).trim();
	const more = command("git", ["status", "--porcelain"], { cwd: root });
	return { commit, clean: more.length === 0 };
}

/** Deletes a copy, also what a test has sealed read-only in it. Links are not followed. */
export function removeCopy(dir) {
	const unseal = (folder) => {
		chmodSync(folder, 0o700);
		for (const entry of readdirSync(folder, { withFileTypes: true })) {
			if (entry.isDirectory()) unseal(path.join(folder, entry.name));
		}
	};
	if (lstatSync(dir, { throwIfNoEntry: false })?.isDirectory()) unseal(dir);
	rmSync(dir, { recursive: true, force: true, maxRetries: 5 });
}

/** Ends what is left of a process group, also when its leader has already ended. */
export function endGroup(child) {
	try {
		process.kill(-child.pid, "SIGKILL");
	} catch {
		// Nothing is left of it.
	}
}

/**
 * One folder for everything a run writes, and the processes it starts. However this
 * process ends, short of being killed outright, both are gone afterwards.
 */
export function startRun() {
	const run = { folder: "", children: new Set() };
	process.on("exit", () => {
		for (const child of run.children) endGroup(child);
		if (run.folder) removeCopy(run.folder);
	});
	for (const signal of ["SIGINT", "SIGTERM", "SIGHUP", "SIGQUIT"]) {
		process.on(signal, () => process.exit(1));
	}
	run.folder = mkdtempSync(
		path.join(realpathSync(os.tmpdir()), "mutation-run-"),
	);
	return run;
}

/** Every file of the commit must be in the copy, byte for byte. */
function assertSameFiles(root, commit, dir) {
	const listed = String(
		command("git", ["ls-tree", "-r", "-z", commit], { cwd: root }),
	);
	const entries = listed
		.split("\0")
		.filter(Boolean)
		.map((line) => line.split("\t"));
	const ids = String(
		command("git", ["hash-object", "--no-filters", "--stdin-paths"], {
			cwd: dir,
			input: entries.map(([, name]) => `${name}\n`).join(""),
		}),
	).split("\n");
	const odd = entries.filter(([info], n) => info.split(" ")[2] !== ids[n]);
	if (odd.length > 0) {
		throw new Error(`the copy differs from the commit: ${odd[0][1]}`);
	}
}

/**
 * Returns a new folder in `within` with the files of one commit, read from Git's own
 * objects. So nothing uncommitted or ignored gets in, and no edit made meanwhile.
 * The caller deletes it. On an error nothing is left.
 */
export function copyCommit(root, commit, within) {
	const dir = mkdtempSync(path.join(within, "mutation-"));
	try {
		// Attributes and line-ending settings can leave files out or rewrite them.
		const plain = ["core.autocrlf=false", `core.attributesFile=${os.devNull}`];
		const files = command(
			"git",
			[...plain.flatMap((s) => ["-c", s]), "archive", "--format=tar", commit],
			{ cwd: root },
		);
		command("tar", ["-xf", "-", "-C", dir], { input: files });
		assertSameFiles(root, commit, dir);
		mkdirSync(path.join(dir, "logs"), { recursive: true });
		linkPackages(
			path.join(root, "node_modules"),
			path.join(dir, "node_modules"),
		);
		return dir;
	} catch (error) {
		removeCopy(dir);
		throw error;
	}
}

/** A folder of its own with a link per package, so that caches stay in the copy. */
function linkPackages(from, to) {
	mkdirSync(to, { recursive: true });
	for (const name of readdirSync(from)) {
		if (name.startsWith("@")) {
			linkPackages(path.join(from, name), path.join(to, name));
		} else if (!name.startsWith(".") || name === ".bin") {
			symlinkSync(path.join(from, name), path.join(to, name));
		}
	}
}

/** Only what the local toolchain needs. Everything else stays behind unnamed. */
export function childEnv(dir, parent = process.env) {
	const env = {
		CI: "1",
		HOME: path.join(dir, ".home"),
		TMPDIR: path.join(dir, ".tmp"),
	};
	mkdirSync(env.HOME, { recursive: true });
	mkdirSync(env.TMPDIR, { recursive: true });
	// npm_execpath is where the running npm lives; the runtime builder's test copies it.
	for (const key of ["PATH", "LANG", "LC_ALL", "npm_execpath"]) {
		if (parent[key] !== undefined) env[key] = parent[key];
	}
	return env;
}

/** A name no file in the copy can have, so an old report is never read as new. */
export function newReportPath(dir) {
	return path.join(dir, `.report-${randomUUID()}.json`);
}

/** What the report says about exactly this test in exactly this file. */
export function statusOf(report, dir, file, fullName) {
	let results;
	try {
		results = JSON.parse(readFileSync(report, "utf8")).testResults;
	} catch {
		return "no test report";
	}
	const own = path.join(realpathSync(dir), file);
	const found = results
		.filter((result) => path.resolve(result.name) === own)
		.flatMap((result) => result.assertionResults)
		.filter((test) => test.fullName === fullName);
	return found.length === 1 ? found[0].status : `found ${found.length} times`;
}

/**
 * Applies a patch only if its one hunk matches exactly one place. Git would also
 * accept a twin elsewhere in the file, and then the wrong check is removed.
 * Returns an error text, or undefined when the patch is applied.
 */
export function applyOnce(patch, dir) {
	const text = readFileSync(patch, "utf8");
	const file = /^\+\+\+ b\/(.+)$/m.exec(text)?.[1];
	const hunks = text.split(/^@@ .*\n/m).slice(1);
	if (!file || hunks.length !== 1) return "the patch must hold one hunk";
	const before = hunks[0]
		.split("\n")
		.filter((line) => /^[ -]/.test(line))
		.map((line) => line.slice(1))
		.join("\n");
	const source = readFileSync(path.join(dir, file), "utf8");
	const places = source.split(before).length - 1;
	if (places !== 1) return `the patch matches ${places} places, not one`;
	const applied = spawnSync("git", ["apply", patch], {
		cwd: dir,
		// Inside another repo Git would skip the patch and still report success.
		env: gitEnv({ GIT_CEILING_DIRECTORIES: path.dirname(realpathSync(dir)) }),
		encoding: "utf8",
	});
	if (applied.status !== 0) return applied.stderr.trim() || "git apply failed";
	// Git reports success for a patch it has skipped.
	return readFileSync(path.join(dir, file), "utf8") === source
		? "git skipped the patch"
		: undefined;
}
