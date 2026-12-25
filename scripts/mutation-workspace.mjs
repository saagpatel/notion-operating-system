// A copy of the repo that cannot hold a credential, and a child environment that
// cannot load one. Notion code reads a `.env` from its working folder, and Node can
// preload one through NODE_OPTIONS, so stripping token variables is not enough.

import { spawnSync } from "node:child_process";
import { randomUUID } from "node:crypto";
import {
	copyFileSync,
	lstatSync,
	mkdirSync,
	mkdtempSync,
	readFileSync,
	realpathSync,
	symlinkSync,
} from "node:fs";
import os from "node:os";
import path from "node:path";

const KEY_FILE =
	/^(\.env(\..+)?|\.npmrc|\.netrc|id_[a-z0-9]+|.+\.(pem|key|p8|p12|mobileprovision))$/i;

/** A plain file without a key's name. A link could bring in what it points to. */
function mayCopy(root, file) {
	const name = path.basename(file);
	if (name !== ".env.example" && KEY_FILE.test(name)) return false;
	const entry = lstatSync(path.join(root, file), { throwIfNoEntry: false });
	return entry?.isFile() ?? false;
}

/** The files Git tracks or would add, without env files, key files and links. */
export function listRepoFiles(root) {
	const listed = spawnSync(
		"git",
		["ls-files", "-z", "--cached", "--others", "--exclude-standard"],
		{ cwd: root, encoding: "utf8", maxBuffer: 64 * 1024 * 1024 },
	);
	if (listed.status !== 0) {
		throw new Error(`cannot list the repo's files: ${listed.stderr}`);
	}
	return listed.stdout
		.split("\0")
		.filter((file) => file && mayCopy(root, file));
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
	symlinkSync(path.join(root, "node_modules"), path.join(dir, "node_modules"));
	return dir;
}

/** Only what the local toolchain needs. Everything else stays behind unnamed. */
export function childEnv(dir, parent = process.env) {
	const env = { CI: "1", HOME: path.join(dir, ".home") };
	mkdirSync(env.HOME, { recursive: true });
	for (const key of ["PATH", "TMPDIR", "LANG", "LC_ALL"]) {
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
