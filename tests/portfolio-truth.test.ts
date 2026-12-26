import { loadLocalPortfolioControlTowerConfig } from "../src/notion/local-portfolio-control-tower.js";
import { buildProjectSnapshot } from "../src/notion/export-project-snapshot.js";
import { vi } from "vitest";
// These unit tests exercise inline matching. Reader tests verify issuance.
vi.mock("../src/portfolio-audit/project-page-proof.js", () => ({
	pageProof: () => "inline",
	completeInventory: () => true,
}));
import { homedir } from "node:os";
import path from "node:path";
import { describe, expect, test } from "vitest";
import {
	indexTruthProjects,
	resolveTruthProject,
} from "../src/portfolio-audit/portfolio-truth.js";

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
		properties: {
			Name: { type: "title", title: [{ plain_text: title }] },
			"Local Path": rich(path),
			"Project Key": rich(key),
		},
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
	expect(snapshot.projects.map((row) => row.attention_authority.state)).toEqual(
		[null, null, null, null, null, null],
	);
	expect(
		snapshot.projects.every(
			(row) => row.attention_authority.status === "authority_unavailable",
		),
	).toBe(true);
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
	for (const unreadable of [true, false]) {
		const malformed = page("bad", "Beta");
		if (unreadable) Object.assign(malformed.properties, { "Local Path": null });
		else Reflect.deleteProperty(malformed.properties, "Local Path");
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
		expect(
			snapshot.projects.map((row) => row.attention_authority.state),
		).toEqual([null, null, unreadable ? null : "archived"]);
	}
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

