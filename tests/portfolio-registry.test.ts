import fs from "node:fs/promises";
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
	createWorkbook,
	writeWorkbookFile,
} from "../src/workbooks/file-workbook.js";
import { expect, test, vi } from "vitest";
import {
	indexTruthProjects,
	resolveTruthProject,
} from "../src/portfolio-audit/portfolio-truth.js";
function row(
	path: string,
	display_name: string,
	activity_status: string,
	archived = false,
) {
	return {
		identity: { project_key: path, path, display_name },
		derived: { activity_status, archived, context_quality: "full" },
		declared: { tool_provenance: "editor", notes: path + " | notes" },
	};
}
test("joins registry fields by unique paths even when labels collide or contain Markdown", () => {
	const projects = [
		row("dir/a", "Twin", "active"),
		row("dir/b", "Twin", "stale"),
		row("A+B", "A+B", "recent"),
		row("AB", "AB", "active", true),
		row("pipes", "A|B", "new-state"),
	];
	for (const order of [projects, [...projects].reverse()]) {
		const truth = indexTruthProjects({ projects: order });
		const get = (path: string) =>
			resolveTruthProject(truth, { path }).row?.registry;
		expect(get("dir/a")).toEqual({
			status: "active",
			tool: "editor",
			contextQuality: "full",
			notes: "dir/a | notes",
		});
		expect(get("dir/b")?.status).toBe("parked");
		expect(get("A+B")?.status).toBe("recent");
		expect(get("AB")?.status).toBe("archived");
		expect(get("pipes")?.status).toBe("");
		expect(get("Twin")).toBeUndefined();
	}
});
test("withholds duplicate paths and preserves reported findings with partial coverage", () => {
	const item = row("one", "A", "recent");
	expect(
		indexTruthProjects({ projects: [item, item] }).lookup({ path: "one" }).row,
	).toBeUndefined();
	const truth = indexTruthProjects({
		projects: [
			{
				...item,
				security: { code_scanning_high: 2 },
				derived: { activity_status: "active" },
			},
		],
	});
	expect(truth.lookup({ path: "one" }).row?.registry).toMatchObject({
		status: "",
		notes: expect.stringContaining("[security: 2 high code]"),
	});
});

