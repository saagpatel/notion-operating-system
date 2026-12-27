import { mkdir, mkdtemp, symlink, rm, readdir } from "node:fs/promises";
import { tmpdir } from "node:os";
import { test, vi, expect } from "vitest";
import { homedir } from "node:os";
import { join } from "node:path";
import { loadRegistry } from "../src/portfolio-audit/generation-registry.js";
const { read } = vi.hoisted(() => ({ read: vi.fn() }));
vi.mock("../src/portfolio-generation-reader.js", () => ({
	readPortfolioTruth: read,
}));
const date = "2024-01-02T00:00:00Z";
const root = join(homedir(), "Projects");
const row = (path: string, display_name: string, tool = "codex") => ({
	identity: { path, project_key: "key-" + path, display_name },
	declared: { tool_provenance: tool, notes: "note" },
	derived: {
		context_quality: "standard",
		archived: false,
		activity_status: "active",
	},
});
function generation(projects: unknown[]) {
	return {
		authoritative: true,
		generationId: "fixture",
		generationCreatedAt: date,
		payload: { projects, schema_version: "0.12.0", generated_at: date },
	};
}
const project = (relativePath: string, projectName: string) => ({
	relativePath,
	projectName,
});
test("only exact paths with corroborating names supply registry fields", async () => {
	const name = "A|B [v2] CLI";
	const owners = [
		project("one", name),
		project("two", name),
		project("three", "R&D"),
		project("four", "Four"),
	];
	const rows = [
		row("one", name),
		row("two", name, "gpt"),
		row("three", "R and D"),
		row("four", "Four", "unknown"),
	];
	for (const order of [rows, [...rows].reverse()]) {
		read.mockResolvedValue(generation(order));
		const bind = await loadRegistry(root);
		expect(
			bind(owners)({ relativePath: "one", projectName: "unrelated" }),
		).toBeUndefined();
		const find = bind(owners);
		expect(read).toHaveBeenCalledWith({ legacyPath: "" });
		expect(owners.map((x) => find(x)?.tool)).toEqual([
			"codex",
			"gpt",
			"codex",
			"",
		]);
		expect(find(owners[0]!)).toEqual({
			tool: "codex",
			contextQuality: "standard",
			status: "active",
			notes: "note",
			verifiedStack: [],
		});
		expect(
			bind([...owners, project("one", "different")])(owners[0]!),
		).toBeUndefined();
		expect(
			bind([...owners, project("five", "R and D")])(owners[2]!),
		).toBeUndefined();
		for (const other of [
			project("elsewhere", name),
			project("one", "unrelated"),
		])
			expect(bind([other])(other)).toBeUndefined();
	}
});
test("competing aliases, qualifier symbols and raw punctuation never redirect a lookup", async () => {
	for (const [a, b] of [
		["App [v2]", "App-v2"],
		["C++", "C#"],
		["A|B", "A-B"],
	] as const) {
		read.mockResolvedValue(generation([row("one", a)]));
		const x = project("one", b);
		expect((await loadRegistry(root))([x])(x)).toBeUndefined();
	}
	read.mockResolvedValue(
		generation([row("one", "My-App"), row("two", "My_App")]),
	);
	const x = project("one", "My App");
	expect((await loadRegistry(root))([x])(x)).toBeUndefined();
});
test("otherwise eligible alias needs one generation owner in either order", async () => {
	const rows = [row("one", "R and D"), row("two", "R AND D")];
	const x = project("one", "R&D");
	for (const batch of [rows, [...rows].reverse()]) {
		read.mockResolvedValue(generation(batch));
		expect((await loadRegistry(root))([x])(x)).toBeUndefined();
	}
});
test("bad identity, source or publication time blocks registry reads", async () => {
	const one = row("one", "Alpha");
	for (const rows of [
		[one, row("one", "Other")],
		[one, { ...one, identity: { ...one.identity, path: "two" } }],
		[row("./one", "One")],
		[{ identity: { path: "one", display_name: "One" } }],
		[],
	]) {
		read.mockResolvedValue(generation(rows));
		await expect(loadRegistry(root)).rejects.toThrow();
	}
	const ok = generation([one]);
	for (const changes of [
		{ authoritative: false },
		{ generationId: null },
		{ generationCreatedAt: "2999-01-01T00:00:00Z" },
		{ payload: { ...ok.payload, schema_version: "other" } },
		{ payload: { ...ok.payload, generated_at: "2024-01-03T00:00:00Z" } },
	]) {
		read.mockResolvedValue({ ...ok, ...changes });
		await expect(loadRegistry(root)).rejects.toThrow();
	}
	read.mockRejectedValue(new Error("digest mismatch"));
	await expect(loadRegistry(root)).rejects.toThrow("digest mismatch");
});