test("rejects incompatible rollups and reserves incomplete text prefixes in either order", async () => {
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
				type: "array",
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
			).toEqual([null, null, cell.type === "rollup" ? null : "parked"]);
		}
	}
});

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
			ambiguous: 0,
			unknown: 1,
			usable: 1,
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
test("renamed titles, whitespace at truncation and unsupported selector values reserve claims", async () => {
	const { joinProjectPages } =
		await import("../src/portfolio-audit/portfolio-truth.js");
	const truth = indexTruthProjects({
		projects: [
			project("team-alpha", "a", "Alpha"),
			project("beta", "b", "Beta"),
		],
	});
	const a = page("1", "New Alpha", "", "team-alpha"),
		b = page("2", "Beta", "b");
	const capped = page("4", "Old");
	Object.assign(capped.properties, {
		"Project Key": {
			type: "rich_text",
			rich_text: Array.from({ length: 25 }, (_, i) => ({
				plain_text: i === 0 ? "team-alpha " : "",
			})),
		},
	});
	for (const column of ["Project Key", "Local Path"]) {
		const unsupported = page("5", "Old");
		Object.assign(unsupported.properties, {
			[column]: {
				type: "rollup",
				rollup: { type: "unsupported", unsupported: {} },
			},
		});
		for (const claim of [page("3", "New Alpha"), capped, unsupported]) {
			for (const pair of [
				[claim, a],
				[a, claim],
			]) {
				const matches = joinProjectPages([...pair, b], truth.lookup);
				expect(matches.slice(0, 2).every((m) => !m.row)).toBe(true);
				expect(matches[2]?.state).toBe(
					claim === unsupported ? "ambiguous" : "matched",
				);
			}
		}
	}
});
test("canonicalize indexed paths for claims and reject flagged keys before fallback", async () => {
	const { joinProjectPages, indexIdentities } =
		await import("../src/portfolio-audit/portfolio-truth.js");
	const index = indexIdentities(
		[{ key: "a", title: "Alpha", path: "./repo/" }],
		(r) => r,
	);
	expect(index.lookup({ invalidKey: true, path: "repo" }).state).toBe(
		"unknown",
	);
	expect(index.lookup({ invalidKey: true, title: "Alpha" }).state).toBe(
		"unknown",
	);
	const one = page("1", "Renamed", "repo");
	const partial = page("2", "Other", "rep");
	Object.assign(partial.properties["Local Path"], { has_more: true });
	const person = page("3", "Other");
	Object.assign(person.properties, {
		"Project Key": { type: "people", people: [{ object: "user", id: "123" }] },
	});
	for (const competing of [
		partial,
		person,
		page("4", "Alpha", "repo.", "stale"),
	]) {
		for (const pair of [
			[one, competing],
			[competing, one],
		]) {
			expect(
				joinProjectPages(pair, index.lookup)[pair.indexOf(one)]?.state,
			).toBe("ambiguous");
		}
	}
});
test("identity depends on canonical paths, not reference equality or row truthiness", async () => {
	const { joinProjectPages, indexIdentities } =
		await import("../src/portfolio-audit/portfolio-truth.js");
	const numbered = indexIdentities([0], () => ({
		key: "zero",
		title: "Zero",
		path: "zero",
	}));
	expect(numbered.lookup({ key: "zero" })).toMatchObject({
		state: "matched",
		row: 0,
	});
	const truth = indexTruthProjects({
		projects: [project("bad", "a\0b", "Bad"), project("a", "repo", "Alpha")],
	});
	expect(truth.lookup({ key: "bad" }).state).toBe("unknown");
	const copy = (id: Parameters<typeof truth.lookup>[0]) => {
		const match = truth.lookup(id);
		return match.state === "matched"
			? { ...match, row: { ...match.row } }
			: match;
	};
	const a = page("1", "Alpha"),
		b = page("2", "Renamed", "", "a");
	for (const pair of [
		[a, b],
		[b, a],
	])
		expect(joinProjectPages(pair, copy).map((m) => m.state)).toEqual([
			"ambiguous",
			"ambiguous",
		]);
});
test("partial selectors reserve only possible targets, with exact dotted paths first", async () => {
	const { joinProjectPages } =
		await import("../src/portfolio-audit/portfolio-truth.js");
	const truth = indexTruthProjects({
		projects: [
			project("key-a", "repo", "Twin"),
			project("key-b", "repo.", "Twin"),
		],
	});
	const a = page("1", "Twin", "", "key-a"),
		b = page("2", "Twin", "", "key-b");
	const partialKey = page("3", "Twin", "", "key-b"),
		partialPath = page("4", "Twin", "repo.");
	Object.assign(partialKey.properties["Project Key"], { has_more: true });
	Object.assign(partialPath.properties["Local Path"], { has_more: true });
	for (const partial of [partialKey, partialPath]) {
		for (const pages of [
			[a, b, partial],
			[partial, b, a],
		]) {
			const result = joinProjectPages(pages, truth.lookup);
			expect(result[pages.indexOf(a)]?.state).toBe("matched");
			expect(result[pages.indexOf(b)]?.state).toBe("ambiguous");
			expect(result[pages.indexOf(partial)]?.state).toBe("unknown");
		}
	}
});
test("only complete, independent claimant titles corroborate punctuation", async () => {
	const { joinProjectPages } =
		await import("../src/portfolio-audit/portfolio-truth.js");
	const truth = indexTruthProjects({
		projects: [project("a", "repo", "Alpha")],
	});
	const a = page("1", "Alpha", "repo");
	for (const title of ["Old", "Alpha"]) {
		const partial = page("2", title, "repo.");
		Object.assign(partial.properties["Local Path"], { has_more: true });
		for (const pages of [
			[partial, a],
			[a, partial],
		])
			expect(
				joinProjectPages(pages, truth.lookup)[pages.indexOf(a)]?.state,
			).toBe(title === "Old" ? "matched" : "ambiguous");
	}
	for (const path of ["", "repo."]) {
		const truncated = page("3", "Alpha", path);
		Object.assign(truncated.properties, {
			Name: { type: "title", has_more: true, title: [{ plain_text: "Alpha" }] },
		});
		expect(joinProjectPages([truncated], truth.lookup)[0]?.state).toBe(
			"unknown",
		);
		expect(joinProjectPages([truncated, a], truth.lookup)[1]?.state).toBe(
			"ambiguous",
		);
	}
});
test("canonical paths stay exact and invalid selectors cannot fall back", async () => {
	const { indexIdentities } =
		await import("../src/portfolio-audit/portfolio-truth.js");
	const index = indexIdentities([0], () => ({
		path: "./repo/",
		key: "key",
		title: "Alpha",
	}));
	expect(index.lookup({ path: "repo" })).toMatchObject({
		state: "matched",
		row: 0,
		identity: { path: "repo" },
	});
	expect(index.lookup({ invalidKey: true, path: "repo" }).state).toBe(
		"unknown",
	);
	expect(
		indexTruthProjects({ projects: [project("a", "a\0b", "Bad")] }).lookup({
			key: "a",
		}).state,
	).toBe("unknown");
});
test("the exact supplied path stays reserved after punctuation repair", async () => {
	const { joinProjectPages } =
		await import("../src/portfolio-audit/portfolio-truth.js");
	const truth = indexTruthProjects({
		projects: [project("a", "repo", "Alpha")],
	});
	const a = page("1", "Alpha", "repo.");
	expect(joinProjectPages([a], truth.lookup)[0]?.state).toBe("matched");
	for (const value of ["repo.", "./repo./", "repo./"]) {
		const b = page("2", "Old", value);
		Object.assign(b.properties["Local Path"], { has_more: true });
		for (const pages of [
			[a, b],
			[b, a],
		])
			expect(
				joinProjectPages(pages, truth.lookup)[pages.indexOf(a)]?.state,
			).toBe("ambiguous");
	}
});
test("only omitted selectors permit title fallback and exact dotted paths win", () => {
	const plain = project("a", "repo", "Alpha"),
		dotted = project("b", "repo.", "Beta");
	const single = indexTruthProjects({ projects: [plain] });
	for (const selector of [
		{ key: "" },
		{ key: " " },
		{ key: " a" },
		{ path: "" },
	])
		expect(single.lookup({ ...selector, title: "Alpha" }).state).toBe(
			"unknown",
		);
	expect(single.lookup({ title: "Alpha" }).state).toBe("matched");
	expect(single.lookup({ path: "repo." }).state).toBe("unknown");
	for (const evidence of [{ key: "a" }, { title: "Alpha" }]) {
		expect(single.lookup({ path: "repo.", ...evidence }).state).toBe("matched");
		const both = indexTruthProjects({ projects: [plain, dotted] });
		expect(both.lookup({ path: "repo." }).row?.identity.project_key).toBe("b");
		expect(both.lookup({ path: "repo.", ...evidence }).state).toBe("unknown");
	}
});
test("malformed stored keys remain unknown for every selector", async () => {
	const { indexIdentities } =
		await import("../src/portfolio-audit/portfolio-truth.js");
	for (const key of ["a\0b", " a", "a ", ""]) {
		const truth = indexTruthProjects({
			projects: [project(key, "repo", "Alpha")],
		});
		const direct = indexIdentities([1], () => ({
			key,
			path: "repo",
			title: "Alpha",
		}));
		expect(truth.coverage.unknown).toBe(1);
		for (const query of [{ key }, { path: "repo" }, { title: "Alpha" }]) {
			expect(truth.lookup(query).state).toBe("unknown");
			expect(direct.lookup(query).state).toBe("unknown");
		}
	}
});
test("invalid stored keys cannot alias a canonical one and present selectors are validated", () => {
	const a = project("a", "repo", "Alpha"),
		b = project(" a", "bad", "Bad");
	for (const projects of [
		[a, b],
		[b, a],
	]) {
		const truth = indexTruthProjects({ projects });
		expect(truth.coverage).toMatchObject({
			usable: 1,
			unknown: 1,
			ambiguous: 0,
		});
		expect(truth.lookup({ key: "a" }).state).toBe("matched");
		expect(truth.lookup({ path: "repo" }).state).toBe("matched");
		for (const field of ["key", "path"])
			expect(truth.lookup({ title: "Alpha", [field]: undefined }).state).toBe(
				"unknown",
			);
		expect(truth.lookup({ title: "Alpha" }).state).toBe("matched");
	}
});
test("blank titles never grant matches in the direct index", async () => {
	const { indexIdentities } =
		await import("../src/portfolio-audit/portfolio-truth.js");
	const index = indexIdentities([" ", "Alpha "], (title) => ({
		title,
		path: "repo-" + title,
	}));
	expect(index.lookup({ title: " " }).state).toBe("unknown");
	expect(index.lookup({ title: "Alpha" }).state).toBe("unknown");
	expect(index.lookup({ title: "Alpha " }).state).toBe("matched");
});
test("a last-resort title must be unique in both inventories", async () => {
	const { joinProjectPages } =
		await import("../src/portfolio-audit/portfolio-truth.js");
	const truth = indexTruthProjects({
		projects: [project("a", "one", "Alpha"), project("b", "two", "Beta")],
	});
	const conflict = page("1", "Beta", "", "a"),
		weak = page("2", "Beta");
	for (const pages of [
		[weak, conflict],
		[conflict, weak],
	])
		expect(joinProjectPages(pages, truth.lookup).every((m) => !m.row)).toBe(
			true,
		);
});
test("even keyed title previews prevent a title-only match and unreadable types reserve claims", async () => {
	const { joinProjectPages } =
		await import("../src/portfolio-audit/portfolio-truth.js");
	const truth = indexTruthProjects({
		projects: [project("a", "one", "Alpha"), project("b", "two", "Beta")],
	});
	const a = page("1", "Alpha"),
		keyed = page("1", "Alpha", "", "a"),
		preview = page("2", "Al", "", "b");
	Object.assign(preview.properties, {
		Name: { type: "title", has_more: true, title: [{ plain_text: "Al" }] },
	});
	for (const pair of [
		[a, preview],
		[preview, a],
	])
		expect(joinProjectPages(pair, truth.lookup)[pair.indexOf(a)]?.state).toBe(
			"ambiguous",
		);
	expect(joinProjectPages([keyed, preview], truth.lookup)[0]?.state).toBe(
		"matched",
	);
	for (const column of ["Project Key", "Local Path"]) {
		const bad = page("3", "Old");
		Object.assign(bad.properties, { [column]: { type: 42 } });
		for (const pair of [
			[keyed, bad],
			[bad, keyed],
		])
			expect(
				joinProjectPages(pair, truth.lookup)[pair.indexOf(keyed)]?.state,
			).toBe("ambiguous");
	}
});
test("schema drift makes the affected selector column unavailable, never an empty claim", async () => {
	const { joinProjectPages } =
		await import("../src/portfolio-audit/portfolio-truth.js");
	const truth = indexTruthProjects({
		projects: [project("a", "one", "Alpha")],
	});
	const a = page("1", "Alpha", "one", "a"),
		other = page("2", "Old");
	for (const field of [
		null,
		{ type: "formula" },
		{
			type: "verification",
			verification: { state: "verified" },
			has_more: true,
		},
		{ type: "created_time", created_time: null },
		{ type: "last_edited_time", last_edited_time: null },
		{ type: "rollup", rollup: { function: "show_original" } },
		{ type: "rich_text", rich_text: [], unsupported: {} },
	]) {
		for (const column of ["Project Key", "Local Path"]) {
			const bad = page("2", "Old");
			Object.assign(bad.properties, { [column]: field });
			for (const pair of [
				[a, bad],
				[bad, a],
			]) {
				const results = joinProjectPages(pair, truth.lookup);
				expect(results[pair.indexOf(a)]?.state).toBe("ambiguous");
				expect(results[pair.indexOf(bad)]?.state).toBe("unknown");
			}
		}
	}
	expect(joinProjectPages([a, other], truth.lookup)[0]?.state).toBe("matched");
});
test("recover exact property spelling when the ordinary reader trims the flattened title", async () => {
	const { joinProjectPages, pageIdentity } =
		await import("../src/portfolio-audit/portfolio-truth.js");
	const truth = indexTruthProjects({
		projects: [
			project("a", "one", " Alpha "),
			project("b", "two", "Alpha"),
			project("c", "three", "Other"),
		],
	});
	const a = page("1", "Alpha");
	Object.assign(a.properties, {
		Name: { type: "title", title: [{ plain_text: " Alpha " }] },
	});
	expect(pageIdentity(a)?.title).toBe(" Alpha ");
	expect(
		joinProjectPages(
			[a, page("2", "Alpha"), page("3", "Other")],
			truth.lookup,
		).map((m) => m.row?.identity.project_key),
	).toEqual(["a", "b", "c"]);
});
test("absent columns allow remaining exact selectors and malformed fragments do not coerce", async () => {
	const { joinProjectPages } =
		await import("../src/portfolio-audit/portfolio-truth.js");
	const truth = indexTruthProjects({
		projects: [project("a", "one", "Alpha"), project("b", "two", "Beta")],
	});
	const a = page("1", "Alpha", "one", "a");
	const cases: Array<Record<string, (typeof a.properties)["Local Path"]>> = [
		{},
		{ "Local Path": a.properties["Local Path"] },
		{ "Project Key": a.properties["Project Key"] },
	];
	for (const properties of cases) {
		expect(
			joinProjectPages(
				[{ ...a, properties: { ...properties, Name: a.properties.Name } }],
				truth.lookup,
			)[0]?.state,
		).toBe("matched");
	}
	const malformed = page("3", "Al");
	Object.assign(malformed.properties, {
		Name: {
			type: "title",
			title: [{ plain_text: "Al" }, { plain_text: { toString: null } }],
		},
	});
	const b = page("2", "Beta");
	for (const pages of [
		[a, malformed, b],
		[b, malformed, a],
	]) {
		const result = joinProjectPages(pages, truth.lookup);
		expect(result[1]?.state).toBe("unknown");
		expect(result[pages.indexOf(a)]?.state).toBe("ambiguous");
		expect(result[pages.indexOf(b)]?.state).toBe("matched");
	}
});
test("malformed rich text keeps its readable prefix in either selector column", async () => {
	const { joinProjectPages } =
		await import("../src/portfolio-audit/portfolio-truth.js");
	const truth = indexTruthProjects({
		projects: [
			project("alpha", "alpha", "Alpha"),
			project("beta", "beta", "Beta"),
		],
	});
	const a = page("1", "Alpha", "alpha"),
		b = page("2", "Beta", "beta");
	for (const column of ["Project Key", "Local Path"]) {
		const bad = page("3", "Old");
		Object.assign(bad.properties, {
			[column]: {
				type: "rich_text",
				rich_text: [{ plain_text: "al" }, { plain_text: 42 }],
			},
		});
		for (const pages of [
			[a, b, bad],
			[bad, b, a],
		]) {
			const matches = joinProjectPages(pages, truth.lookup);
			expect(matches[pages.indexOf(a)]?.state).toBe("ambiguous");
			expect(matches[pages.indexOf(b)]?.state).toBe("matched");
			expect(matches[pages.indexOf(bad)]?.state).toBe("unknown");
		}
	}
});
test("a hidden mention cannot erase a competing prefix", async () => {
	const { joinProjectPages, selectorText } =
		await import("../src/portfolio-audit/portfolio-truth.js");
	const truth = indexTruthProjects({
		projects: [
			project("team-alpha", "team-alpha", "Alpha"),
			project("other", "other", "Other"),
		],
	});
	const a = page("1", "Alpha", "team-alpha");
	for (const column of ["Project Key", "Local Path"]) {
		const bad = page("2", "Old");
		Object.assign(bad.properties, {
			[column]: {
				type: "rich_text",
				rich_text: Array.from({ length: 26 }, (_, i) => ({
					type: "mention",
					mention: { type: "user", user: { id: "1".repeat(32) } },
					plain_text: i === 0 ? "team-" : i === 25 ? "Anonymous" : "",
				})),
			},
		});
		const other = page("3", "Other", "other");
		expect(selectorText(bad, column as "Local Path" | "Project Key")).toEqual({
			complete: false,
			text: "team-",
		});
		for (const pair of [
			[a, bad, other],
			[other, bad, a],
		]) {
			const matches = joinProjectPages(pair, truth.lookup);
			expect(matches[pair.indexOf(a)]?.state).toBe("ambiguous");
			expect(matches[pair.indexOf(other)]?.state).toBe("matched");
		}
	}
});
test("a flattened title alone cannot prove a page match", async () => {
	const { pageIdentity, joinProjectPages } =
		await import("../src/portfolio-audit/portfolio-truth.js");
	const truth = indexTruthProjects({
		projects: [project("a", "one", "Alpha")],
	});
	const full = page("1", "Alpha");
	for (const properties of [
		{},
		{ ...full.properties, Other: full.properties.Name },
	]) {
		const detached = { ...full, properties };
		expect(pageIdentity(detached)).toBeUndefined();
		const result = joinProjectPages([detached], truth.lookup);
		expect(result).toHaveLength(1);
		expect(result[0]?.state).not.toBe("matched");
	}
});

// Synthetic records test formatting separately from reader issuance.
vi.mock(
	import("../src/notion/local-portfolio-control-tower-live.js"),
	async (original) => ({
		...(await original()),
		snapshotPages: (pages) => ({
			pages,
			observedAt: "2026-07-12T10:00:00.000Z",
		}),
	}),
);
