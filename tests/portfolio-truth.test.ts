import { homedir } from "node:os";
import path from "node:path";
import { describe, expect, test } from "vitest";
import {
	indexTruthProjects,
	resolveTruthProject,
} from "../src/portfolio-audit/portfolio-truth.js";
import { loadLocalPortfolioControlTowerConfig } from "../src/notion/local-portfolio-control-tower.js";
import { buildProjectSnapshot } from "../src/notion/export-project-snapshot.js";

function project(
	key: string,
	path: string,
	title: string,
	attention = "parked",
	date?: string | null,
) {
	return {
		identity: { project_key: key, path, display_name: title },
		declared: { purpose: "Purpose " + key },
		derived: {
			attention_state: attention,
			last_meaningful_activity_at: date,
			stack: ["Rust"],
		},
	};
}

function page(id: string, title: string, path = "", key = "") {
	const rich = (plain_text: string) => ({
		type: "rich_text",
		rich_text: [{ plain_text }],
	});
	return {
		id,
		title,
		url: "",
		properties: { "Local Path": rich(path), "Project Key": rich(key) },
	};
}

const first = project(
	"key-a",
	"A-B",
	"Twin",
	"active-infra",
	"2024-02-29T23:30:00-07:00",
);
const second = project("key-b", "AB", "Twin", "evidence-history", null);
const third = project("key-c", "Third", "Only", "future-status");

describe("portfolio identity", () => {
	test("keeps every row, including invalid identities and conflicting stable IDs, in either order", () => {
		const rows = [
			first,
			second,
			third,
			project("k", "d", "D"),
			project("k", "e", "E"),
			project("f", "ff", "F"),
			project("g", "./ff", "G"),
			null,
			{},
		];
		for (const projects of [rows, [...rows].reverse()]) {
			const index = indexTruthProjects({ projects });
			expect(index.coverage).toEqual({
				rows: 9,
				usable: 3,
				ambiguous: 4,
				unknown: 2,
				unknownActivity: 8,
			});
			expect(index.lookup({ title: "Twin" }).state).toBe("ambiguous");
			expect(index.lookup({ key: "key-b" }).row?.identity.path).toBe("AB");
			expect(index.lookup({ path: "./A-B/" }).row?.identity.project_key).toBe(
				"key-a",
			);
			for (const selector of [
				{ path: "d" },
				{ title: "F" },
				{ key: "k" },
				{ path: "ff" },
				{ key: "key-b", path: "A-B" },
				{ path: "typo", title: "Only" },
				{ key: "typo", title: "Only" },
				{ path: "../Third", title: "Only" },
				{ path: "third", title: "Only" },
			])
				expect(resolveTruthProject(index, selector).row).toBeUndefined();
		}
		expect(() => indexTruthProjects({ projects: [] })).toThrow(
			/no project rows/,
		);
	});
	test("retains all snapshot pages and leaves ambiguous, inconsistent and unknown states unavailable", async () => {
		const pages = [
			page("a", "Twin", "A-B"),
			page("b", "Twin", "", "key-b"),
			page("c", "Twin"),
			page("d", "Only"),
			page("e", "Unknown"),
			page("f", "Conflict", "A-B", "key-b"),
		];
		const config = await loadLocalPortfolioControlTowerConfig(
			"./config/local-portfolio-control-tower.json",
		);
		const snapshot = buildProjectSnapshot({
			pages,
			config,
			dataSourceId: "demo",
			today: "2026-01-01",
			attentionAuthority: {
				generatedAt: "2026-01-01",
				contentSha256: "demo",
				truth: indexTruthProjects({ projects: [first, second, third] }),
			},
		});
		expect(snapshot.project_count).toBe(pages.length);
		expect(
			snapshot.projects.map((row) => row.attention_authority.state),
		).toEqual([null, null, null, null, null, null]);
		expect(
			snapshot.projects.every(
				(row) => row.attention_authority.status === "authority_unavailable",
			),
		).toBe(true);
	});
});

test("retains competing titles, and invalid keys", () => {
	const invalid = {
		identity: { project_key: 42, path: "bad", display_name: "Bad" },
	};
	const truth = indexTruthProjects({
		projects: [
			invalid,
			project("a", "new", "Alpha"),
			project("b", "old", "Beta"),
		],
	});
	expect(truth.lookup({ path: "bad" }).state).toBe("unknown");
	expect(truth.lookup({ title: "Alpha", path: "old" }).state).toBe("unknown");
	expect(
		truth.lookup({ title: "Renamed", path: "old" }).row?.identity.project_key,
	).toBe("b");
	expect(
		indexTruthProjects({
			projects: [invalid, project("z", "bad", "Other")],
		}).lookup({ key: "z" }).state,
	).toBe("ambiguous");
});

