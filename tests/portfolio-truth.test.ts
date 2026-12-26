import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, test, vi } from "vitest";
import {
	indexTruthProjects,
	parseRegistry,
	registryLabel,
	resolveTruthProject,
	activityDate,
} from "../src/portfolio-audit/portfolio-truth.js";
import {
	planTruthRows,
	activityProperties,
} from "../src/internal/notion-maintenance/create-local-project-rows-from-truth.js";
import { loadLocalPortfolioControlTowerConfig } from "../src/notion/local-portfolio-control-tower.js";
import { buildProjectSnapshot } from "../src/notion/export-project-snapshot.js";
import {
	createWorkbook,
	writeWorkbookFile,
} from "../src/workbooks/file-workbook.js";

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
	test("rejects unsafe creation before a write and can skip an existing renamed row", () => {
		const index = indexTruthProjects({ projects: [first, second, third] });
		expect(() => planTruthRows(index, [{ title: "Twin" }], [], true)).toThrow(
			/ambiguous/,
		);
		expect(() =>
			planTruthRows(index, [{ key: "key-a" }, { path: "A-B" }], [], true),
		).toThrow(/Repeated/);
		expect(() =>
			planTruthRows(index, [{ key: "key-a" }], [page("old", "Twin")], true),
		).toThrow(/ambiguous/);
		expect(() =>
			planTruthRows(
				index,
				[{ key: "key-a" }],
				[page("old", "One", "A-B"), page("copy", "Two", "A-B")],
				true,
			),
		).toThrow(/Multiple/);
		const plans = planTruthRows(
			index,
			[{ path: "A-B" }, { key: "key-b" }, { title: "Only" }],
			[page("old", "Renamed", "A-B")],
			false,
		);
		expect(plans.map((plan) => [plan.action, plan.lastActive])).toEqual([
			["skip-existing", "2024-02-29"],
			["would-create", null],
			["would-create", null],
		]);
		expect(plans.map((plan) => activityProperties(plan.project))).toEqual([
			{ "Last Active": { date: { start: "2024-02-29" } } },
			{},
			{},
		]);
		for (const bad of [
			null,
			undefined,
			0,
			"2026-02-29",
			"2025-04-31T14:00:00Z",
			"yesterday",
			"2024-02-29 junk",
		])
			expect(activityDate(bad)).toBeNull();
	});
	test("retains exact registry labels, refuses duplicates, and counts malformed rows", () => {
		const truth = indexTruthProjects({ projects: [first, second] });
		const registry = parseRegistry(
			[
				"| Project | Status | Tool | Context Quality | Notes |",
				"|---|---|---|---|---|",
				" | Twin [A-B] | active | CLI | full | A\\|B |",
				"| Twin [AB] | parked | IDE | minimum | ok |",
				"| Echo | active | CLI | full | |",
				"| Echo | parked | CLI | full | |",
				"| Broken | parked | CLI | full | |",
				"| Broken |  | CLI | full | |",
				"| Short | active |",
				"| | | | | |",
			].join("\n"),
		);
		expect(registry.coverage).toEqual({
			rows: 8,
			unique: 2,
			ambiguous: 3,
			malformed: 3,
		});
		expect(
			truth.rows.map((row) => registry.get(registryLabel(truth, row))?.status),
		).toEqual(["active", "parked"]);
		expect(registry.get("Twin [A-B]")?.notes).toBe("A|B");
		for (const label of ["Echo", "Broken", "Twin", "twinab"])
			expect(registry.get(label)).toBeUndefined();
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

test("joins structured truth to the inventory by path, without a report or synthetic dates", async () => {
	const root = await mkdtemp(join(tmpdir(), "portfolio-identity-"));
	try {
		vi.stubEnv("PROJECTS_ROOT", root);
		vi.stubEnv("PORTFOLIO_GENERATION_ROOT", join(root, ".generation"));
		const legacyPath = join(root, "truth.json");
		vi.stubEnv("PORTFOLIO_TRUTH_PATH", legacyPath);
		vi.resetModules();
		const { buildProjectIntelligenceDataset, joinIntelligencePages } =
			await import("../src/portfolio-audit/project-intelligence.js");
		for (const name of ["A-B", "AB", "Other"]) await mkdir(join(root, name));
		await writeFile(
			legacyPath,
			JSON.stringify({ projects: [first, second, third, null] }),
		);
		await writeFile(
			join(root, "project-registry.md"),
			"| Project | Status |\n|---|---|\n| Twin [A-B] | active |\n| Twin [AB] | parked |",
		);
		async function workbook(headers: string[], sheet = "Projects") {
			const book = createWorkbook();
			book
				.addWorksheet(sheet)
				.addRows([headers, ["A-B", "Running"], ["AB", "Hold"], ["", "x"]]);
			await writeWorkbookFile(book, join(root, "PORTFOLIO-AUDIT-REPORT.xlsx"));
		}
		await workbook(["Project Name", "Status"]);
		const { projects, scope } = await buildProjectIntelligenceDataset();
		expect(scope.sourceCoverage).toMatchObject({
			source: "legacy",
			truth: { rows: 4, matched: 2, outsideInventory: 1, unknown: 1 },
			registry: { rows: 2, unique: 2, matched: 2 },
			workbook: { rows: 3, unique: 2, malformed: 1, matched: 2 },
		});
		expect(scope.unmatchedAudited).toEqual(["Other"]);
		const pages = [
			page("a", "Renamed", "A-B"),
			page("b", "Twin", "AB"),
			page("x", "Twin"),
			page("y", "Other", "Other"),
		];
		const matches = joinIntelligencePages(pages, projects);
		expect(matches.map((m) => m.state)).toEqual([
			"matched",
			"matched",
			"ambiguous",
			"unknown",
		]);
		expect(matches[0]?.row).toMatchObject({
			registryStatus: "active",
			canonicalSummary: "Purpose key-a",
			canonicalNotes: "",
			canonicalStatus: "Running",
			stack: "Rust",
			lastActive: "2024-02-29",
		});
		expect(matches[1]?.row).toMatchObject({
			registryStatus: "parked",
			canonicalStatus: "Hold",
			lastActive: "",
			momentum: "Unknown",
		});
		expect(
			joinIntelligencePages([pages[0]!, pages[0]!], projects).map(
				(m) => m.state,
			),
		).toEqual(["ambiguous", "ambiguous"]);
		await writeFile(
			legacyPath,
			JSON.stringify({
				projects: [project("x", "A-B", "AB"), project("y", "AB", "A-B")],
			}),
		);
		const swappedBook = createWorkbook();
		swappedBook.addWorksheet("Projects").addRows([
			["Project Name", "Status", "Notes"],
			["AB", "Hold", "private-a"],
			["A-B", "Running", "private-b"],
		]);
		await writeWorkbookFile(
			swappedBook,
			join(root, "PORTFOLIO-AUDIT-REPORT.xlsx"),
		);
		const swapped = await buildProjectIntelligenceDataset();
		expect(swapped.scope.sourceCoverage.workbook.matched).toBe(0);
		expect(
			swapped.projects.every(
				(row) => !row.canonicalNotes && !row.canonicalStatus,
			),
		).toBe(true);
		await workbook(["Name", "Status"]);
		await expect(buildProjectIntelligenceDataset()).rejects.toThrow(
			/lacks Project Name/,
		);
		await workbook(["Project Name", "Project Name"]);
		await expect(buildProjectIntelligenceDataset()).rejects.toThrow(
			/Duplicate/,
		);
		await workbook(["Project Name"], "Different");
		await expect(buildProjectIntelligenceDataset()).rejects.toThrow(
			/Projects sheet/,
		);
		await workbook(["Project Name", "Status"]);
		await writeFile(legacyPath, JSON.stringify({ projects: [third] }));
		await expect(buildProjectIntelligenceDataset()).rejects.toThrow(
			/No portfolio truth paths/,
		);
	} finally {
		vi.unstubAllEnvs();
		vi.resetModules();
		await rm(root, { recursive: true, force: true });
	}
});

test("withholds future activity until a valid observation arrives", () => {
	const properties = (day: string) =>
		activityProperties(
			indexTruthProjects(
				{ projects: [project("k", "p", "One", "parked", day)] },
				"2024-02-29",
			).rows[0]!,
		);
	expect(properties("2099-01-01")).toEqual({});
	expect(properties("2024-03-01")).toEqual({});
	expect(properties("2024-02-29")).toEqual({
		"Last Active": { date: { start: "2024-02-29" } },
	});
});

test("keeps path spaces and rejects mixed workbook duplicates", async () => {
	const root = await mkdtemp(join(tmpdir(), "portfolio-labels-"));
	try {
		vi.stubEnv("PROJECTS_ROOT", root);
		vi.stubEnv("PORTFOLIO_GENERATION_ROOT", join(root, ".generation"));
		const file = join(root, "truth.json");
		vi.stubEnv("PORTFOLIO_TRUTH_PATH", file);
		vi.resetModules();
		const { buildProjectIntelligenceDataset, joinIntelligencePages } =
			await import("../src/portfolio-audit/project-intelligence.js");
		for (const p of ["demo", "demo ", "other"]) await mkdir(join(root, p));
		await writeFile(
			file,
			JSON.stringify({
				projects: [
					project("k-a", "demo ", "Alpha"),
					project("k-b", "demo", "Beta"),
					project("k-c", "other", "Gamma"),
				],
			}),
		);
		await writeFile(
			join(root, "project-registry.md"),
			"| Project | Status |\n|---|---|\n| Gamma | active |",
		);
		const book = createWorkbook();
		book.addWorksheet("Projects").addRows([
			["Project Name", "Notes"],
			["Alpha", "unsafe"],
			[
				{ richText: [{ text: "Al" }, { text: "pha", font: { bold: true } }] },
				"unsafe",
			],
			["Beta", "unsafe"],
			[{ formula: '"Beta"', result: "Beta" }, "unsafe"],
			[{ richText: [{ text: "other", font: { bold: true } }] }, "safe"],
		]);
		await writeWorkbookFile(book, join(root, "PORTFOLIO-AUDIT-REPORT.xlsx"));
		const { projects, scope } = await buildProjectIntelligenceDataset();
		expect(scope.sourceCoverage.workbook).toMatchObject({
			rows: 5,
			unique: 1,
			ambiguous: 3,
			malformed: 1,
			matched: 1,
		});
		const rows = joinIntelligencePages(
			[
				page("a", "Renamed", "demo "),
				page("b", "Renamed", "demo"),
				page("c", "Gamma", "other"),
			],
			projects,
		);
		expect(
			rows.map((m) => [
				m.row?.projectKey,
				m.row?.localPath,
				m.row?.canonicalNotes,
			]),
		).toEqual([
			["k-a", "demo ", ""],
			["k-b", "demo", ""],
			["k-c", "other", "safe"],
		]);
	} finally {
		vi.unstubAllEnvs();
		vi.resetModules();
		await rm(root, { recursive: true, force: true });
	}
});

test("uses Pacific dates across UTC midnight and respects date-only fields", () => {
	for (const input of [
		"2026-12-25T23:59:59Z",
		"2026-12-26T02:00:00Z",
		"2026-12-26T07:59:59+00:00",
		"2026-12-25",
	])
		expect(activityDate(input, "2026-12-25")).toBe("2026-12-25");
	expect(activityDate("2026-12-26T08:00:00Z", "2026-12-25")).toBeNull();
});

test("backfill binds the key and path together and refuses unreadable selectors", async () => {
	const { identityBackfill } =
		await import("../src/internal/notion-maintenance/fill-empty-local-project-fields.js");
	const { joinProjectPages } =
		await import("../src/portfolio-audit/portfolio-truth.js");
	const before = page("p", "Alpha");
	const target = { projectKey: "a", relativePath: "old" };
	const patch = identityBackfill(before, target);
	expect(Object.keys(patch).sort()).toEqual(["Local Path", "Project Key"]);
	expect(
		identityBackfill(
			{
				...before,
				properties: { "Local Path": before.properties["Local Path"] },
			},
			target,
		),
	).toEqual({});
	const result = page(
		"p",
		"Alpha",
		patch["Local Path"]!.rich_text[0]!.text.content,
		patch["Project Key"]!.rich_text[0]!.text.content,
	);
	const moved = indexTruthProjects({
		projects: [project("a", "new", "Alpha"), project("b", "old", "Beta")],
	});
	expect(joinProjectPages([result], moved.lookup)).toEqual([
		{ state: "unknown" },
	]);
	const incompatible = {
		...result,
		properties: {
			...result.properties,
			"Project Key": { type: "select", select: { name: "a" } },
		},
	};
	expect(joinProjectPages([incompatible], moved.lookup)).toEqual([
		{ state: "unknown" },
	]);
	try {
		const root = join(tmpdir(), "projects");
		vi.stubEnv("PROJECTS_ROOT", root + "/");
		const original = indexTruthProjects({
			projects: [project("a", "old", "Alpha")],
		});
		expect(
			joinProjectPages(
				[page("p", "Alpha", join(root, "old"), "a")],
				original.lookup,
			)[0]?.state,
		).toBe("matched");
	} finally {
		vi.unstubAllEnvs();
	}
});

test("retains competing titles, invalid keys, and stable registry column positions", () => {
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
	const registry = parseRegistry(
		"| Project | Status | Tool | Notes |\n|---|---|---|---|\n| A | active | Project | Status |\n| B | parked | C | ok |",
	);
	expect(registry.get("B")?.status).toBe("parked");
	expect(registry.get("C")).toBeUndefined();
	expect(
		parseRegistry("| Project | Status |\n| A | active |\n| B | parked |").get(
			"B",
		),
	).toBeUndefined();
});

test("backdated field plans withhold future activity and its description", async () => {
	const { backfillActivity } =
		await import("../src/internal/notion-maintenance/fill-empty-local-project-fields.js");
	const empty = { lastActive: "", currentState: "" };
	const later = { ...empty, lastActive: "2024-12-20" };
	for (const live of [empty, later])
		expect(backfillActivity(live, later, "2024-12-01")).toEqual({
			lastActive: "",
			lastMeaningfulWork: "",
		});
	expect(
		backfillActivity(empty, later, "2024-12-20").lastMeaningfulWork,
	).toContain("2024-12-20");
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

test("repairs a legacy sentence path only with corroboration and no exact match", async () => {
	const { identityBackfill, buildDateProperties } =
		await import("../src/internal/notion-maintenance/fill-empty-local-project-fields.js");
	const { joinProjectPages } =
		await import("../src/portfolio-audit/portfolio-truth.js");
	const old = page("p", "Alpha", "lab/demo.");
	const original = project("a", "lab/demo", "Alpha");
	const truth = indexTruthProjects({ projects: [original] });
	const match = joinProjectPages([old], truth.lookup)[0]!;
	expect(match.state).toBe("matched");
	const patch = identityBackfill(old, {
		relativePath: match.row!.identity.path,
		projectKey: match.row!.identity.project_key,
	});
	const renewed = page(
		"p",
		"Alpha",
		patch["Local Path"]!.rich_text[0]!.text.content,
		patch["Project Key"]!.rich_text[0]!.text.content,
	);
	expect(joinProjectPages([renewed], truth.lookup)[0]?.state).toBe("matched");
	expect(truth.lookup({ path: "lab/demo." }).state).toBe("unknown");
	const dotted = indexTruthProjects({
		projects: [original, project("b", "lab/demo.", "Beta")],
	});
	expect(dotted.lookup({ path: "lab/demo." }).row?.identity.project_key).toBe(
		"b",
	);
	expect(joinProjectPages([old], dotted.lookup)[0]?.row).toBeUndefined();
	const plan = (...days: string[]) =>
		buildDateProperties("", "2024-12-01", {
			buildSessions: days.map((sessionDate) => ({ sessionDate })),
			workflowRuns: [{ occurredAt: "2024-12-20" }],
		});
	expect(plan("2024-11-30", "2024-12-20")).toEqual({
		"Last Build Session Date": { date: { start: "2024-11-30" } },
	});
	expect(plan("2024-12-20", "2024-02-30")).toEqual({});
});
