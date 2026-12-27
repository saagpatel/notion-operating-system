import { describe, expect, test } from "vitest";

import {
	deriveCurrentState,
	deriveDocsQuality,
	derivePrimaryRunCommand,
	deriveTestPosture,
} from "../src/portfolio-audit/project-intelligence.js";

describe("project intelligence helpers", () => {
	test("prefers active build when recent local activity exists", () => {
		expect(
			deriveCurrentState({
				canonicalStatus: "In Progress",
				readiness: "🟡",
				completion: "70%",
				lastActive: new Date().toISOString().slice(0, 10),
				registryStatus: "active",
				canonicalVerdict: "Strong Candidate",
			}),
		).toBe("Active Build");
	});

	test("chooses the strongest available run command", () => {
		expect(
			derivePrimaryRunCommand({
				packageScripts: ["lint", "dev:tauri", "test"],
				packageManager: "pnpm",
				hasPackageJson: true,
				hasCargoToml: true,
				hasPyproject: false,
				hasTauri: true,
			}),
		).toBe("pnpm run dev:tauri");
	});

	test("maps documentation signals into a stable docs-quality rating", () => {
		expect(
			deriveDocsQuality({
				hasReadme: true,
				hasAgents: true,
				hasClaude: true,
				contextDocsCount: 3,
			}),
		).toBe("Strong");
	});

	test("treats broad automated test coverage as strong posture", () => {
		expect(
			deriveTestPosture({
				hasTests: true,
				completion: "95%",
				codeQuality: "Tests: 158 Rust + 7 frontend + Playwright + a11y",
			}),
		).toBe("Strong");
	});
});

import { parseRegistry } from "../src/portfolio-audit/project-intelligence.js";
import { matchProjectLabels } from "../src/portfolio-audit/unique-labels.js";
test("registry requires exact qualification or a unique unqualified alias on both sides", () => {
	const first = { projectName: "One", relativePath: "a/one" };
	const second = { projectName: "One", relativePath: "b/one" };
	function resolve(rows: string[], inventory = [first]) {
		return parseRegistry(
			[
				"| Project | Status | Tool | Context Quality |",
				"|---|---|---|---|",
				...rows.map((s, i) => "| " + s + " | active | tool" + i + " | full |"),
			].join("\n"),
		)(inventory);
	}
	expect(resolve(["O-ne"])(first)?.tool).toBe("tool0");
	expect(resolve(["One"], [first, second])(first)).toBeUndefined();
	expect(
		resolve(["One [a/one]", "One [b/one]"], [first, second])(second)?.tool,
	).toBe("tool1");
	expect(resolve(["One [a-one]"])(first)).toBeUndefined();
	for (const names of [
		["One", "O.ne"],
		["O.ne", "One"],
		["One", "One", "One"],
		["One [a/one]", "One [a/one]", "One"],
		["One [elsewhere]", "One"],
	]) {
		expect(resolve(names)(first)).toBeUndefined();
	}
});
test("backfill preserves qualifiers and rejects disputed owners", () => {
	const project = { projectName: "Alpha", relativePath: "Alpha" };
	const other = { projectName: "Alpha (staging)", relativePath: "other" };
	const page = { title: "Alpha", id: "1".repeat(32) };
	const staging = { title: other.projectName, id: "2".repeat(32) };
	const match = matchProjectLabels([project, other], [page, staging], (p) =>
		p === page ? "" : "other",
	);
	expect(match(page)).toBe(project);
	expect(match(staging)).toBe(other);
	expect(matchProjectLabels([project], [page], () => "other")(page)).toBeNull();
	expect(
		matchProjectLabels(
			[project],
			[page, { ...staging, title: "Al-pha" }],
			() => "",
		)(page),
	).toBeNull();
});

test("registry keeps literal brackets, Unicode qualifiers and ampersand words", () => {
	const inventory = [
		"Tool[v2]",
		"R&D",
		"RD",
		"Alpha (東京)",
		"Alpha",
		"Café",
	].map((projectName) => ({ projectName, relativePath: projectName }));
	const resolve = parseRegistry(
		[
			"| Project | Status | Tool |",
			"|---|---|---|",
			...["Tool[v2]", "R and D", "RD", "Alpha", "Cafe\u0301"].map(
				(label, i) => "| " + label + " | active | t" + i + " |",
			),
		].join("\n"),
	)(inventory);
	expect(inventory.map((p) => resolve(p)?.tool)).toEqual([
		"t0",
		"t1",
		"t2",
		undefined,
		"t3",
		"t4",
	]);
	const stale = parseRegistry(
		"| Project | Status | Tool |\n|---|---|---|\n| Tool[v2] [old/path] | active | bad |",
	)(inventory);
	expect(stale(inventory[0]!)).toBeUndefined();
});

