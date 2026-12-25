// A copy of the repo for running tests with a check removed, and a child environment
// without the caller's settings. Notion code reads a `.env` from its working folder, and
// Node can preload one through NODE_OPTIONS, so stripping token variables is not enough.

import { spawnSync } from "node:child_process";
import { randomUUID } from "node:crypto";
import {
	copyFileSync,
	lstatSync,
	mkdirSync,
	mkdtempSync,
	readdirSync,
	readFileSync,
	realpathSync,
	symlinkSync,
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

function gitFiles(root, ...args) {
	const listed = spawnSync("git", ["ls-files", "-z", ...args], {
		cwd: root,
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

/** Returns the new folder. The caller deletes it. */
export function makeCopy(root, files) {
	const dir = mkdtempSync(path.join(realpathSync(os.tmpdir()), "mutation-"));
	for (const file of files) {
		const target = path.join(dir, file);
		mkdirSync(path.dirname(target), { recursive: true });
		copyFileSync(path.join(root, file), target);
	}
	mkdirSync(path.join(dir, "logs"), { recursive: true });
	linkPackages(path.join(root, "node_modules"), path.join(dir, "node_modules"));
	return dir;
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
	const env = { CI: "1", HOME: path.join(dir, ".home") };
	mkdirSync(env.HOME, { recursive: true });
	// npm_execpath is where the running npm lives; the runtime builder's test copies it.
	for (const key of ["PATH", "TMPDIR", "LANG", "LC_ALL", "npm_execpath"]) {
		if (parent[key] !== undefined) env[key] = parent[key];
	}
	return env;
}

/** A name no file in the copy can have, so an old report is never read as new. */
export function newReportPath(dir) {
	return path.join(dir, `.report-${randomUUID()}.json`);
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
	const places =
		readFileSync(path.join(dir, file), "utf8").split(before).length - 1;
	if (places !== 1) return `the patch matches ${places} places, not one`;
	const applied = spawnSync("git", ["apply", patch], {
		cwd: dir,
		encoding: "utf8",
	});
	return applied.status === 0 ? undefined : applied.stderr.trim();
}
