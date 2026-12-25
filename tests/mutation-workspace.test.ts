import { execFileSync } from "node:child_process";
import {
	existsSync,
	mkdirSync,
	mkdtempSync,
	readdirSync,
	readFileSync,
	rmSync,
	symlinkSync,
	writeFileSync,
} from "node:fs";
import { createRequire } from "node:module";
import os from "node:os";
import path from "node:path";

import { afterEach, describe, expect, test } from "vitest";

import {
	applyOnce,
	childEnv,
	listRepoFiles,
	makeCopy,
	newReportPath,
} from "../scripts/mutation-workspace.mjs";

const made: string[] = [];
afterEach(() => {
	for (const dir of made.splice(0)) rmSync(dir, { recursive: true });
});

describe("mutation workspace", () => {
	test("leaves out env and key files, ignored, untracked or tracked", () => {
		const root = mkdtempSync(path.join(os.tmpdir(), "mutation-source-"));
		made.push(root);
		const files = {
			".gitignore": ".env\n",
			".env": "PLANTED=ignored\n",
			".env.sandbox": "PLANTED=untracked\n",
			".env.example": "NOTION_TOKEN=\n",
			"packages/a/.env.local": "PLANTED=nested\n",
			"signing/release.p8": "planted\n",
			"signing/id_ed25519": "planted\n",
			"src/keyboard.ts": "export {};\n",
			"src/env.ts": "export {};\n",
		};
		for (const [file, text] of Object.entries(files)) {
			mkdirSync(path.dirname(path.join(root, file)), { recursive: true });
			writeFileSync(path.join(root, file), text);
		}
		mkdirSync(path.join(root, "node_modules"));
		const outside = path.join(root, "..", `${path.basename(root)}-key`);
		writeFileSync(outside, "planted\n");
		made.push(outside);
		symlinkSync(path.join(root, ".env"), path.join(root, "src/settings.ts"));
		symlinkSync(outside, path.join(root, "notes.md"));
		execFileSync("git", ["init", "-q"], { cwd: root });
		execFileSync("git", ["add", "signing/release.p8", "src"], { cwd: root });

		const copy = makeCopy(root, listRepoFiles(root));
		made.push(copy);

		const copied = readdirSync(copy, { recursive: true, encoding: "utf8" });
		expect(copied.sort()).toEqual([
			".env.example",
			".gitignore",
			"logs",
			"node_modules",
			"src",
			"src/env.ts",
			"src/keyboard.ts",
		]);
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
	});

	test("a report is never one that was there before", () => {
		const root = mkdtempSync(path.join(os.tmpdir(), "mutation-report-"));
		made.push(root);
		const report = newReportPath(root);
		expect(existsSync(report)).toBe(false);
		writeFileSync(report, "{}");
		expect(newReportPath(root)).not.toBe(report);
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