test("custom inventories require an explicit generation source", async () => {
	vi.stubEnv("PORTFOLIO_GENERATION_ROOT", undefined);
	read.mockClear();
	try {
		const other = join(homedir(), "Other");
		await expect(loadRegistry(other)).rejects.toThrow(
			"PORTFOLIO_GENERATION_ROOT",
		);
		expect(read).not.toHaveBeenCalled();
		vi.stubEnv("PORTFOLIO_GENERATION_ROOT", join(other, "published"));
		read.mockResolvedValue(generation([row("one", "A")]));
		const p = project("one", "A");
		expect((await loadRegistry(other))([p])(p)?.tool).toBe("codex");
	} finally {
		vi.unstubAllEnvs();
	}
});
test("a symlink followed by a parent segment never selects a default generation", async () => {
	const home = await mkdtemp(join(tmpdir(), "registry-root-"));
	try {
		vi.stubEnv("HOME", home);
		vi.stubEnv("PORTFOLIO_GENERATION_ROOT", undefined);
		const inventory = join(home, "Projects");
		const target = join(home, "other", "repo");
		await mkdir(inventory);
		await mkdir(target, { recursive: true });
		await symlink(target, join(inventory, "current"), "dir");
		const raw = inventory + "/current/..";
		expect(await readdir(raw)).toContain("repo");
		read.mockClear();
		await expect(loadRegistry(raw)).rejects.toThrow(
			"PORTFOLIO_GENERATION_ROOT",
		);
		vi.stubEnv("PORTFOLIO_GENERATION_ROOT", join(home, "published"));
		await expect(loadRegistry(raw)).rejects.toThrow("parent segments");
		expect(read).not.toHaveBeenCalled();
	} finally {
		vi.unstubAllEnvs();
		await rm(home, { recursive: true, force: true });
	}
});
test("structured stacks follow exact owners across namesakes and never cross paths", async () => {
	const owners = [
		project("one", "Same"),
		project("two", "Same"),
		project("three", "Other"),
	];
	const rows = owners.slice(0, 2).map((p, i) => ({
		...row(p.relativePath, p.projectName),
		derived: { stack: [i ? "Rust" : "Swift"] },
	}));
	for (const order of [rows, [...rows].reverse()]) {
		read.mockResolvedValue(generation(order));
		const lookup = (await loadRegistry(root))(owners);
		expect(owners.map((p) => lookup(p)?.verifiedStack)).toEqual([
			["Swift"],
			["Rust"],
			undefined,
		]);
	}
});
test("dataset preserves generation Stack separately from contradictory workbook text", async () => {
	const { createWorkbook, writeWorkbookFile } =
		await import("../src/workbooks/file-workbook.js");
	const { writeFile } = await import("node:fs/promises");
	const workspace = await mkdtemp(join(tmpdir(), "stack-dataset-"));
	try {
		vi.stubEnv("PROJECTS_ROOT", workspace);
		vi.stubEnv("PORTFOLIO_GENERATION_ROOT", join(workspace, ".published"));
		await mkdir(join(workspace, "Alpha"));
		await mkdir(join(workspace, "Beta"));

		const workbook = createWorkbook();
		const sheet = workbook.addWorksheet("Projects");
		sheet.addRow(["Project Name", "Stack"]);
		sheet.addRow(["Alpha", "Legacy"]);
		sheet.addRow(["Beta", "Workbook only"]);
		await writeWorkbookFile(
			workbook,
			join(workspace, "PORTFOLIO-AUDIT-REPORT.xlsx"),
		);
		read.mockResolvedValue(
			generation([
				{ ...row("Alpha", "Alpha"), derived: { stack: ["Swift", "Rust"] } },
			]),
		);
		vi.resetModules();
		const { buildProjectIntelligenceDataset } =
			await import("../src/portfolio-audit/project-intelligence.js");
		// No Markdown file is present on the first pass.
		const { projects, sourceCoverage } =
			await buildProjectIntelligenceDataset();
		expect(sourceCoverage).toEqual({
			reportDetails: "unavailable",
			inventoryRows: 2,
			registryMatches: 1,
			workbookTitleMatches: 2,
		});
		await writeFile(
			join(workspace, "PORTFOLIO-AUDIT-REPORT.md"),
			"## Section\n### Alpha\n**Path:** Alpha\n**Stack:** Contradiction\n**What works:** Stale text\n",
		);
		const repeated = await buildProjectIntelligenceDataset();
		expect(repeated.sourceCoverage).toEqual(sourceCoverage);
		expect(repeated.projects[0]).toMatchObject({
			stack: "Legacy",
			verifiedStack: ["Swift", "Rust"],
			whatWorks: "",
		});
		expect(projects).toHaveLength(2);
		expect(projects[1]).toMatchObject({
			projectName: "Beta",
			stack: "Workbook only",
		});
		expect(projects[1]?.verifiedStack).toBeUndefined();
		expect(projects[0]).toMatchObject({
			stack: "Legacy",
			verifiedStack: ["Swift", "Rust"],
		});
	} finally {
		vi.unstubAllEnvs();
		vi.resetModules();
		await rm(workspace, { recursive: true, force: true });
	}
});
test("a normalized or incomplete list cannot masquerade as original evidence", async () => {
	const owner = project("Alpha", "Alpha");
	for (const stack of [
		["Swift", " Rust"],
		["x".repeat(2000) + "\n"],
		["Swift", null],
		["Swift", ""],
		"Swift",
	]) {
		read.mockResolvedValue(
			generation([{ ...row("Alpha", "Alpha"), derived: { stack } }]),
		);
		expect((await loadRegistry(root))([owner])(owner)?.verifiedStack).toEqual(
			[],
		);
	}
});
