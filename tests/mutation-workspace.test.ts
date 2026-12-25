import { execFileSync, spawn, spawnSync } from "node:child_process";
import {
	chmodSync,
	existsSync,
	mkdirSync,
	mkdtempSync,
	readdirSync,
	readFileSync,
	realpathSync,
	rmSync,
	statSync,
	symlinkSync,
	writeFileSync,
} from "node:fs";
import { createRequire } from "node:module";
import os from "node:os";
import path from "node:path";

import { afterEach, describe, expect, test, vi } from "vitest";

import {
	applyOnce,
	childEnv,
	copyCommit,
	endGroup,
	gitEnv,
	lastCommit,
	newReportPath,
	removeCopy,
	statusOf,
} from "../scripts/mutation-workspace.mjs";

const made: string[] = [];
afterEach(() => {
	vi.unstubAllEnvs();
	for (const dir of made.splice(0)) rmSync(dir, { recursive: true });
});

function folder(name: string): string {
	const dir = mkdtempSync(
		path.join(realpathSync(os.tmpdir()), `mutation-${name}-`),
	);
	made.push(dir);
	return dir;
}

/** Git for the fixtures, deaf to the caller's own Git settings. */
function git(cwd: string, ...args: string[]): void {
	execFileSync("git", args, { cwd, env: gitEnv() });
}