test("preserves nested findings without relying on compatibility mirrors", () => {
	const item = row("one", "A", "recent");
	for (const mirror of [undefined, 0, 5]) {
		const security = {
			code_scanning_high: mirror,
			providers: {
				code_scanning: { counts: { high: 2 } },
				secret_scanning: { counts: { open: 1 } },
			},
		};
		const truth = indexTruthProjects({ projects: [{ ...item, security }] });
		expect(truth.lookup({ path: "one" }).row?.registry.notes).toContain(
			"[security: 2 high code / 1 open secrets]",
		);
	}
});
test("retains the legacy dependency total alongside unrelated findings", () => {
	const item = row("one", "Alpha", "active");
	for (const high of [undefined, 1, 3]) {
		const security = {
			open_high_critical: 3,
			secret_scanning_open: 1,
			code_scanning_high: 3,
			dependabot_high: high,
		};
		const notes = indexTruthProjects({
			projects: [{ ...item, security }],
		}).lookup({ path: "one" }).row?.registry.notes;
		expect(notes).toContain("1 open secrets");
		expect(notes).toContain("3 high code");
		expect(
			notes?.includes("reported dependency total 3 high or critical"),
		).toBe(high !== 3);
	}
});
test("dataset publishes separate registry values for namesakes in both input orders", async () => {
	const root = await mkdtemp(join(tmpdir(), "registry-"));
	try {
		vi.stubEnv("PROJECTS_ROOT", root);
		vi.stubEnv("PORTFOLIO_GENERATION_ROOT", join(root, ".generation"));
		const file = join(root, "truth.json");
		vi.stubEnv("PORTFOLIO_TRUTH_PATH", file);
		vi.resetModules();
		const { buildProjectIntelligenceDataset } =
			await import("../src/portfolio-audit/project-intelligence.js");
		const left = "VanityPRJs/Twin",
			right = "ITPRJsViaClaude/Twin";
		for (const path of [left, right])
			await mkdir(join(root, path), { recursive: true });
		await writeFile(join(root, "PORTFOLIO-AUDIT-REPORT.md"), "");
		const book = createWorkbook();
		book.addWorksheet("Projects").addRows([
			["Project Name", "Status", "Notes"],
			["Twin", "Paused", "wrong twin evidence"],
			["AB", "Foreign", "wrong punctuation"],
		]);
		await writeWorkbookFile(book, join(root, "PORTFOLIO-AUDIT-REPORT.xlsx"));
		const { planRegistryBackfill } =
			await import("../src/portfolio-audit/registry-backfill.js");
		const pair = [row(left, "Twin", "active"), row(right, "Twin", "stale")];
		Object.assign(pair[0]!, {
			security: {
				providers: {
					secret_scanning: { counts: { open: 1 } },
					code_scanning: { status: "unavailable" },
				},
			},
		});
		pair[1]!.declared.tool_provenance = "terminal";
		pair[1]!.derived.context_quality = "standard";
		for (const projects of [pair, [...pair].reverse()]) {
			await writeFile(file, JSON.stringify({ projects }));
			const dataset = await buildProjectIntelligenceDataset();
			expect(dataset.projects).toHaveLength(2);
			const { fetchProjectInventory } =
				await import("../src/notion/local-portfolio-control-tower-live.js");
			const source = "5".repeat(32);
			const page = (id: string, path: string) => ({
				id: id.repeat(32),
				in_trash: false,
				parent: { data_source_id: source },
				url: "",
				title: "Twin",
				properties: {
					Name: { id: "title", type: "title", title: [{ plain_text: "Twin" }] },
					"Project Key": {
						id: "key",
						type: "rich_text",
						rich_text: [] as { plain_text: string }[],
					},
					"Local Path": {
						id: "path",
						type: "rich_text",
						rich_text: [{ plain_text: path }],
					},
					"Primary Tool": { type: "select", select: null },
					"Context Quality": { type: "select", select: null },
				},
			});
			const read = (results: ReturnType<typeof page>[]) =>
				fetchProjectInventory(
					{
						request: vi.fn().mockResolvedValue({ results, has_more: false }),
					} as unknown as Parameters<typeof fetchProjectInventory>[0],
					source,
					"Name",
					{
						id: source,
						properties: {
							Name: { id: "title", type: "title" },
							"Project Key": { id: "key", type: "rich_text" },
							"Local Path": { id: "path", type: "rich_text" },
						},
					},
					true,
				);
			const pages = await read([page("a", left), page("b", right)]);
			const single = indexTruthProjects({ projects: [pair[0]!] });
			expect(single.lookup({ title: "Twin", path: left + "." }).state).toBe(
				"matched",
			);
			const recovered = planRegistryBackfill(
				await read([page("a", left + ".")]),
				{ ...dataset, lookupTruth: single.lookup },
			);
			expect(recovered[0]?.row.relativePath).toBe(left);
			expect(
				planRegistryBackfill(await read([page("a", left + ".")]), {
					...dataset,
					lookupTruth: single.lookup,
					projects: [
						...dataset.projects,
						{ ...dataset.projects[0]!, relativePath: left + "." },
					],
				}),
			).toEqual([undefined]);
			const keyed = page("a", "");
			keyed.properties["Local Path"].rich_text = [];
			keyed.properties["Project Key"].rich_text = [{ plain_text: left }];
			expect(
				planRegistryBackfill(await read([keyed]), dataset)[0]?.properties[
					"Local Path"
				],
			).toEqual({ rich_text: [{ type: "text", text: { content: left } }] });
			keyed.properties["Local Path"].rich_text = [{ plain_text: right }];
			expect(planRegistryBackfill(await read([keyed]), dataset)).toEqual([
				undefined,
			]);
			Object.assign(keyed.properties["Local Path"], {
				has_more: true,
				rich_text: [],
			});
			expect(planRegistryBackfill(await read([keyed]), dataset)).toEqual([
				undefined,
			]);
			await mkdir(join(root, "Beta"), { recursive: true });
			await writeFile(file, JSON.stringify({ projects: [pair[0]] }));
			const partial = await buildProjectIntelligenceDataset();
			const foreign = page("d", left);
			foreign.title = "Beta";
			foreign.properties.Name.title = [{ plain_text: "Beta" }];
			expect(planRegistryBackfill(await read([foreign]), partial)).toEqual([
				undefined,
			]);
			const conflicting = indexTruthProjects({
				projects: [row(left, "Beta", "active")],
			});
			expect(
				planRegistryBackfill(await read([foreign]), {
					...partial,
					lookupTruth: conflicting.lookup,
				}),
			).toEqual([undefined]);
			await writeFile(file, JSON.stringify({ projects: [] }));
			const empty = await buildProjectIntelligenceDataset();
			expect(planRegistryBackfill(pages, empty)).toEqual([
				undefined,
				undefined,
			]);
			await writeFile(file, JSON.stringify({ projects }));
			await rm(join(root, "Beta"), { recursive: true });
			const group = join(root, "GrokPRJs");
			await mkdir(join(group, "Beta"), { recursive: true });
			const excludedOnly = await buildProjectIntelligenceDataset();
			expect(planRegistryBackfill(await read([foreign]), excludedOnly)).toEqual(
				[undefined],
			);
			const readdir = fs.readdir;
			const spy = vi.spyOn(fs, "readdir").mockImplementation((async (
				dir: string,
				options: { withFileTypes: true },
			) => {
				if (dir === group)
					throw Object.assign(new Error("unreadable group"), {
						code: "EACCES",
					});
				return readdir(dir, options);
			}) as unknown as typeof fs.readdir);
			try {
				await expect(buildProjectIntelligenceDataset()).rejects.toMatchObject({
					code: "EACCES",
				});
			} finally {
				spy.mockRestore();
			}
			await rm(group, { recursive: true });

			const renamed = page("a", left);
			renamed.title = "Twin Service";
			renamed.properties.Name.title = [{ plain_text: "Twin Service" }];
			const alias = indexTruthProjects({
				projects: [row(left, "Twin Service", "active")],
			});
			const aliases = await read([renamed, page("b", "")]);
			for (const group of [aliases, [...aliases].reverse()])
				expect(
					planRegistryBackfill(group, {
						...dataset,
						lookupTruth: alias.lookup,
					}),
				).toEqual([undefined, undefined]);
			const oneOwner = {
				projects: dataset.projects.filter((x) => x.relativePath === left),
				lookupTruth: alias.lookup,
			};
			const punctuated = page("c", left + ".");
			expect(
				planRegistryBackfill(await read([punctuated]), oneOwner)[0]?.row
					.relativePath,
			).toBe(left);
			const both = await read([renamed, punctuated]);
			for (const group of [both, [...both].reverse()])
				expect(planRegistryBackfill(group, oneOwner)).toEqual([
					undefined,
					undefined,
				]);
			const competing = indexTruthProjects({
				projects: [
					row(left, "Twin Service", "active"),
					row(right, "Twin", "active"),
				],
			});
			for (const group of [aliases, [...aliases].reverse()])
				expect(
					planRegistryBackfill(group, {
						projects: dataset.projects.map((x) =>
							x.relativePath === right ? { ...x, projectName: "Other" } : x,
						),
						lookupTruth: competing.lookup,
					}),
				).toEqual([undefined, undefined]);
			const disputed = await read([page("a", left), page("b", left + ".")]);
			for (const group of [disputed, [...disputed].reverse()])
				expect(
					planRegistryBackfill(group, {
						...dataset,
						lookupTruth: single.lookup,
					}),
				).toEqual([undefined, undefined]);
			for (const group of [disputed, [...disputed].reverse()]) {
				const literal = planRegistryBackfill(group, {
					...dataset,
					lookupTruth: single.lookup,
					projects: [
						...dataset.projects,
						{ ...dataset.projects[0]!, relativePath: left + "." },
					],
				});
				expect(
					literal.filter(Boolean).map((x) => x!.pageId.replaceAll("-", "")),
				).toEqual(["a".repeat(32)]);
			}
			const { healthProperties, buildDateProperties, linkedBuildPlan } =
				await import("../src/internal/notion-maintenance/fill-empty-local-project-fields.js");
			const incomplete = page("c", "");
			Object.assign(incomplete.properties["Local Path"], { has_more: true });
			const missing = await read([incomplete]);
			expect(
				dataset.projects.every(
					(x) => !x.canonicalNotes.includes("wrong twin evidence"),
				),
			).toBe(true);
			const notes = (path: string) =>
				JSON.stringify(
					healthProperties(
						"",
						dataset.projects.find((x) => x.relativePath === path),
						"generic",
					),
				);
			expect(notes(left)).toContain("1 open secrets");
			expect(notes(right)).not.toContain("1 open secrets");
			expect(planRegistryBackfill(missing, dataset)).toEqual([undefined]);
			const evidence = buildDateProperties("", "2025-01-03", {
				buildSessions: [{ sessionDate: "2025-01-01" }],
				workflowRuns: [],
			});
			expect(linkedBuildPlan(missing[0]!, evidence)?.properties).toEqual({
				"Last Build Session Date": { date: { start: "2025-01-01" } },
			});
			expect(linkedBuildPlan(pages[0]!, evidence)?.properties).toEqual({
				"Last Build Session Date": { date: { start: "2025-01-01" } },
			});
			for (const order of [pages, [...pages].reverse()]) {
				const plans = planRegistryBackfill(order, dataset);
				expect(
					Object.fromEntries(
						plans.map((p) => [p?.pageId.slice(0, 1), p?.properties]),
					),
				).toEqual({
					a: {
						"Primary Tool": { select: { name: "editor" } },
						"Context Quality": { select: { name: "full" } },
					},
					b: {
						"Primary Tool": { select: { name: "terminal" } },
						"Context Quality": { select: { name: "standard" } },
					},
				});
			}
			expect(
				planRegistryBackfill(
					await read([page("a", left), page("b", left), page("c", "")]),
					dataset,
				),
			).toEqual([undefined, undefined, undefined]);
			expect(
				Object.fromEntries(
					dataset.projects.map((p) => [p.relativePath, p.registryStatus]),
				),
			).toEqual({ [left]: "active", [right]: "parked" });
		}
		await rm(join(root, right), { recursive: true });
		const local = (await buildProjectIntelligenceDataset()).projects.find(
			(x) => x.relativePath === left,
		)!;
		expect(local.canonicalNotes).not.toContain("wrong twin evidence");
		expect(local.canonicalStatus).not.toBe("Paused");
		await mkdir(join(root, "A+B"));
		await writeFile(
			file,
			JSON.stringify({ projects: [row("A+B", "A+B", "active")] }),
		);
		const only = (await buildProjectIntelligenceDataset()).projects.find(
			(x) => x.relativePath === "A+B",
		);
		expect(only).toBeDefined();
		expect(only?.canonicalNotes).not.toContain("wrong punctuation");
		expect(only?.canonicalStatus).not.toBe("Foreign");
		for (const [header, name] of [
			["Project Name", " A+B "],
			["Other", "A+B"],
			["Project Name", "A+B"],
		] as const) {
			const sample = createWorkbook();
			sample.addWorksheet("Projects").addRows([
				[header, "Status", "Notes"],
				[name, "Foreign", "sample evidence"],
			]);
			await writeWorkbookFile(
				sample,
				join(root, "PORTFOLIO-AUDIT-REPORT.xlsx"),
			);
			const result = (await buildProjectIntelligenceDataset()).projects.find(
				(x) => x.relativePath === "A+B",
			)!;
			const exact = header === "Project Name" && name === "A+B";
			expect(result.canonicalStatus === "Foreign").toBe(exact);
			expect(result.canonicalNotes.includes("sample evidence")).toBe(exact);
		}
		const formula = createWorkbook();
		formula.addWorksheet("Projects").addRows([
			[{ formula: '"Project Name"', result: "Project Name" }, "Notes"],
			["A+B", "cached identity"],
		]);
		await writeWorkbookFile(formula, join(root, "PORTFOLIO-AUDIT-REPORT.xlsx"));
		const unsafe = (await buildProjectIntelligenceDataset()).projects.find(
			(x) => x.relativePath === "A+B",
		)!;
		expect(unsafe.canonicalNotes).not.toContain("cached identity");
		const columns = [
			["Project Name", "A+B"],
			[
				{
					richText: [
						{ text: "Project " },
						{ text: "Name", font: { bold: true } },
					],
				},
				"Other",
			],
		] as const;
		for (const order of [columns, [...columns].reverse()]) {
			const duplicate = createWorkbook();
			duplicate.addWorksheet("Projects").addRows([
				[...order.map((x) => x[0]), "Notes"],
				[...order.map((x) => x[1]), "unsafe column"],
			]);
			await writeWorkbookFile(
				duplicate,
				join(root, "PORTFOLIO-AUDIT-REPORT.xlsx"),
			);
			const found = (await buildProjectIntelligenceDataset()).projects.find(
				(x) => x.relativePath === "A+B",
			)!;
			expect(found.canonicalNotes).not.toContain("unsafe column");
		}
		const formatted = createWorkbook();
		formatted.addWorksheet("Projects").addRows([
			["Project Name", "Notes"],
			[
				{ richText: [{ text: "A+" }, { text: "B", font: { bold: true } }] },
				{
					richText: [
						{ text: "formatted " },
						{ text: "evidence", font: { bold: true } },
					],
				},
			],
		]);
		await writeWorkbookFile(
			formatted,
			join(root, "PORTFOLIO-AUDIT-REPORT.xlsx"),
		);
		const formattedRow = (
			await buildProjectIntelligenceDataset()
		).projects.find((x) => x.relativePath === "A+B")!;
		expect(formattedRow.canonicalNotes).toContain("formatted evidence");
		expect(formattedRow.canonicalNotes).not.toContain("[object Object]");
		for (const paths of [["./A+B/"], ["other"], ["A+B", "./A+B/"]]) {
			await writeFile(
				join(root, "PORTFOLIO-AUDIT-REPORT.md"),
				paths
					.map(
						(path) =>
							"### A+B\n**Path:** " + path + "\n**Summary:** scoped evidence",
					)
					.join("\n"),
			);
			const scoped = (await buildProjectIntelligenceDataset()).projects.find(
				(x) => x.relativePath === "A+B",
			)!;
			expect(scoped.canonicalSummary.includes("scoped evidence")).toBe(
				paths.length === 1 && paths[0] === "./A+B/",
			);
		}
		await mkdir(join(root, "GrokPRJs", "A+B"), { recursive: true });
		await writeFile(
			join(root, "PORTFOLIO-AUDIT-REPORT.md"),
			"### A+B\n**Path:** GrokPRJs/A+B",
		);
		const excluded = (await buildProjectIntelligenceDataset()).projects.find(
			(x) => x.relativePath === "A+B",
		)!;
		expect(excluded.canonicalNotes).not.toContain("formatted evidence");
		await rm(join(root, "GrokPRJs"), { recursive: true });
		const reportOnly = (await buildProjectIntelligenceDataset()).projects.find(
			(x) => x.relativePath === "A+B",
		)!;
		expect(reportOnly.canonicalNotes).not.toContain("formatted evidence");
		await writeFile(join(root, "PORTFOLIO-AUDIT-REPORT.md"), "");
		await mkdir(join(root, " A+B "));
		await writeFile(
			file,
			JSON.stringify({
				projects: [
					row("A+B", "A+B", "active"),
					row(" A+B ", " A+B ", "active"),
				],
			}),
		);
		await writeFile(
			join(root, "PORTFOLIO-AUDIT-REPORT.md"),
			"### Twin\n**Path:** A+B\n**Summary:** foreign claim",
		);
		const reverse = await buildProjectIntelligenceDataset();
		const padded = reverse.projects.find((x) => x.relativePath === " A+B ")!;
		expect(padded.projectName).toBe(" A+B ");
		expect(padded.canonicalNotes).not.toContain("formatted evidence");
		expect(
			reverse.projects.find((x) => x.relativePath === "A+B")?.canonicalSummary,
		).not.toContain("foreign claim");
		await writeFile(join(root, "PORTFOLIO-AUDIT-REPORT.md"), "");
		await mkdir(join(root, "A+B "));
		await writeFile(
			join(root, "PORTFOLIO-AUDIT-REPORT.md"),
			"### A+B \n**Summary:** padded sibling\n**Path:** A+B ",
		);
		const siblings = (await buildProjectIntelligenceDataset()).projects;
		expect(
			siblings.find((x) => x.relativePath === "A+B")?.canonicalSummary,
		).not.toContain("padded sibling");
		await writeFile(join(root, "PORTFOLIO-AUDIT-REPORT.md"), "");
		const mixed = [
			["A+B", "Foreign", "duplicate evidence"],
			[
				{ richText: [{ text: "A+" }, { text: "B", font: { bold: true } }] },
				"Foreign",
				"duplicate evidence",
			],
		];
		for (const order of [mixed, [...mixed].reverse()]) {
			const sample = createWorkbook();
			sample
				.addWorksheet("Projects")
				.addRows([["Project Name", "Status", "Notes"], ...order]);
			await writeWorkbookFile(
				sample,
				join(root, "PORTFOLIO-AUDIT-REPORT.xlsx"),
			);
			const result = (await buildProjectIntelligenceDataset()).projects.find(
				(x) => x.relativePath === "A+B",
			)!;
			expect(result.canonicalStatus).not.toBe("Foreign");
			expect(result.canonicalNotes).not.toContain("duplicate evidence");
		}
	} finally {
		vi.unstubAllEnvs();
		vi.resetModules();
		await rm(root, { recursive: true, force: true });
	}
});

test("a duplicate path also invalidates each otherwise unique key", () => {
	const projects = ["first", "second"].map((key) => {
		const item = row("same", key, "active");
		item.identity.project_key = key;
		return item;
	});
	const truth = indexTruthProjects({ projects });
	for (const selector of [
		{ path: "same" },
		{ key: "first" },
		{ key: "second" },
	])
		expect(truth.lookup(selector).state).toBe("ambiguous");
});
