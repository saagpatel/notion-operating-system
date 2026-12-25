// A copy of the repo that cannot hold a credential. Notion code reads a `.env`
// from its working folder, so a copy that held one would undo the stripped
// environment. The copy holds only files Git tracks or would add, and leaves
// out every env and key file by name, whatever .gitignore says.

import { spawnSync } from "node:child_process";
import {
	copyFileSync,
	existsSync,
	mkdirSync,
	mkdtempSync,
	realpathSync,
	symlinkSync,
} from "node:fs";
import os from "node:os";
import path from "node:path";

const KEY_FILE =
	/^(\.env(\..+)?|\.npmrc|\.netrc|id_[a-z0-9]+|.+\.(pem|key|p8|p12|mobileprovision))$/i;

/** @param {string} file */
function mayCopy(file) {
	const name = path.basename(file);
	return name === ".env.example" || !KEY_FILE.test(name);
}

/**
 * @param {string} root
 * @returns {string[]}
 */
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
		.filter(
			(file) => file && mayCopy(file) && existsSync(path.join(root, file)),
		);
}

/**
 * @param {string} root
 * @param {string[]} files
 * @returns {string} the new folder; the caller deletes it
 */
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
