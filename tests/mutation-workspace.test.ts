import { execFileSync } from "node:child_process";
import {
	mkdirSync,
	mkdtempSync,
	readdirSync,
	rmSync,
	writeFileSync,
} from "node:fs";
import os from "node:os";
import path from "node:path";

import { afterEach, describe, expect, test } from "vitest";

import { listRepoFiles, makeCopy } from "../scripts/mutation-workspace.mjs";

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
});
