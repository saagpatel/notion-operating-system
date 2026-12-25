import { execFileSync, spawnSync } from "node:child_process";
import {
	chmodSync,
	copyFileSync,
	existsSync,
	lstatSync,
	mkdirSync,
	mkdtempSync,
	readFileSync,
	realpathSync,
	rmSync,
	symlinkSync,
	writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";

import { afterEach, beforeEach, expect, test } from "vitest";

const script = path.resolve("scripts/bootstrap-worktree-runtime.sh");
// A git hook sets GIT_DIR and the like, which would point at this repository.
const env = Object.fromEntries(
	Object.entries(process.env).filter(([name]) => !name.startsWith("GIT_")),
);

let directory: string;
let main: string;
let worktree: string;

beforeEach(() => {
	directory = realpathSync(mkdtempSync(path.join(tmpdir(), "bootstrap-")));
	main = path.join(directory, "main");
	worktree = path.join(directory, "worktree");
	mkdirSync(main);
	git("init", "--quiet");
	git(
		"-c",
		"user.name=Test",
		"-c",
		"user.email=test@example.com",
		"-c",
		"commit.gpgsign=false",
		"commit",
		"--quiet",
		"--allow-empty",
		"-m",
		"start",
	);
	git("worktree", "add", "--quiet", "--detach", worktree);
	mkdirSync(path.join(main, "node_modules/.bin"), { recursive: true });
	writeFileSync(path.join(main, "node_modules/tool.js"), "main");
	symlinkSync("../tool.js", path.join(main, "node_modules/.bin/tool"));
});

afterEach(() => {
	rmSync(directory, { recursive: true, force: true });
});

function git(...args: string[]) {
	execFileSync("git", ["-c", "core.hooksPath=/dev/null", ...args], {
		cwd: main,
		env,
	});
}

function bootstrap(searchPath = env.PATH) {
	return spawnSync("bash", [script], {
		cwd: worktree,
		env: { ...env, PATH: searchPath },
		encoding: "utf8",
	});
}

function expectOwnCopy() {
	const copy = path.join(worktree, "node_modules");
	expect(lstatSync(copy).isSymbolicLink()).toBe(false);
	expect(readFileSync(path.join(copy, ".bin/tool"), "utf8")).toBe("main");
	expect(existsSync(`${copy}.partial`)).toBe(false);

	// What npm ci does first.
	rmSync(copy, { recursive: true });
	expect(readFileSync(path.join(main, "node_modules/tool.js"), "utf8")).toBe(
		"main",
	);
}

test("gives the worktree its own copy of node_modules", () => {
	expect(bootstrap().status).toBe(0);
	expectOwnCopy();
});

test("makes a plain copy where cp has no -c", () => {
	const bin = path.join(directory, "bin");
	mkdirSync(bin);
	writeFileSync(
		path.join(bin, "cp"),
		'#!/bin/sh\n[ "$1" = "-c" ] && exit 1\nexec /bin/cp "$@"\n',
	);
	chmodSync(path.join(bin, "cp"), 0o755);

	expect(bootstrap(`${bin}:${env.PATH}`).status).toBe(0);
	expectOwnCopy();
});

test("leaves nothing behind when the copy fails", () => {
	const bin = path.join(directory, "bin");
	mkdirSync(bin);
	writeFileSync(
		path.join(bin, "cp"),
		'#!/bin/sh\nfor target; do :; done\nmkdir -p "$target"\nexit 1\n',
	);
	chmodSync(path.join(bin, "cp"), 0o755);

	const failed = bootstrap(`${bin}:${env.PATH}`);
	expect(failed.status).toBe(1);
	expect(failed.stderr).toContain("could not copy");
	expect(existsSync(path.join(worktree, "node_modules"))).toBe(false);
	expect(existsSync(path.join(worktree, "node_modules.partial"))).toBe(false);
});

test("refuses an existing link and says how to replace it", () => {
	const link = path.join(worktree, "node_modules");
	symlinkSync(path.join(main, "node_modules"), link);

	const refused = bootstrap();
	expect(refused.status).toBe(1);
	expect(refused.stderr).toContain("is a link");
	expect(refused.stderr).toContain(`unlink "${link}"`);
	expect(lstatSync(link).isSymbolicLink()).toBe(true);

	// The advice works and leaves the main checkout alone.
	execFileSync("unlink", [link]);
	expect(bootstrap().status).toBe(0);
	expectOwnCopy();
});

test("leaves an existing folder as it is", () => {
	const own = path.join(worktree, "node_modules");
	mkdirSync(own);
	writeFileSync(path.join(own, "tool.js"), "own");

	expect(bootstrap().status).toBe(0);
	expect(readFileSync(path.join(own, "tool.js"), "utf8")).toBe("own");
});

test.each(["post-checkout", "post-merge"])(
	"the %s hook shows the refusal and stays quiet otherwise",
	(hook) => {
		const scripts = path.join(worktree, "scripts");
		mkdirSync(scripts);
		copyFileSync(script, path.join(scripts, path.basename(script)));
		const runHook = () =>
			spawnSync("bash", [path.resolve(".githooks", hook)], {
				cwd: worktree,
				env,
				encoding: "utf8",
			});
		const link = path.join(worktree, "node_modules");
		symlinkSync(path.join(main, "node_modules"), link);

		const refused = runHook();
		expect(refused.status).toBe(0);
		expect(refused.stderr).toContain(`unlink "${link}"`);

		execFileSync("unlink", [link]);
		for (const quiet of [runHook(), runHook()]) {
			expect(quiet).toMatchObject({ status: 0, stdout: "", stderr: "" });
		}
	},
);