test("reserves identity claims even when the claiming page is stale", async () => {
	const { joinProjectPages } =
		await import("../src/portfolio-audit/portfolio-truth.js");
	const moved = indexTruthProjects({
		projects: [project("a", "new", "Alpha")],
	});
	const stale = page("a", "Alpha", "old", "a"),
		newcomer = page("b", "Beta", "new");
	for (const pages of [
		[stale, newcomer],
		[newcomer, stale],
	])
		expect(joinProjectPages(pages, moved.lookup).every((m) => !m.row)).toBe(
			true,
		);
	const twins = [
		project(" a ", "wrong", "Wrong"),
		project("a", "new", "Alpha"),
	];
	for (const projects of [twins, [...twins].reverse()])
		expect(indexTruthProjects({ projects }).coverage).toMatchObject({
			ambiguous: 2,
			usable: 0,
		});
});

test("rejects duplicate targets before discarding the weaker claim", async () => {
	const { joinProjectPages } =
		await import("../src/portfolio-audit/portfolio-truth.js");
	const index = indexTruthProjects({
		projects: [project("a", "new", "Alpha")],
	});
	const pages = [page("one", "Alpha"), page("two", "Renamed", "", "a")];
	for (const order of [pages, [...pages].reverse()])
		expect(joinProjectPages(order, index.lookup).map((m) => m.state)).toEqual([
			"ambiguous",
			"ambiguous",
		]);
	expect(joinProjectPages([pages[0]!], index.lookup)[0]?.state).toBe("matched");
});

test("never restores a disputed target by adding a page or repairing punctuation", async () => {
	const { joinProjectPages } =
		await import("../src/portfolio-audit/portfolio-truth.js");
	const truth = indexTruthProjects({
		projects: [
			project("a", "lab/alpha", "Alpha"),
			project("b", "beta", "Beta"),
		],
	});
	for (const pages of [
		[page("1", "Alpha"), page("2", "Alpha"), page("3", "Renamed", "", "a")],
		[
			page("1", "Alpha", "lab/alpha.", "a"),
			page("2", "Other", "lab/alpha.", "stale"),
		],
		[page("1234-5678", "Alpha", "", "a"), page("12345678", "Beta", "", "b")],
	]) {
		for (const order of [pages, [...pages].reverse()])
			expect(joinProjectPages(order, truth.lookup).every((m) => !m.row)).toBe(
				true,
			);
	}
});

test("reserves independently corroborated old paths even with a stale key", async () => {
	const { joinProjectPages } =
		await import("../src/portfolio-audit/portfolio-truth.js");
	const truth = indexTruthProjects({
		projects: [project("a", "lab/alpha", "Alpha")],
	});
	const pages = [
		page("1", "Alpha", "lab/alpha.", "stale"),
		page("2", "Renamed", "lab/alpha"),
	];
	for (const order of [pages, [...pages].reverse()])
		expect(joinProjectPages(order, truth.lookup).every((m) => !m.row)).toBe(
			true,
		);
});

test("disputed keys cannot gain authority by fallback", async () => {
	const config = await loadLocalPortfolioControlTowerConfig(
		"./config/local-portfolio-control-tower.json",
	);
	const truth = indexTruthProjects({
		projects: [
			project("a", "lab/alpha", "Alpha", "active-infra"),
			project("b", "beta", "Beta", "parked"),
			project("c", "gamma", "Gamma", "archived"),
		],
	});
	const malformed = page("bad", "Beta");
	Object.assign(malformed.properties, { "Local Path": null });
	const snapshot = buildProjectSnapshot({
		pages: [
			page("conflict", "Beta", "", "a"),
			malformed,
			page("valid", "Gamma", "gamma", "c"),
		],
		config,
		dataSourceId: "demo",
		today: "2026-01-01",
		attentionAuthority: {
			generatedAt: "2026-01-01",
			contentSha256: "demo",
			truth,
		},
	});
	expect(snapshot.projects.map((row) => row.attention_authority.state)).toEqual(
		[null, null, "archived"],
	);
	expect(truth.lookup({ key: "a", title: "Novel" }).state).toBe("matched");
	expect(truth.lookup({ title: "Alpha", path: "./lab/alpha./" }).state).toBe(
		"matched",
	);
});

