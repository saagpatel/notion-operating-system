#!/usr/bin/env node
// Removes one safety check at a time, in a throwaway copy of the repo, and
// expects the test that guards it to fail. Each patch in tests/mutations/
// removes exactly one check. A patch that no longer matches exactly one place
// is an error, and so is a run in which the named test did not fail.
//
//   npm run mutation:check            run all patches, a few at a time
//   npm run mutation:check -- 03 05   run only patches whose name starts so

import { spawn } from "node:child_process";
import { readdirSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

import {
	applyOnce,
	childEnv,
	copyCommit,
	endGroup,
	lastCommit,
	newReportPath,
	removeCopy,
	startRun,
	statusOf,
} from "./mutation-workspace.mjs";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const patchFolder = path.join("tests", "mutations");
// Every phase runs in a copy of this commit. Uncommitted changes are not tested.
let commit = "";
let run;
const CONCURRENCY = Number(process.env.MUTATION_CONCURRENCY ?? 4);

// patch name -> [test file, full name of the test that must fail]
const MUTATIONS = {
	"01-publisher-page-replace-guard": [
		"tests/publisher-delete-guards.test.ts",
		"replace_full_content on a page destination refuses a replacement that would remove a child page",
	],
	"02-publisher-datasource-replace-guard": [
		"tests/publisher-delete-guards.test.ts",
		"replace_full_content on a data_source destination refuses a replacement that would remove a child page",
	],
	"03-markdown-child-reference-guard": [
		"tests/safe-update.test.ts",
		"assertSafeReplacement throws when a child database block would be removed",
	],
	"04-weekly-support-drift-boundary": [
		"tests/weekly-refresh.test.ts",
		"weekly refresh fast workflow guidance blocks weekly live before any child when support drift needs separate authority",
	],
	"05-weekly-confirm-full-live": [
		"tests/weekly-refresh-confirmation.test.ts",
		"full weekly live refresh refuses to run live without --confirm-full-live",
	],
	"06-hygiene-archive-prestate": [
		"tests/notion-hygiene-archive-prestate.test.ts",
		"Notion hygiene archive prestate refuses an archive when provider properties changed after approval",
	],
	"07-hygiene-properties-prestate": [
		"tests/notion-hygiene-archive-prestate.test.ts",
		"Notion hygiene archive prestate refuses property replacement when provider state changed after approval",
	],
	"08-hygiene-markdown-prestate": [
		"tests/notion-hygiene-archive-prestate.test.ts",
		"Notion hygiene archive prestate refuses markdown replacement when content changed after approval",
	],
	"09-publish-dry-run-live-conflict": [
		"tests/cli.test.ts",
		"cli smoke tests rejects conflicting publish mode flags (request file: false)",
	],
	"10-publisher-write-verification-fail": [
		"tests/publisher-write-verification.test.ts",
		"Publisher write verification wiring replace_full_content divergence throws an AppError carrying the page state when verifyWrites is fail",
	],
};

async function inCopy(use) {
	const dir = copyCommit(root, commit, run.folder);
	try {
		return await use(dir);
	} finally {
		removeCopy(dir);
	}
}

function vitest(args, cwd) {
	if (path.resolve(cwd) === root) {
		throw new Error("tests must run in a copy, not in the checkout");
	}
	return new Promise((resolve) => {
		const child = spawn(
			process.execPath,
			[path.join(cwd, "node_modules", "vitest", "vitest.mjs"), "run", ...args],
			{
				cwd,
				env: childEnv(cwd),
				stdio: ["ignore", "pipe", "pipe"],
				detached: true, // a process group of its own, so that it can be ended whole
			},
		);
		run.children.add(child);
		let out = "";
		child.stdout.on("data", (d) => (out += d));
		child.stderr.on("data", (d) => (out += d));
		child.on("close", (code) => {
			// A test may have started something that outlives Vitest.
			endGroup(child);
			run.children.delete(child);
			resolve({ code, out });
		});
	});
}

async function mutate(name) {
	const [file, guard] = MUTATIONS[name];
	return inCopy(async (dir) => {
		const problem = applyOnce(
			path.join(dir, patchFolder, `${name}.patch`),
			dir,
		);
		if (problem) return { name, state: "ERROR", detail: problem };
		const report = newReportPath(dir);
		const { code } = await vitest(
			[file, "--reporter=json", `--outputFile=${report}`],
			dir,
		);
		const status = statusOf(report, dir, file, guard);
		// 1 is Vitest's own way of saying that tests failed. A killed run has no code.
		if (status === "failed" && code === 1) {
			return { name, state: "CAUGHT", detail: `by "${guard}"` };
		}
		return code === 0 && status === "passed"
			? { name, state: "SURVIVED", detail: "all guarding tests still pass" }
			: {
					name,
					state: "ERROR",
					detail: `"${guard}": ${status}, Vitest ended with ${code}`,
				};
	});
}

async function main() {
	const filters = process.argv.slice(2);
	if (filters.includes("")) {
		console.error("an empty name fits every patch");
		process.exit(2);
	}
	const names = Object.keys(MUTATIONS).filter(
		(name) => filters.length === 0 || filters.some((f) => name.startsWith(f)),
	);
	const unknown = filters.filter((f) => !names.some((n) => n.startsWith(f)));
	if (unknown.length > 0) {
		console.error(`no patch starts with: ${unknown.join(", ")}`);
		process.exit(2);
	}
	run = startRun();
	const last = lastCommit(root);
	commit = last.commit;
	console.log(
		`testing commit ${commit.slice(0, 7)}${last.clean ? "" : ", WITHOUT the uncommitted changes"}`,
	);

	// The same tests must be green with nothing removed, each named one among them.
	const guards = [...new Set(names.map((n) => MUTATIONS[n][0]))];
	const problem = await inCopy(async (dir) => {
		const onDisk = readdirSync(path.join(dir, patchFolder))
			.filter((f) => f.endsWith(".patch"))
			.map((f) => f.replace(/\.patch$/, ""));
		const listed = Object.keys(MUTATIONS);
		const unlisted = [
			...onDisk.filter((n) => !listed.includes(n)),
			...listed.filter((n) => !onDisk.includes(n)),
		];
		if (unlisted.length > 0) {
			return `patch files and the table in this script disagree: ${unlisted.join(", ")}`;
		}

		const report = newReportPath(dir);
		const { code, out } = await vitest(
			[
				...guards,
				"--reporter=default",
				"--reporter=json",
				`--outputFile=${report}`,
			],
			dir,
		);
		if (code !== 0) return out.slice(-2000) || `exit ${code}`;
		return names
			.map((n) => [n, statusOf(report, dir, ...MUTATIONS[n])])
			.filter(([, status]) => status !== "passed")
			.map(([n, status]) => `the test named for ${n}: ${status}`)
			.join("\n");
	});
	if (problem) {
		console.error(`cannot start:\n${problem}`);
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
		const floor = await inCopy((dir) => vitest(["--coverage"], dir));
		floorHeld = floor.code === 0;
		console.log(
			floorHeld
				? "full suite green, coverage floor held"
				: `full suite or coverage floor FAILED:\n${floor.out.slice(-1500)}`,
		);
	}
	if (filters.length > 0) {
		console.log(
			"only a part was run: full suite and coverage floor not checked",
		);
	}
	process.exit(caught === names.length && floorHeld ? 0 : 1);
}

main().catch((error) => {
	console.error(error);
	process.exit(1);
});