describe("mutation workspace", () => {
	test("a copy holds one commit and nothing else", () => {
		const root = folder("source");
		const write = (file: string, text: string) => {
			mkdirSync(path.dirname(path.join(root, file)), { recursive: true });
			writeFileSync(path.join(root, file), text);
		};
		for (const name of ["zod", "@types/node", ".cache", ".bin"]) {
			mkdirSync(path.join(root, "node_modules", name), { recursive: true });
		}
		write(".gitignore", ".env\nnode_modules\n");
		write("src/a.ts", "committed\n");
		write("src/deep/b.ts", "committed\n");
		git(root, "init", "-q");
		git(root, "add", ".");
		const author = [
			"-c",
			"user.name=Test",
			"-c",
			"user.email=test@example.com",
		];
		git(root, ...author, "commit", "-qm", "first");
		const { commit, clean } = lastCommit(root);
		expect(clean).toBe(true);

		// Everything that happens in the folder afterwards stays out.
		write(".env", "PLANTED=ignored\n");
		write("src/new.ts", "planted\n");
		write("src/a.ts", "planted\n");
		const elsewhere = folder("elsewhere");
		writeFileSync(path.join(elsewhere, "b.ts"), "planted\n");
		rmSync(path.join(root, "src/deep"), { recursive: true });
		symlinkSync(elsewhere, path.join(root, "src/deep"));
		expect(lastCommit(root)).toEqual({ commit, clean: false });

		// The caller's Git settings point elsewhere and are not listened to.
		vi.stubEnv("GIT_INDEX_FILE", path.join(root, "no-such-index"));
		vi.stubEnv("GIT_DIR", path.join(root, "no-such-repo"));
		const within = folder("within");
		const copy = copyCommit(root, commit, within);
		const copied = readdirSync(copy, { recursive: true, encoding: "utf8" });
		expect(copied.sort()).toEqual([
			".gitignore",
			"logs",
			"node_modules",
			"node_modules/.bin",
			"node_modules/@types",
			"node_modules/@types/node",
			"node_modules/zod",
			"src",
			"src/a.ts",
			"src/deep",
			"src/deep/b.ts",
		]);
		for (const file of ["src/a.ts", "src/deep/b.ts"]) {
			expect(readFileSync(path.join(copy, file), "utf8")).toBe("committed\n");
		}
		// Packages are links, their folder is not: a cache written there stays in the copy.
		mkdirSync(path.join(copy, "node_modules", ".vitest-cache"));
		expect(existsSync(path.join(root, "node_modules/.vitest-cache"))).toBe(
			false,
		);

		// A setting that leaves a file out or rewrites one is noticed.
		const attributes = path.join(root, ".git/info/attributes");
		for (const [setting, problem] of [
			["src/a.ts export-ignore", "hash-object"],
			["src/a.ts text eol=crlf", "differs from the commit: src/a.ts"],
		] as const) {
			writeFileSync(attributes, `${setting}\n`);
			expect(() => copyCommit(root, commit, within)).toThrow(problem);
		}
		rmSync(attributes);

		// Nothing half built stays behind.
		removeCopy(copy);
		expect(() => copyCommit(root, "no-such-commit", within)).toThrow("git");
		rmSync(path.join(root, "node_modules"), { recursive: true });
		expect(() => copyCommit(root, commit, within)).toThrow("ENOENT");
		expect(readdirSync(within)).toEqual([]);
	});

	test("what outlives the leader of a group is ended too", async () => {
		const program = `
			const { spawn } = require("node:child_process");
			const left = spawn("sleep", ["20"], { stdio: "ignore" });
			console.log(left.pid);
			left.unref();
		`;
		const leader = spawn(process.execPath, ["--eval", program], {
			detached: true,
			stdio: ["ignore", "pipe", "ignore"],
		});
		let out = "";
		leader.stdout.on("data", (text) => (out += text));
		await new Promise((resolve) => leader.on("close", resolve));
		const alive = () => spawnSync("kill", ["-0", out.trim()]).status === 0;
		expect(alive()).toBe(true);
		endGroup(leader);
		await vi.waitUntil(() => !alive());
		endGroup(leader); // and once more, when nothing is left
	});

	test("only the exact test in its own file counts", () => {
		const root = mkdtempSync(path.join(os.tmpdir(), "mutation-status-"));
		made.push(root);
		const report = newReportPath(root);
		const file = "tests/a.test.ts";
		const status = (name: string, ...tests: [string, string][]) => {
			const assertionResults = tests.map(([fullName, status]) => ({
				fullName,
				status,
			}));
			const result = {
				name: path.join(realpathSync(root), name),
				assertionResults,
			};
			writeFileSync(report, JSON.stringify({ testResults: [result] }));
			return statusOf(report, root, file, "guards");
		};
		expect(statusOf(report, root, file, "guards")).toBe("no test report");
		expect(status(file, ["guards", "passed"], ["also guards", "failed"])).toBe(
			"passed",
		);
		expect(status(file, ["also guards", "failed"])).toBe("found 0 times");
		expect(status("tests/b.test.ts", ["guards", "failed"])).toBe(
			"found 0 times",
		);
		expect(status(file, ["guards", "failed"], ["guards", "failed"])).toBe(
			"found 2 times",
		);
	});

	test("the runner refuses a name that fits no patch", () => {
		const run = spawnSync(
			process.execPath,
			["scripts/mutation-check.mjs", "08", "99"],
			{ encoding: "utf8" },
		);
		const empty = spawnSync(
			process.execPath,
			["scripts/mutation-check.mjs", ""],
			{ encoding: "utf8" },
		);
		expect(empty.status).toBe(2);
		expect(run.status).toBe(2);
		expect(run.stderr).toContain("no patch starts with: 99");
	});

	test("a child cannot load a token the parent was given or pointed to", () => {
		const root = mkdtempSync(path.join(os.tmpdir(), "mutation-env-"));
		made.push(root);
		writeFileSync(path.join(root, "planted.env"), "NOTION_TOKEN=planted\n");
		const dotenv = createRequire(import.meta.url).resolve("dotenv/config");
		const parent = {
			PATH: process.env.PATH,
			NODE_OPTIONS: `--require ${dotenv}`,
			DOTENV_CONFIG_PATH: path.join(root, "planted.env"),
			GH_TOKEN: "planted",
			SOME_NEW_SETTING: "planted",
		};
		const script =
			"process.stdout.write(String(process.env.NOTION_TOKEN) + Object.values(process.env).includes('planted'))";
		const seen = (env: Record<string, string | undefined>) =>
			execFileSync(process.execPath, ["-e", script], { env, encoding: "utf8" });

		// The fixture works: with the parent's own environment the token is there.
		expect(seen(parent)).toContain("plantedtrue");
		expect(seen(childEnv(root, parent))).toBe("undefinedfalse");
		const npm = { npm_execpath: "/x/npm-cli.js", npm_config_token: "planted" };
		expect(childEnv(root, npm)).toEqual({
			CI: "1",
			HOME: path.join(root, ".home"),
			TMPDIR: path.join(root, ".tmp"),
			npm_execpath: "/x/npm-cli.js",
		});
	});

	test("a report is never one that was there before", () => {
		const root = mkdtempSync(path.join(os.tmpdir(), "mutation-report-"));
		made.push(root);
		const report = newReportPath(root);
		expect(existsSync(report)).toBe(false);
		writeFileSync(report, "{}");
		expect(newReportPath(root)).not.toBe(report);
	});

	test.each(["SIGINT", "SIGTERM", "SIGHUP", "SIGQUIT", "an error"] as const)(
		"%s leaves no folder and no process behind",
		async (end) => {
			const temp = mkdtempSync(path.join(os.tmpdir(), "mutation-stop-"));
			made.push(temp);
			const program = `
				import { spawn } from "node:child_process";
				import { chmodSync, mkdirSync } from "node:fs";
				import { startRun } from ${JSON.stringify(path.resolve("scripts/mutation-workspace.mjs"))};
				const run = startRun();
				mkdirSync(run.folder + "/copy/sealed", { recursive: true });
				chmodSync(run.folder + "/copy", 0o500);
				const child = spawn("sleep", ["5"], { detached: true, stdio: "ignore" });
				run.children.add(child);
				console.log(child.pid);
				if (process.argv[1] === "an error") throw new Error("planted");
			`;
			const run = spawn(
				process.execPath,
				["--input-type=module", "--eval", program, end],
				{
					env: { ...process.env, TMPDIR: temp },
					stdio: ["ignore", "pipe", "ignore"],
				},
			);
			const ended = new Promise((resolve) => run.on("exit", resolve));
			const pid = Number(
				await new Promise((resolve) => run.stdout.once("data", resolve)),
			);
			expect(pid).toBeGreaterThan(1);
			if (end !== "an error") {
				expect(readdirSync(temp)).toHaveLength(1);
				run.kill(end);
			}
			expect(await ended).toBe(1);
			expect(readdirSync(temp)).toEqual([]);
			await vi.waitUntil(
				() => spawnSync("kill", ["-0", String(pid)]).status !== 0,
			);
		},
	);

	test("a copy with sealed folders and a link out of it can be deleted", () => {
		const outside = mkdtempSync(path.join(os.tmpdir(), "mutation-out-"));
		made.push(outside);
		writeFileSync(path.join(outside, "keep.txt"), "keep\n");
		chmodSync(outside, 0o500);
		const dir = mkdtempSync(path.join(os.tmpdir(), "mutation-sealed-"));
		mkdirSync(path.join(dir, "a/b"), { recursive: true });
		writeFileSync(path.join(dir, "a/b/file"), "x");
		symlinkSync(outside, path.join(dir, "a/link"));
		chmodSync(path.join(dir, "a/b"), 0o500);
		chmodSync(path.join(dir, "a"), 0o500);
		removeCopy(dir);
		expect(existsSync(dir)).toBe(false);
		symlinkSync(outside, dir);
		removeCopy(dir); // now itself a link
		expect(existsSync(dir)).toBe(false);
		expect(readdirSync(outside)).toEqual(["keep.txt"]);
		expect(statSync(outside).mode & 0o777).toBe(0o500);
		chmodSync(outside, 0o700);
	});

	test("a patch applies inside another repo too", () => {
		const outer = mkdtempSync(path.join(os.tmpdir(), "mutation-outer-"));
		made.push(outer);
		git(outer, "init", "-q");
		// Git splits its list of ceilings at colons, so there it skips the patch.
		const skipped = path.join(outer, "a:b", "copy");
		const dir = path.join(outer, "copy");
		mkdirSync(path.join(dir, "src"), { recursive: true });
		writeFileSync(path.join(dir, "src/a.ts"), "one\n");
		const patch = path.join(outer, "a.patch");
		writeFileSync(
			patch,
			"diff --git a/src/a.ts b/src/a.ts\n--- a/src/a.ts\n+++ b/src/a.ts\n@@ -1 +1 @@\n-one\n+two\n",
		);
		expect(applyOnce(patch, dir)).toBeUndefined();
		mkdirSync(path.join(skipped, "src"), { recursive: true });
		writeFileSync(path.join(skipped, "src/a.ts"), "one\n");
		expect(applyOnce(patch, skipped)).toBe("git skipped the patch");
		expect(readFileSync(path.join(dir, "src/a.ts"), "utf8")).toBe("two\n");
	});

	test("a patch whose own place has changed never lands on its twin", () => {
		const file = "src/publishing/publisher.ts";
		const patch = path.resolve(
			"tests/mutations/02-publisher-datasource-replace-guard.patch",
		);
		const source = readFileSync(file, "utf8");
		const guard = "if (!destination.safeDefaults.allowDeletingContent) {";
		const own = source.lastIndexOf(guard);
		expect(source.indexOf(guard)).toBeLessThan(own);
		const moved = `${source.slice(0, own)}if (mayNotDelete(destination)) {${source.slice(own + guard.length)}`;
		for (const [text, problem] of [
			[source, undefined],
			[moved, "the patch matches 0 places, not one"],
			[source + source, "the patch matches 2 places, not one"],
		] as const) {
			const root = mkdtempSync(path.join(os.tmpdir(), "mutation-patch-"));
			made.push(root);
			mkdirSync(path.join(root, path.dirname(file)), { recursive: true });
			writeFileSync(path.join(root, file), text);
			expect(applyOnce(patch, root)).toBe(problem);
			expect(readFileSync(path.join(root, file), "utf8") === text).toBe(
				problem !== undefined,
			);
		}
	});
});