test("competing rows cannot disappear behind bracket splits or escaped pipes", () => {
	const table = (lines: string[]) =>
		parseRegistry(
			[
				"| Project | Status | Tool | Notes |",
				"|---|---|---|---|",
				...lines,
			].join("\n"),
		);
	for (const [name, competing] of [
		["App [v2] CLI", "App [v2] CLI [old/path] | active | other | note"],
		["App", "App [old [name]] | active | other | note"],
		["One", "One | active | other | build \\| deploy"],
		["One", "One | active | other | broken | width"],
	] as const) {
		const entry = { projectName: name, relativePath: "current" };
		const rows = [
			"| " + name + " | active | codex | a |",
			"| " + competing + " |",
		];
		for (const order of [rows, [...rows].reverse()]) {
			expect(table(order)([entry])(entry)).toBeUndefined();
		}
	}
	const entry = { projectName: "One", relativePath: "current" };
	expect(
		table(["| One | active | codex | build \\| deploy |"])([entry])(entry),
	).toMatchObject({ tool: "codex", notes: "build | deploy" });
});

test("an unescaped separator in a generated project name vetoes an alias", () => {
	const project = { projectName: "A|B", relativePath: "ab" };
	const lines = ["| A|B | active | codex |", "| A-B | parked | gpt |"];
	for (const order of [lines, [...lines].reverse()]) {
		const registry = parseRegistry(
			["| Project | Status | Tool |", "|---|---|---|", ...order].join("\n"),
		);
		expect(registry([project])(project)).toBeUndefined();
		const alias = { ...project, projectName: "A-B" };
		expect(registry([alias])(alias)).toBeUndefined();
		expect(
			parseRegistry("| Project | Status | Tool |\n|---|---|---|\n" + lines[1])([
				alias,
			])(alias)?.tool,
		).toBe("gpt");
	}
});

test("ambiguous serialized labels are vetoes, never sources", () => {
	const lookup = (
		labels: string[],
		projectName: string,
		relativePath: string,
	) => {
		const project = { projectName, relativePath };
		const rows = labels.map(
			(label, i) => "| " + label + " | active | tool" + i + " |",
		);
		return parseRegistry(
			["| Project | Status | Tool |", "|---|---|---|", ...rows].join("\n"),
		)([project])(project);
	};
	for (const labels of [
		["App [v2]", "App-v2"],
		["App-v2", "App [v2]"],
	]) {
		expect(lookup(labels, "App [v2]", "current")).toBeUndefined();
		expect(lookup(labels, "App-v2", "current")).toBeUndefined();
	}
	const raw = "A\\|B [Group/A\\|B]";
	expect(lookup([raw], "A|B", "Group/A|B")).toBeUndefined();
	expect(lookup([raw], "A\\|B", "Group/A\\|B")).toBeUndefined();
	expect(lookup(["A\\|B"], "AB", "current")).toBeUndefined();
});

test("only a completed row with undisputed path ownership can supply values", () => {
	const target = { projectName: "One", relativePath: "Group/One" };
	const resolve = (lines: string[], inventory = [target]) =>
		parseRegistry(
			["| Project | Status | Tool |", "|---|---|---|", ...lines].join("\n"),
		)(inventory)(target);
	const qualified = "| One [Group/One] | active | codex |";
	const bare = "| One | active | codex |";
	const other = "| Two [Group/One] | parked | gpt |";
	const truncated = "| One | active | code";
	expect(resolve([qualified])?.tool).toBe("codex");
	expect(
		resolve([qualified], [target, { ...target, projectName: "Two" }]),
	).toBeUndefined();
	expect(resolve([truncated])?.tool).toBeUndefined();
	for (const pair of [
		[qualified, other],
		[bare, other],
		[bare, truncated],
		[qualified, "| One [Group/One] | active | code"],
	]) {
		for (const order of [pair, [...pair].reverse()])
			expect(resolve(order)?.tool).toBeUndefined();
	}
});
