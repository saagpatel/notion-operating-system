import fs from "node:fs/promises";
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { expect, test, vi } from "vitest";
import { indexTruthProjects } from "../src/portfolio-audit/portfolio-truth.js";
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
			archived: false,
			activity_status: attention === "active-infra" ? "active" : "stale",
			last_meaningful_activity_at: date,
			stack: ["Rust"],
		},
	};
}

function page(id: string, title: string, path = "", key = "") {
	const rich = (plain_text: string) => ({
		type: "rich_text",
		rich_text: plain_text
			? [{ plain_text, type: "text", text: { content: plain_text } }]
			: [],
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
			"| Project | Status |\n|---|---|\n| Twin [A-B] | ignored |\n| Twin [AB] | parked |",
		);
		async function workbook(headers: string[], sheet = "Projects") {
			const book = createWorkbook();
			book
				.addWorksheet(sheet)
				.addRows([
					headers,
					["A-B", "Running", "key-a"],
					["AB", "Hold", "key-b"],
					["", "x"],
				]);
			await writeWorkbookFile(book, join(root, "PORTFOLIO-AUDIT-REPORT.xlsx"));
		}
		await workbook(["Project Name", "Status", "Project Key"]);
		await writeFile(
			join(root, "PORTFOLIO-AUDIT-REPORT.md"),
			"### 54 A-B\n**Summary:** wrong numeric heading\n### A-B\n**Path**: AB\n**Summary:** wrong path",
		);
		await writeFile(
			legacyPath,
			JSON.stringify({
				generated_at: "2024-02-28T12:00:00Z",
				projects: [first],
			}),
		);
		vi.useFakeTimers({ toFake: ["Date"] });
		try {
			for (const day of ["2024-02-28", "2024-03-01"]) {
				vi.setSystemTime(new Date(day + "T18:00:00Z"));
				expect(
					(await buildProjectIntelligenceDataset()).projects.find(
						(row) => row.projectKey === "key-a",
					)?.lastActive,
				).toBe("");
			}
		} finally {
			vi.useRealTimers();
		}
		await writeFile(
			legacyPath,
			JSON.stringify({ projects: [first, second, third, null] }),
		);
		const { verifiedSelections } =
			await import("../src/internal/notion-maintenance/fill-empty-local-project-fields.js");
		for (const stack of [
			["Rust", null],
			["Rust", "Go"],
		]) {
			await writeFile(
				legacyPath,
				JSON.stringify({
					projects: [
						{
							...first,
							declared: { ...first.declared, category: " Tools" },
							derived: { ...first.derived, stack },
						},
					],
				}),
			);
			const candidate = (await buildProjectIntelligenceDataset()).projects.find(
				(row) => row.projectKey === "key-a",
			)!;
			expect(candidate.verifiedStack).toBe(stack[1] ? "Rust, Go" : "");
			expect(candidate.verifiedCategory).toBe(" Tools");
			expect(
				verifiedSelections(
					{
						...page("a", "Example"),
						properties: {
							Category: { id: "cat", type: "select", select: null },
						},
					},
					candidate,
					{
						id: "fixture",
						properties: {
							Category: {
								id: "cat",
								type: "select",
								select: { options: [{ id: "one", name: "Tools" }] },
							},
						},
					},
				),
			).toEqual({});
		}
		await writeFile(
			legacyPath,
			JSON.stringify({ projects: [first, second, third, null] }),
		);
		const { projects, scope, lookupTruth } =
			await buildProjectIntelligenceDataset();
		expect(scope.sourceCoverage).toMatchObject({
			source: "legacy",
			truth: { rows: 4, matched: 2, outsideInventory: 1, unknown: 1 },
			registry: { withStatus: 2, matched: 2 },
			workbook: { state: "excluded", matched: 0 },
		});
		expect(scope.unmatchedAudited).toEqual(["Other"]);
		const pages = [
			page("a", "Renamed", "A-B"),
			page("b", "Twin", "AB"),
			page("x", "Twin"),
			page("y", "Other", "Other"),
		];
		expect(
			joinIntelligencePages(pages, projects, lookupTruth).map((m) => m.state),
		).toEqual(["ambiguous", "ambiguous", "ambiguous", "unknown"]);
		const matches = joinIntelligencePages(
			pages.slice(0, 2),
			projects,
			lookupTruth,
		);
		expect(matches.map((m) => m.state)).toEqual(["matched", "matched"]);
		const { inventoryConflicts } =
			await import("../src/notion/maintenance-dataset.js");
		const tracked = inventoryConflicts(pages.slice(0, 2), matches, (rows) =>
			joinIntelligencePages(rows, projects, lookupTruth),
		);
		tracked.observe([...pages.slice(0, 2), page("c", "Twin", "AB", "key-b")]);
		tracked.observe(pages.slice(0, 2));
		expect(tracked.disputed.has("b")).toBe(true);
		expect(tracked.conflicts.has("b")).toBe(false);
		expect(matches[0]?.row).toMatchObject({
			registryStatus: "active",
			canonicalSummary: "Purpose key-a",
			canonicalNotes: "",
			canonicalStatus: "",
			stack: "Rust",
			lastActive: "2024-02-29",
		});
		expect(matches[1]?.row).toMatchObject({
			registryStatus: "parked",
			canonicalStatus: "",
			lastActive: "",
			momentum: "Unknown",
		});
		expect(
			joinIntelligencePages([pages[0]!, pages[0]!], projects, lookupTruth).map(
				(m) => m.state,
			),
		).toEqual(["ambiguous", "ambiguous"]);
		await writeFile(
			legacyPath,
			JSON.stringify({
				projects: [project("x", "A-B", "AB"), project("y", "AB", "A-B")],
			}),
		);
		const dotted = indexTruthProjects({
			projects: [first, project("dot", "A-B.", "Twin")],
		});
		expect(
			joinIntelligencePages(
				[page("dotted", "Twin", "A-B.")],
				projects,
				dotted.lookup,
			)[0]?.state,
		).toBe("unknown");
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
		for (const file of ["CLAUDE.md", "AGENTS.md"])
			await writeFile(join(root, "A-B", file), "Build notes");
		await mkdir(join(root, "A-B", "tests"));
		await writeFile(
			join(root, "A-B", "package.json"),
			JSON.stringify({ scripts: { start: "node app.js" } }),
		);
		for (const empty of [true, false]) {
			if (!empty) await writeFile(join(root, "A-B", "test"), "regular file");
			expect(
				(await buildProjectIntelligenceDataset()).projects.find(
					(p) => p.relativePath === "A-B",
				)?.evidenceConfidence,
			).toBe("Medium");
		}
		await mkdir(join(root, "A-B", "tests", "unit"));
		await writeFile(
			join(root, "A-B", "tests", "unit", "example.test.ts"),
			'test("one",()=>expect(1).toBe(1))',
		);
		const scores = (await buildProjectIntelligenceDataset()).projects;
		expect(scores.find((p) => p.relativePath === "A-B")).toMatchObject({
			evidenceConfidence: "High",
			needsReview: false,
		});
		expect(scores.find((p) => p.relativePath === "AB")).toMatchObject({
			evidenceConfidence: "Low",
			needsReview: true,
		});
		await writeFile(legacyPath, JSON.stringify({ projects: [first, second] }));
		const jestDir = join(root, "AB", "__tests__");
		await mkdir(jestDir);
		await writeFile(join(jestDir, "widget.ts"), "test('widget',()=>{})");
		expect(
			(await buildProjectIntelligenceDataset()).projects.find(
				(p) => p.projectKey === "key-b",
			)?.testPosture,
		).toBe("Some");
		await rm(jestDir, { recursive: true });
		const swiftDir = join(root, "AB", "Tests", "CoreTests");
		await mkdir(swiftDir, { recursive: true });
		await writeFile(join(swiftDir, "CoreTests.swift"), "import XCTest");
		expect(
			(await buildProjectIntelligenceDataset()).projects.find(
				(p) => p.projectKey === "key-b",
			)?.testPosture,
		).toBe("Some");
		await rm(join(root, "AB", "Tests"), { recursive: true });
		const testsDir = join(root, "AB", "tests");
		await mkdir(testsDir);
		await writeFile(join(root, "AB", "Cargo.toml"), "[package]");
		await mkdir(join(testsDir, "target"));
		await writeFile(join(testsDir, "target", "helper.rs"), "fn example() {}");
		expect(
			(await buildProjectIntelligenceDataset()).projects.find(
				(p) => p.projectKey === "key-b",
			)?.testPosture,
		).toBe("Unknown");
		await writeFile(
			join(testsDir, "target", "main.rs"),
			"#[test] fn example() {}",
		);
		expect(
			(await buildProjectIntelligenceDataset()).projects.find(
				(p) => p.projectKey === "key-b",
			)?.testPosture,
		).toBe("Some");
		await rm(join(testsDir, "target"), { recursive: true });
		await writeFile(join(testsDir, "integration.rs"), "#[test] fn works() {}");
		expect(
			(await buildProjectIntelligenceDataset()).projects.find(
				(p) => p.projectKey === "key-b",
			)?.testPosture,
		).toBe("Some");
		const unreadable = join(root, "AB", "README.md");
		await fs.symlink("hidden", unreadable);
		await writeFile(join(root, "AB", "DISCOVERY-SUMMARY.md"), "fallback");
		const realpath = fs.realpath;
		const resolve = vi.spyOn(fs, "realpath").mockImplementation(
			new Proxy(realpath, {
				apply(target, self, args) {
					if (args[0] === unreadable)
						return Promise.reject(
							Object.assign(new Error("access"), { code: "EACCES" }),
						);
					return Reflect.apply(target, self, args);
				},
			}),
		);
		try {
			const result = await buildProjectIntelligenceDataset();
			expect(resolve).toHaveBeenCalledWith(unreadable);
			expect(
				result.projects.find((p) => p.projectKey === "key-a")?.verifiedSummary,
			).toBe("Purpose key-a");
			expect(
				result.projects.find((p) => p.projectKey === "key-b")
					?.primaryContextDoc,
			).toBe("DISCOVERY-SUMMARY.md");
		} finally {
			resolve.mockRestore();
		}
		for (const op of ["readdir", "lstat"] as const) {
			const original = fs[op];
			let blocked = false;
			const spy = vi.spyOn(fs, op).mockImplementation(
				new Proxy(original, {
					apply(target, self, args) {
						if (
							args[0] ===
							(op === "readdir" ? testsDir : join(testsDir, "integration.rs"))
						) {
							blocked = true;
							return Promise.reject(new Error("unavailable"));
						}
						return Reflect.apply(target, self, args);
					},
				}),
			);
			try {
				const result = await buildProjectIntelligenceDataset();
				expect(blocked).toBe(true);
				expect(
					result.projects.find((p) => p.projectKey === "key-b")?.testPosture,
				).toBe("Unknown");
				expect(
					result.projects.find((p) => p.projectKey === "key-a"),
				).toMatchObject({
					verifiedSummary: "Purpose key-a",
					testPosture: "Some",
				});
			} finally {
				spy.mockRestore();
			}
		}
		await writeFile(
			join(root, "PORTFOLIO-AUDIT-REPORT.xlsx"),
			"invalid spreadsheet",
		);
		expect(
			(await buildProjectIntelligenceDataset()).scope.sourceCoverage.workbook
				.state,
		).toBe("excluded");
		await writeFile(legacyPath, JSON.stringify({ projects: [third] }));
		expect(
			(await buildProjectIntelligenceDataset()).scope.sourceCoverage.truth
				.matched,
		).toBe(0);
	} finally {
		vi.unstubAllEnvs();
		vi.resetModules();
		await rm(root, { recursive: true, force: true });
	}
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
			["Project Name", "Notes", "Project Key", "Category", "Key Integrations"],
			["Alpha", "unsafe"],
			[
				{ richText: [{ text: "Al" }, { text: "pha", font: { bold: true } }] },
				"unsafe",
			],
			["Beta", "unsafe"],
			["Beta", "unsafe"],
			[
				{ richText: [{ text: "other", font: { bold: true } }] },
				"safe",
				"k-c",
				"Tools",
				"Service",
			],
		]);
		await writeWorkbookFile(book, join(root, "PORTFOLIO-AUDIT-REPORT.xlsx"));
		const { projects, scope, lookupTruth } =
			await buildProjectIntelligenceDataset();
		expect(scope.sourceCoverage.workbook.state).toBe("excluded");
		const rows = joinIntelligencePages(
			[
				page("a", "Renamed", "demo "),
				page("b", "Renamed", "demo"),
				page("c", "Gamma", "other"),
			],
			projects,
			lookupTruth,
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
			["k-c", "other", ""],
		]);
		const original = await import("node:fs/promises");
		const initial = await original.readFile(file);
		const old = join(root, "other"),
			replacement = join(root, "ITPRJsViaClaude", "other");
		await original.mkdir(join(root, "ITPRJsViaClaude"), { recursive: true });
		await original.rename(old, replacement);
		await writeFile(
			file,
			JSON.stringify({
				projects: [project("new", "ITPRJsViaClaude/other", "Gamma")],
			}),
		);
		for (const key of ["k-c", null]) {
			if (key === null) {
				const legacy = createWorkbook();
				legacy.addWorksheet("Projects").addRows([
					["Project Name", "Notes", "Status", "Merged Into", "Stack"],
					["other", "unsafe", "Running", "retired", "unsafe stack"],
				]);
				await writeWorkbookFile(
					legacy,
					join(root, "PORTFOLIO-AUDIT-REPORT.xlsx"),
				);
			}
			const current = (await buildProjectIntelligenceDataset()).projects.find(
				(x) => x.projectKey === "new",
			);
			expect(current).toMatchObject({
				canonicalNotes: "",
				mergedInto: "",
				verifiedCategory: "",
			});
			expect(current?.verifiedStack).not.toContain("unsafe stack");
		}
		await original.rename(replacement, old);
		await writeFile(file, initial);
		expect(
			projects.find((p) => p.projectKey === "k-c")?.verifiedHealthNotes,
		).not.toContain("safe");
	} finally {
		vi.unstubAllEnvs();
		vi.resetModules();
		await rm(root, { recursive: true, force: true });
	}
});

