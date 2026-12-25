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
	listRepoFiles,
	makeCopy,
	newReportPath,
	removeCopy,
	statusOf,
} from "../scripts/mutation-workspace.mjs";

const made: string[] = [];
afterEach(() => {
	vi.unstubAllEnvs();
	for (const dir of made.splice(0)) rmSync(dir, { recursive: true });
});

describe("mutation workspace", () => {
	test("copies code and tracked files, never env files, keys or links", () => {
		const root = mkdtempSync(path.join(os.tmpdir(), "mutation-source-"));
		made.push(root);
		const files = {
			".gitignore": ".env\n",
			".env": "PLANTED=ignored\n",
			".env.sandbox": "PLANTED=untracked\n",
			".env.example": "NOTION_TOKEN=\n",
			"packages/a/.env.local": "PLANTED=nested\n",
			"signing/release.p8": "planted\n",
			"src/id_ed25519": "planted\n",
			"src/.envrc": "planted\n",
			"src/.env-local": "planted\n",
			"src/prod.env": "planted\n",
			"src/credentials.json": "planted\n",
			"src/.git-credentials": "planted\n",
			"src/.pypirc": "planted\n",
			"notes/new.txt": "not tracked, and outside the code folders\n",
			"config/settings.json": "{}\n",
			"linked/settings.json": "{}\n",
			"src/new.ts": "export {};\n",
			"src/keyboard.ts": "export {};\n",
			"src/env.ts": "export {};\n",
		};
		for (const [file, text] of Object.entries(files)) {
			mkdirSync(path.dirname(path.join(root, file)), { recursive: true });
			writeFileSync(path.join(root, file), text);
		}
		for (const folder of ["zod", "@types/node", ".cache", ".bin"]) {
			mkdirSync(path.join(root, "node_modules", folder), { recursive: true });
		}
		const outside = path.join(root, "..", `${path.basename(root)}-key`);
		writeFileSync(outside, "planted\n");
		made.push(outside);
		symlinkSync(path.join(root, ".env"), path.join(root, "src/settings.ts"));
		symlinkSync(outside, path.join(root, "notes.md"));
		execFileSync("git", ["init", "-q"], { cwd: root });
		execFileSync(
			"git",
			["add", "-f", ".gitignore", ".env.example", ".env.sandbox", "signing"],
			{ cwd: root },
		);
		execFileSync(
			"git",
			["add", "-f", "config", "linked", "src/env.ts", "src/keyboard.ts"],
			{ cwd: root },
		);
		// A tracked folder that has become a link to somewhere else.
		const elsewhere = `${root}-elsewhere`;
		mkdirSync(elsewhere);
		made.push(elsewhere);
		writeFileSync(path.join(elsewhere, "settings.json"), "planted\n");
		rmSync(path.join(root, "linked"), { recursive: true });
		symlinkSync(elsewhere, path.join(root, "linked"));

		const copy = makeCopy(root, listRepoFiles(root));
		made.push(copy);

		const copied = readdirSync(copy, { recursive: true, encoding: "utf8" });
		expect(copied.sort()).toEqual([
			".env.example",
			".gitignore",
			"config",
			"config/settings.json",
			"logs",
			"node_modules",
			"node_modules/.bin",
			"node_modules/@types",
			"node_modules/@types/node",
			"node_modules/zod",
			"src",
			"src/env.ts",
			"src/keyboard.ts",
			"src/new.ts",
		]);
		// Packages are links, their folder is not: a cache written there stays in the copy.
		mkdirSync(path.join(copy, "node_modules", ".vitest-cache"));
		expect(existsSync(path.join(root, "node_modules/.vitest-cache"))).toBe(
			false,
		);
	});

	test("a folder that becomes a link after the listing is never copied", () => {
		const root = mkdtempSync(path.join(os.tmpdir(), "mutation-race-"));
		const elsewhere = mkdtempSync(path.join(os.tmpdir(), "mutation-other-"));
		const temp = mkdtempSync(path.join(os.tmpdir(), "mutation-temp-"));
		made.push(root, elsewhere, temp);
		mkdirSync(path.join(root, "node_modules"));
		mkdirSync(path.join(root, "src"));
		writeFileSync(path.join(root, "src/a.ts"), "export {};\n");
		writeFileSync(path.join(elsewhere, "a.ts"), "planted\n");
		execFileSync("git", ["init", "-q"], { cwd: root });
		const files = listRepoFiles(root);
		expect(files).toEqual(["src/a.ts"]);

		vi.stubEnv("TMPDIR", temp);
		rmSync(path.join(root, "src"), { recursive: true });
		symlinkSync(elsewhere, path.join(root, "src"));
		expect(() => makeCopy(root, files)).toThrow("changed while it was copied");
		symlinkSync(path.join(elsewhere, "a.ts"), path.join(root, "b.ts"));
		expect(() => makeCopy(root, ["b.ts"])).toThrow("ELOOP");
		// Nothing half built stays behind.
		expect(readdirSync(temp)).toEqual([]);
	});

	test("git never listens to the caller's index or settings", () => {
		const root = mkdtempSync(path.join(os.tmpdir(), "mutation-git-"));
		made.push(root);
		writeFileSync(path.join(root, "own.txt"), "own\n");
		execFileSync("git", ["init", "-q"], { cwd: root });
		execFileSync("git", ["add", "own.txt"], { cwd: root });
		vi.stubEnv("GIT_INDEX_FILE", path.join(root, "no-such-index"));
		vi.stubEnv("GIT_DIR", path.join(root, "no-such-repo"));
		expect(listRepoFiles(root)).toEqual(["own.txt"]);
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
		expect(readdirSync(outside)).toEqual(["keep.txt"]);
		expect(statSync(outside).mode & 0o777).toBe(0o500);
		chmodSync(outside, 0o700);
	});

	test("a patch applies inside another repo too", () => {
		const outer = mkdtempSync(path.join(os.tmpdir(), "mutation-outer-"));
		made.push(outer);
		execFileSync("git", ["init", "-q"], { cwd: outer });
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