test("reserves formula and multi-value claims without treating them as authority", async () => {
	const config = await loadLocalPortfolioControlTowerConfig(
		"./config/local-portfolio-control-tower.json",
	);
	const truth = indexTruthProjects({
		projects: [project("a", "alpha", " Alpha ", "active-infra")],
	});
	expect(truth.lookup({ title: "Alpha" }).state).toBe("unknown");
	expect(truth.lookup({ title: " Alpha " }).state).toBe("matched");
	const build = (pages: ReturnType<typeof page>[]) =>
		buildProjectSnapshot({
			pages,
			config,
			dataSourceId: "demo",
			today: "2026-01-01",
			attentionAuthority: {
				generatedAt: "2026-01-01",
				contentSha256: "fixture",
				truth,
			},
		}).projects.map((row) => row.attention_authority.state);
	expect(build([page("one", "Alpha")])).toEqual([null]);
	expect(build([page("one", " Alpha ")])).toEqual(["active-infra"]);
	for (const property of [
		{ type: "formula", formula: { type: "string", string: "a" } },
		{ type: "multi_select", multi_select: [{ name: "z" }, { name: "a" }] },
	]) {
		const stale = page("a", "Alpha");
		Object.assign(stale.properties, { "Project Key": property });
		const other = page("b", "Novel", "alpha");
		for (const order of [
			[stale, other],
			[other, stale],
		])
			expect(build(order)).toEqual([null, null]);
	}
});

test("reserves nested rollup options and incomplete rich-text prefixes in either order", async () => {
	const config = await loadLocalPortfolioControlTowerConfig(
		"./config/local-portfolio-control-tower.json",
	);
	const truth = indexTruthProjects({
		projects: [
			project("team-alpha", "lab/alpha", "Alpha", "active-infra"),
			project("other", "other", "Other", "parked"),
		],
	});
	for (const cell of [
		{
			type: "rollup",
			rollup: {
				array: [
					{ type: "multi_select", multi_select: [{ name: "team-alpha" }] },
				],
			},
		},
		{ type: "rich_text", has_more: true, rich_text: [{ plain_text: "team-" }] },
		{
			type: "rich_text",
			has_more: true,
			rich_text: [{ plain_text: " team-" }],
		},
		{
			type: "rich_text",
			rich_text: Array.from({ length: 25 }, (_, i) => ({
				plain_text: i === 0 ? "team-" : "",
			})),
		},
		{
			type: "rollup",
			rollup: {
				type: "array",
				array: [
					{
						type: "rich_text",
						rich_text: Array.from({ length: 25 }, (_, i) => ({
							plain_text: i === 0 ? "team-" : "",
						})),
					},
				],
			},
		},
		{
			type: "rollup",
			rollup: {
				type: "array",
				array: [{ type: "files", files: [{ name: "team-alpha" }] }],
			},
		},
		{ type: "rich_text", rich_text: [{ plain_text: "team-" }, {}] },
		{ type: "path" },
	]) {
		const incomplete = page("1", "Unclear");
		Object.assign(
			incomplete.properties,
			cell.type === "path"
				? {
						"Local Path": {
							type: "rich_text",
							has_more: true,
							rich_text: [
								{
									plain_text:
										path.resolve(
											process.env.PROJECTS_ROOT ??
												path.join(homedir(), "Projects"),
										) + "/./lab/al",
								},
							],
						},
					}
				: { "Project Key": cell },
		);
		const candidate = page("2", "Alpha", "lab/alpha");
		for (const pair of [
			[candidate, incomplete],
			[incomplete, candidate],
		]) {
			const snapshot = buildProjectSnapshot({
				pages: [...pair, page("3", "Other", "other", "other")],
				config,
				dataSourceId: "demo",
				today: "2026-01-01",
				attentionAuthority: {
					generatedAt: "2026-01-01",
					contentSha256: "demo",
					truth,
				},
			});
			expect(
				snapshot.projects.map((row) => row.attention_authority.state),
			).toEqual([null, null, "parked"]);
		}
	}
});