test("backfill binds the key and path together and refuses unreadable selectors", async () => {
	const { identityBackfill } =
		await import("../src/internal/notion-maintenance/fill-empty-local-project-fields.js");
	const { joinProjectPages } =
		await import("../src/portfolio-audit/portfolio-truth.js");
	const before = page("p", "Alpha");
	const target = { projectKey: "a", relativePath: "old" };
	expect(
		identityBackfill(
			{
				...before,
				properties: {
					Name: before.properties.Name,
					"Project Key": before.properties["Project Key"],
				},
			},
			target,
		),
	).toEqual({});
	const { stillOwnsIdentity } =
		await import("../src/internal/notion-maintenance/fill-empty-local-project-fields.js");
	const truth = indexTruthProjects({
		projects: [project("a", "old", "Alpha")],
	});
	const row = {
		projectName: "Alpha",
		projectKey: "a",
		relativePath: "old",
		truthState: "matched",
	} as Parameters<typeof stillOwnsIdentity>[3][number];
	expect(stillOwnsIdentity(before.id, row, [before], [row], truth.lookup)).toBe(
		true,
	);
	expect(
		stillOwnsIdentity(
			before.id,
			row,
			[before, page("competitor", "Beta", "old", "a")],
			[row],
			truth.lookup,
		),
	).toBe(false);
	const keyless = identityBackfill(before, {
		projectKey: "",
		relativePath: "old",
	});
	expect(keyless).toEqual({});
	const replacement = indexTruthProjects({
		projects: [project("b", "old", "Beta")],
	});
	expect(
		joinProjectPages(
			[{ ...before, properties: { ...before.properties, ...keyless } }],
			replacement.lookup,
		)[0]?.state,
	).not.toBe("matched");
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

test("backdated field plans withhold future activity and its description", async () => {
	const { backfillActivity, readLiveProjectSnapshot } =
		await import("../src/internal/notion-maintenance/fill-empty-local-project-fields.js");
	const current = readLiveProjectSnapshot({
		...page("a", "Alpha"),
		properties: {
			"Last Active": { type: "date", date: { start: "2024-12-02T01:00:00Z" } },
		},
	});
	expect(
		backfillActivity(current, undefined, "2024-12-01").lastMeaningfulWork,
	).toBe("");
	const empty = { lastActive: "", currentState: "" };
	const later = { ...empty, lastActive: "2024-12-20" };
	expect(
		backfillActivity(
			{ ...empty, lastActive: "2024-12-01" },
			later,
			"2024-12-21",
		).lastMeaningfulWork,
	).toContain("2024-12-20");
	for (const live of [empty, later])
		expect(backfillActivity(live, later, "2024-12-01")).toEqual({
			lastActive: "",
			lastMeaningfulWork: "",
		});
	expect(
		backfillActivity(empty, later, "2024-12-20").lastMeaningfulWork,
	).toContain("2024-12-20");
});

test("repairs a legacy sentence path only with corroboration and no exact match", async () => {
	const { identityBackfill, buildDateProperties } =
		await import("../src/internal/notion-maintenance/fill-empty-local-project-fields.js");
	const { joinProjectPages } =
		await import("../src/portfolio-audit/portfolio-truth.js");
	const old = page("p", "Alpha", "./lab/demo./");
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

// These fixtures inject pages downstream of fetchAllPages. Issuance and
// rejection of unverified copies are covered at the reader boundary.
vi.mock("../src/portfolio-audit/project-page-proof.js", () => ({
	pageProof: () => "inline",
	completeInventory: () => true,
}));

test("verified category and registry values require exact options", async () => {
	const { verifiedSelections } =
		await import("../src/internal/notion-maintenance/fill-empty-local-project-fields.js");
	const target = {
		...page("a", "Example"),
		properties: { Category: { id: "cat", type: "select", select: null } },
	};
	const row = {
		primaryTool: "",
		contextQuality: "",
		verifiedCategory: "Tools",
	};
	for (const name of ["Tools", "tools", " Tools"]) {
		const schema = {
			id: "fixture",
			properties: {
				Category: {
					id: "cat",
					type: "select",
					select: { options: [{ id: "one", name }] },
				},
			},
		};
		expect(verifiedSelections(target, row, schema)).toEqual(
			name === "Tools" ? { Category: { select: { id: "one" } } } : {},
		);
	}
});
test("the special nested inventory cannot follow a replacement tree", async () => {
	const { symlink } = await import("node:fs/promises");
	const tmp = await mkdtemp(join(tmpdir(), "nested-"));
	const root = join(tmp, "projects"),
		outside = join(tmp, "outside"),
		leaf = "rag-knowledge-base",
		relative = "claude-code/production/" + leaf;
	try {
		vi.stubEnv("PROJECTS_ROOT", root);
		vi.stubEnv("PORTFOLIO_GENERATION_ROOT", join(tmp, "generation"));
		const truth = join(tmp, "truth.json");
		vi.stubEnv("PORTFOLIO_TRUTH_PATH", truth);
		vi.resetModules();
		const { buildProjectIntelligenceDataset } =
			await import("../src/portfolio-audit/project-intelligence.js");
		await mkdir(join(root, "claude-code"), { recursive: true });
		await mkdir(join(outside, leaf), { recursive: true });
		await writeFile(join(outside, leaf, "AGENTS.md"), "unrelated");
		await writeFile(
			truth,
			JSON.stringify({
				projects: [project("key", relative, "RAG Knowledge Base")],
			}),
		);
		const book = createWorkbook();
		book.addWorksheet("Projects").addRows([
			["Project Name", "Project Key", "Status"],
			["RAG Knowledge Base", "key", "Running"],
		]);
		await writeWorkbookFile(book, join(root, "PORTFOLIO-AUDIT-REPORT.xlsx"));
		const parent = join(root, "claude-code", "production");
		await symlink(outside, parent);
		for (const kind of ["parent", "leaf", "real"]) {
			if (kind === "leaf") {
				await rm(parent);
				await mkdir(parent);
				await symlink(join(outside, leaf), join(parent, leaf));
			}
			if (kind === "real") {
				await rm(join(parent, leaf));
				await mkdir(join(parent, leaf));
			}
			const result = await buildProjectIntelligenceDataset();
			expect(result.projects.some((p) => p.relativePath === relative)).toBe(
				kind === "real",
			);
			expect(result.scope.sourceCoverage.workbook.matched).toBe(0);
		}
	} finally {
		vi.unstubAllEnvs();
		vi.resetModules();
		await rm(tmp, { recursive: true, force: true });
	}
});
