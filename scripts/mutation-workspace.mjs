// A copy of the repo for running tests with a check removed, and a child environment
// without the caller's settings. Notion code reads a `.env` from its working folder, and
// Node can preload one through NODE_OPTIONS, so stripping token variables is not enough.

import { spawnSync } from "node:child_process";
import { randomUUID } from "node:crypto";
import {
	chmodSync,
	closeSync,
	constants,
	fstatSync,
	lstatSync,
	mkdirSync,
	mkdtempSync,
	openSync,
	readdirSync,
	readFileSync,
	realpathSync,
	rmSync,
	statSync,
	symlinkSync,
	writeFileSync,
} from "node:fs";
import os from "node:os";
import path from "node:path";

/** Names under which env files, sign-ins and private keys are usually kept. */
const KEY_FILE = new RegExp(
	[
		"\\.env.*",
		".+\\.env",
		"[._](npmrc|pypirc|netrc|pgpass)",
		"\\.git-credentials",
		"(credentials?|secrets?)(\\.(json|ya?ml|toml|ini|txt))?",
		"id_(rsa|dsa|ecdsa|ed25519)(_sk)?",
		".+\\.(pem|key|p8|p12|pfx|jks|keystore|kdbx|ppk|mobileprovision)",
	]
		.map((name) => `^${name}$`)
		.join("|"),
	"i",
);

/** A plain file at its own place, without a key's name. */
function mayCopy(root, realRoot, file) {
	const name = path.basename(file);
	if (name !== ".env.example" && KEY_FILE.test(name)) return false;
	const entry = path.join(root, file);
	if (!lstatSync(entry, { throwIfNoEntry: false })?.isFile()) return false;
	// A link anywhere above it would bring in what lies behind that link.
	return realpathSync(entry) === path.join(realRoot, file);
}

/** Git without the caller's settings: GIT_INDEX_FILE and the like would mislead it. */
function gitEnv(more = {}) {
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

function gitFiles(root, ...args) {
	const listed = spawnSync("git", ["ls-files", "-z", ...args], {
		cwd: root,
		env: gitEnv(),
		encoding: "utf8",
		maxBuffer: 64 * 1024 * 1024,
	});
	if (listed.status !== 0) {
		throw new Error(`cannot list the repo's files: ${listed.stderr}`);
	}
	return listed.stdout.split("\0").filter(Boolean);
}

/** Tracked files, and new ones only where code and tests live. */
export function listRepoFiles(root) {
	const realRoot = realpathSync(root);
	const files = [
		...gitFiles(root, "--cached"),
		...gitFiles(
			root,
			"--others",
			"--exclude-standard",
			"--",
			"src",
			"tests",
			"scripts",
		),
	];
	return [...new Set(files)].filter((file) => mayCopy(root, realRoot, file));
}

/** Copies one file through one handle, after checking what that handle is open on. */
function copyChecked(root, realRoot, file, target) {
	const fd = openSync(
		path.join(root, file),
		constants.O_RDONLY | constants.O_NOFOLLOW,
	);
	try {
		const opened = fstatSync(fd);
		const own = path.join(realRoot, file);
		// Looked up again after opening: a folder above the file may have become a link.
		const now = statSync(own);
		if (
			realpathSync(path.join(root, file)) !== own ||
			!opened.isFile() ||
			opened.dev !== now.dev ||
			opened.ino !== now.ino
		) {
			throw new Error(`changed while it was copied: ${file}`);
		}
		mkdirSync(path.dirname(target), { recursive: true });
		writeFileSync(target, readFileSync(fd), { mode: opened.mode });
	} finally {
		closeSync(fd);
	}
}

/** Deletes a copy, also what a test has sealed read-only in it. Links are not followed. */
export function removeCopy(dir) {
	const unseal = (folder) => {
		chmodSync(folder, 0o700);
		for (const entry of readdirSync(folder, { withFileTypes: true })) {
			if (entry.isDirectory()) unseal(path.join(folder, entry.name));
		}
	};
	if (lstatSync(dir, { throwIfNoEntry: false })) unseal(dir);
	rmSync(dir, { recursive: true, force: true, maxRetries: 5 });
}

/**
 * One folder for everything a run writes, and the processes it starts. However this
 * process ends, short of being killed outright, both are gone afterwards.
 */
export function startRun() {
	const run = { folder: "", children: new Set() };
	process.on("exit", () => {
		for (const child of run.children) {
			try {
				process.kill(-child.pid, "SIGKILL"); // its whole process group
			} catch {
				// It has ended by itself.
			}
		}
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

/** Returns the new folder in `within`. The caller deletes it. On an error nothing is left. */
export function makeCopy(root, files, within = realpathSync(os.tmpdir())) {
	const realRoot = realpathSync(root);
	const dir = mkdtempSync(path.join(within, "mutation-"));
	try {
		for (const file of files) {
			copyChecked(root, realRoot, file, path.join(dir, file));
		}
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
