#!/usr/bin/env node
// Removes one safety check at a time, in a throwaway copy of the repo, and
// expects the tests that guard it to fail. Each patch in tests/mutations/
// removes exactly one check. A patch that no longer applies is an error, and
// so is a "failure" that is not a real failed test (such as a syntax error).
//
//   npm run mutation:check            run all patches, a few at a time
//   npm run mutation:check -- 03 05   run only patches whose name starts so

import { spawn, spawnSync } from "node:child_process";
import {
	cpSync,
	mkdirSync,
	mkdtempSync,
	readFileSync,
	rmSync,
	symlinkSync,
} from "node:fs";
import { readdirSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const patchDir = path.join(root, "tests", "mutations");
const CONCURRENCY = Number(process.env.MUTATION_CONCURRENCY ?? 4);

// patch name -> test files that must catch it
const MUTATIONS = {
	"01-publisher-page-replace-guard": ["tests/publisher-delete-guards.test.ts"],
	"02-publisher-datasource-replace-guard": [
		"tests/publisher-delete-guards.test.ts",
	],
	"03-markdown-child-reference-guard": ["tests/safe-update.test.ts"],
	"04-weekly-support-drift-boundary": ["tests/weekly-refresh.test.ts"],
	"05-weekly-confirm-full-live": ["tests/weekly-refresh-confirmation.test.ts"],
	"06-hygiene-archive-prestate": [
		"tests/notion-hygiene-archive-prestate.test.ts",
	],
	"07-hygiene-properties-prestate": [
		"tests/notion-hygiene-archive-prestate.test.ts",
	],
	"08-hygiene-markdown-prestate": [
		"tests/notion-hygiene-archive-prestate.test.ts",
	],
	"09-publish-dry-run-live-conflict": ["tests/cli.test.ts"],
	"10-publisher-write-verification-fail": [
		"tests/publisher-write-verification.test.ts",
	],
};

// Nothing that could reach Notion or GitHub may be in the environment.
const SECRET_NAME =
	/(^|_)(NOTION|GITHUB|GH)(_|$)|TOKEN|SECRET|API_KEY|PASSWORD|CREDENTIAL/i;
function cleanEnv() {
	const env = {};
	for (const [key, value] of Object.entries(process.env)) {
		if (!SECRET_NAME.test(key)) env[key] = value;
	}
	env.CI = "1";
	return env;
}
const ENV = cleanEnv();
const leaked = Object.keys(ENV).filter((key) => SECRET_NAME.test(key));
if (leaked.length > 0) {
	console.error(
		`refusing to run: credential-like variables remain: ${leaked.join(", ")}`,
	);
	process.exit(2);
}
const removed = Object.keys(process.env).length - Object.keys(ENV).length;
console.log(
	`env: no Notion or GitHub credentials (${removed} variable(s) removed for the child runs)`,
);

const SKIP = new Set([
	".git",
	"node_modules",
	"dist",
	"tmp",
	"var",
	"logs",
	"coverage",
	".tmp",
]);

function makeCopy() {
	const dir = mkdtempSync(path.join(os.tmpdir(), "mutation-"));
	for (const entry of readdirSync(root)) {
		if (SKIP.has(entry)) continue;
		cpSync(path.join(root, entry), path.join(dir, entry), { recursive: true });
	}
	mkdirSync(path.join(dir, "logs"), { recursive: true });
	symlinkSync(path.join(root, "node_modules"), path.join(dir, "node_modules"));
	return dir;
}

function run(cmd, args, cwd) {
	return new Promise((resolve) => {
		const child = spawn(cmd, args, {
			cwd,
			env: ENV,
			stdio: ["ignore", "pipe", "pipe"],
		});
		let out = "";
		child.stdout.on("data", (d) => (out += d));
		child.stderr.on("data", (d) => (out += d));
		child.on("close", (code) => resolve({ code, out }));
	});
}

function vitestArgs(files, outputFile) {
	return [
		"vitest",
		"run",
		...files,
		"--reporter=json",
		`--outputFile=${outputFile}`,
		"--coverage.enabled=false",
	];
}

async function mutate(name) {
	const patch = path.join(patchDir, `${name}.patch`);
	const dir = makeCopy();
	try {
		const applied = spawnSync("git", ["apply", "--check", patch], {
			cwd: dir,
			encoding: "utf8",
		});
		if (applied.status !== 0) {
			return {
				name,
				state: "ERROR",
				detail: `patch does not apply: ${applied.stderr.trim()}`,
			};
		}
		spawnSync("git", ["apply", patch], { cwd: dir });
		const outputFile = path.join(dir, "result.json");
		const { code } = await run(
			"npx",
			vitestArgs(MUTATIONS[name], outputFile),
			dir,
		);
		let report;
		try {
			report = JSON.parse(readFileSync(outputFile, "utf8"));
		} catch {
			return {
				name,
				state: "ERROR",
				detail: "no test report (the copy did not run)",
			};
		}
		const failed = report.testResults.flatMap((file) =>
			file.assertionResults
				.filter((test) => test.status === "failed")
				.map((test) => test.fullName),
		);
		if (failed.length === 0) {
			return code === 0
				? { name, state: "SURVIVED", detail: "all guarding tests still pass" }
				: {
						name,
						state: "ERROR",
						detail: "run failed with no failed test (broken patch?)",
					};
		}
		return {
			name,
			state: "CAUGHT",
			detail: `${failed.length} failing; first: ${failed[0]}`,
		};
	} finally {
		rmSync(dir, { recursive: true, force: true });
	}
}

async function main() {
	const filters = process.argv.slice(2);
	const names = Object.keys(MUTATIONS).filter(
		(name) => filters.length === 0 || filters.some((f) => name.startsWith(f)),
	);
	const onDisk = readdirSync(patchDir)
		.filter((f) => f.endsWith(".patch"))
		.map((f) => f.replace(/\.patch$/, ""));
	const unlisted = onDisk.filter((n) => !(n in MUTATIONS));
	if (unlisted.length > 0 || names.length === 0) {
		console.error(
			`patch files and the table in this script disagree: ${unlisted.join(", ") || "nothing selected"}`,
		);
		process.exit(2);
	}

	// The same tests must be green with nothing removed.
	const files = [...new Set(names.flatMap((n) => MUTATIONS[n]))];
	const baseline = await run(
		"npx",
		vitestArgs(
			files,
			path.join(os.tmpdir(), `mutation-base-${process.pid}.json`),
		),
		root,
	);
	if (baseline.code !== 0) {
		console.error(`baseline is not green:\n${baseline.out.slice(-2000)}`);
		process.exit(2);
	}

	const results = [];
	const queue = [...names];
	const workers = Array.from(
		{ length: Math.min(CONCURRENCY, queue.length) },
		async () => {
			while (queue.length > 0) {
				const name = queue.shift();
				const result = await mutate(name);
				results.push(result);
			}
		},
	);
	await Promise.all(workers);

	results.sort((x, y) => x.name.localeCompare(y.name));
	for (const r of results) {
		console.log(`${r.state.padEnd(8)} ${r.name}  ${r.detail}`);
	}
	const caught = results.filter((r) => r.state === "CAUGHT").length;
	console.log(`${caught} of ${names.length} caught`);
	let floorHeld = true;
	if (filters.length === 0) {
		// The full suite, with the coverage floor from vitest.config.ts.
		const floor = await run("npx", ["vitest", "run", "--coverage"], root);
		floorHeld = floor.code === 0;
		console.log(
			floorHeld
				? "full suite green, coverage floor held"
				: `full suite or coverage floor FAILED:\n${floor.out.slice(-1500)}`,
		);
	}
	process.exit(caught === names.length && floorHeld ? 0 : 1);
}

main();