test("an unresolved title-only page reserves every namesake, but verified keys can coexist", async () => {
	const { joinProjectPages } =
		await import("../src/portfolio-audit/portfolio-truth.js");
	const truth = indexTruthProjects({
		projects: [
			first,
			second,
			{ identity: { path: "other", display_name: "Other" } },
		],
	});
	const a = page("1", "Twin", "", "key-a"),
		b = page("2", "Twin", "", "key-b"),
		unknown = page("3", "Twin");
	for (const order of [
		[a, unknown],
		[unknown, a],
	])
		expect(joinProjectPages(order, truth.lookup).every((m) => !m.row)).toBe(
			true,
		);
	expect(
		joinProjectPages([a, b], truth.lookup).map(
			(m) => m.row?.identity.project_key,
		),
	).toEqual(["key-a", "key-b"]);
	const partial = page("4", "Old");
	Object.assign(partial.properties, {
		"Project Key": {
			type: "rollup",
			rollup: { type: "incomplete", incomplete: {} },
		},
	});
	expect(
		joinProjectPages(
			[partial, a, page("5", "Other", "other")],
			truth.lookup,
		).map((m) => m.state),
	).toEqual(["unknown", "ambiguous", "matched"]);
});
test("blank selectors retain title claims and capped rollups are incomplete", async () => {
	const { joinProjectPages } =
		await import("../src/portfolio-audit/portfolio-truth.js");
	const truth = indexTruthProjects({
		projects: [first, second, project("extra", "elsewhere", "Other")],
	});
	const a = page("1", "Twin", "", "key-a");
	const capped = page("2", "Old");
	Object.assign(capped.properties, {
		"Project Key": {
			type: "rollup",
			rollup: {
				type: "array",
				array: Array.from({ length: 25 }, (_, i) => ({
					type: "formula",
					formula: { string: String(i) },
				})),
			},
		},
	});
	for (const disputed of [
		page("3", "Twin", "", " "),
		page("4", "Twin", " "),
		capped,
	]) {
		for (const pair of [
			[a, disputed],
			[disputed, a],
		]) {
			const matches = joinProjectPages(
				[...pair, page("5", "Other", "elsewhere")],
				truth.lookup,
			);
			expect(matches.slice(0, 2).every((m) => !m.row)).toBe(true);
			expect(matches[2]?.state).toBe(
				disputed === capped ? "ambiguous" : "matched",
			);
		}
	}
});
test("numeric claims can veto but never receive authority", async () => {
	const { joinProjectPages } =
		await import("../src/portfolio-audit/portfolio-truth.js");
	const truth = indexTruthProjects({
		projects: [
			project("42", "one", "Alpha"),
			project("other", "other", "Other"),
		],
	});
	const a = page("1", "Alpha", "one");
	const formula = page("2", "Old");
	Object.assign(formula.properties, {
		"Project Key": { type: "formula", formula: { type: "number", number: 42 } },
	});
	for (const pair of [
		[a, formula],
		[formula, a],
	]) {
		const matches = joinProjectPages(
			[...pair, page("3", "Other", "other")],
			truth.lookup,
		);
		expect(matches.slice(0, 2).every((m) => !m.row)).toBe(true);
		expect(matches[2]?.state).toBe("matched");
	}
});
test("capped nested lists and people cannot rule out a competing selector", async () => {
	const { joinProjectPages } =
		await import("../src/portfolio-audit/portfolio-truth.js");
	const truth = indexTruthProjects({ projects: [first] });
	const a = page("1", "Twin", "A-B");
	const people = {
		type: "people",
		people: Array.from({ length: 25 }, (_, i) => ({ name: "other-" + i })),
	};
	for (const field of [
		people,
		{ type: "rollup", rollup: { type: "array", array: [people] } },
	]) {
		for (const column of ["Project Key", "Local Path"]) {
			const other = page("2", "Old");
			Object.assign(other.properties, { [column]: field });
			for (const pair of [
				[a, other],
				[other, a],
			])
				expect(joinProjectPages(pair, truth.lookup).every((m) => !m.row)).toBe(
					true,
				);
		}
	}
});
test("reserve displayed unique IDs and individual complete multi-select options", async () => {
	const { joinProjectPages } =
		await import("../src/portfolio-audit/portfolio-truth.js");
	const truth = indexTruthProjects({
		projects: [project("OPS-42", "one", "Alpha"), project("42", "two", "Beta")],
	});
	const a = page("1", "Alpha", "one"),
		b = page("2", "Beta", "two"),
		other = page("3", "Old");
	for (const [field, expected] of [
		[
			{ type: "unique_id", unique_id: { prefix: "OPS", number: 42 } },
			["ambiguous", "matched"],
		],
		[
			{ type: "unique_id", unique_id: { prefix: null, number: 42 } },
			["matched", "ambiguous"],
		],
		[
			{
				type: "multi_select",
				multi_select: Array.from({ length: 25 }, (_, i) => ({
					name: i === 0 ? "OPS-42" : "other-" + i,
				})),
			},
			["ambiguous", "matched"],
		],
	] as const) {
		Object.assign(other.properties, { "Project Key": field });
		for (const pages of [
			[a, b, other],
			[other, a, b],
		]) {
			const matches = joinProjectPages(pages, truth.lookup);
			expect([
				matches[pages.indexOf(a)]?.state,
				matches[pages.indexOf(b)]?.state,
			]).toEqual(expected);
		}
	}
});
