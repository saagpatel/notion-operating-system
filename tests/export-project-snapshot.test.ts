import { symlink } from "node:fs/promises";
import { createHash } from "node:crypto";
import {
	chmod,
	mkdir,
	mkdtemp,
	readFile,
	readdir,
	rm,
	stat,
	symlink,
	writeFile,
} from "node:fs/promises";
import os from "node:os";
import path from "node:path";

import { describe, expect, test, vi } from "vitest";

import { loadLocalPortfolioControlTowerConfig } from "../src/notion/local-portfolio-control-tower.js";
import {
	buildProjectSnapshot,
	loadPortfolioAttentionAuthority,
	writeJsonAtomically,
} from "../src/notion/export-project-snapshot.js";
import type { DataSourcePageRef } from "../src/notion/local-portfolio-control-tower-live.js";

function stableJson(value: unknown): string {
	if (Array.isArray(value)) return `[${value.map(stableJson).join(",")}]`;
	if (typeof value === "object" && value !== null) {
		return `{${Object.entries(value)
			.sort(([left], [right]) => (left < right ? -1 : left > right ? 1 : 0))
			.map(([key, item]) => `${JSON.stringify(key)}:${stableJson(item)}`)
			.join(",")}}`;
	}
	return JSON.stringify(value);
}

async function writePortfolioGenerationFixture(
	root: string,
	projectPath = "lab/generated",
): Promise<{
	generationDir: string;
	truthSha: string;
}> {
	const truth = {
		generated_at: "2026-08-27T09:00:00.000Z",
		projects: [
			{
				identity: {
					project_key: "generated",
					path: projectPath,
					display_name: "Generated Project",
				},
				derived: {
					attention_state: "active-product",
					last_meaningful_activity_at: "2026-08-27T10:00:00Z",
				},
			},
		],
	};
	const truthBytes = Buffer.from(JSON.stringify(truth));
	const truthSha = createHash("sha256").update(truthBytes).digest("hex");
	const core = {
		schema_version: "PortfolioGenerationManifestV1",
		contract_version: "portfolio_generation_v1",
		created_at: "2026-08-27T09:00:00.000Z",
		prior_generation: null,
		artifacts: [
			{
				name: "portfolio-truth.json",
				path: "portfolio-truth.json",
				sha256: truthSha,
				size_bytes: truthBytes.length,
				media_type: "application/json",
				contract_version: "ghra.portfolio_truth@0.12.0",
			},
		],
		producer: {},
		github_security: {},
	};
	const identity = createHash("sha256")
		.update(`${stableJson(core)}\n`)
		.digest("hex");
	const generationId = `portfolio-generation-${identity.slice(0, 16)}`;
	const manifest = {
		...core,
		generation_id: generationId,
		content_identity_sha256: identity,
	};
	const manifestBytes = Buffer.from(`${stableJson(manifest)}\n`);
	const generationDir = path.join(root, "releases", generationId);
	await mkdir(generationDir, { recursive: true });
	await writeFile(path.join(generationDir, "portfolio-truth.json"), truthBytes);
	await writeFile(path.join(generationDir, "manifest.json"), manifestBytes);
	await writeFile(
		path.join(root, "pointer.json"),
		JSON.stringify({
			schema_version: "PortfolioGenerationPointerV1",
			current: {
				generation_id: generationId,
				manifest_sha256: createHash("sha256")
					.update(manifestBytes)
					.digest("hex"),
			},
			previous: null,
			updated_at: "2026-08-27T09:00:00.000Z",
		}),
	);
	return { generationDir, truthSha };
}

describe("project snapshot provenance", () => {
	test("binds parsing to the exact control-tower config bytes", async () => {
		const root = await mkdtemp(path.join(os.tmpdir(), "notion-config-digest-"));
		try {
			const source = await readFile(
				"./config/local-portfolio-control-tower.json",
			);
			const configPath = path.join(root, "control-tower.json");
			await writeFile(configPath, source);
			const expectedSha256 = createHash("sha256").update(source).digest("hex");

			await expect(
				loadLocalPortfolioControlTowerConfig(configPath, {
					expectedSha256,
				}),
			).resolves.toMatchObject({ version: 1 });

			await writeFile(configPath, Buffer.concat([source, Buffer.from("\n")]));
			await expect(
				loadLocalPortfolioControlTowerConfig(configPath, {
					expectedSha256,
				}),
			).rejects.toThrow("config SHA-256 mismatch");
		} finally {
			await rm(root, { recursive: true, force: true });
		}
	});

	test("binds attention authority to the current content-addressed portfolio generation", async () => {
		const root = await mkdtemp(
			path.join(os.tmpdir(), "notion-portfolio-generation-"),
		);
		try {
			const { truthSha } = await writePortfolioGenerationFixture(root);
			const legacyPath = path.join(root, "legacy.json");
			await writeFile(
				legacyPath,
				JSON.stringify({ generated_at: "stale", projects: [] }),
			);

			const authority = await loadPortfolioAttentionAuthority(legacyPath, root);

			expect(authority.generatedAt).toBe("2026-08-27T09:00:00.000Z");
			const reader = await import("../src/portfolio-generation-reader.js");
			expect(
				(
					await reader.readPortfolioTruth({
						legacyPath,
						generationRoot: root,
					})
				).generationCreatedAt,
			).toBe("2026-08-27T09:00:00.000Z");
			expect(authority.contentSha256).toBe(truthSha);
			expect(authority.byTitle.get("Generated Project")).toBe("active-product");
		} finally {
			await rm(root, { recursive: true, force: true });
		}
	});

	test("ignores the retired generation root variable", async () => {
		const root = await mkdtemp(
			path.join(os.tmpdir(), "notion-portfolio-retired-root-"),
		);
		try {
			await writePortfolioGenerationFixture(root);
			vi.stubEnv("HOME", path.join(root, "empty-home"));
			vi.stubEnv("PORTFOLIO_GENERATION_ROOT", undefined);
			vi.stubEnv("PERSONAL_OPS_PORTFOLIO_GENERATION_ROOT", root);
			vi.resetModules();
			const snapshot = await import("../src/notion/export-project-snapshot.js");
			const reader = await import("../src/portfolio-generation-reader.js");
			const legacyPath = path.join(root, "legacy.json");
			await writeFile(
				legacyPath,
				JSON.stringify({ generated_at: "legacy", projects: [] }),
			);
			expect(
				(await reader.readPortfolioTruth({ legacyPath })).authoritative,
			).toBe(false);
			await expect(
				snapshot.loadPortfolioAttentionAuthority(legacyPath),
			).rejects.toThrow(/pointer is required/);
		} finally {
			vi.unstubAllEnvs();
			await rm(root, { recursive: true, force: true });
		}
	});

	test("fails closed on legacy truth when no authoritative generation pointer exists", async () => {
		const root = await mkdtemp(
			path.join(os.tmpdir(), "notion-portfolio-legacy-"),
		);
		try {
			const legacyPath = path.join(root, "legacy.json");
			const legacyBytes = Buffer.from(
				JSON.stringify({
					generated_at: "2026-08-20T09:00:00.000Z",
					projects: [
						{
							identity: { display_name: "Legacy Project" },
							derived: { attention_state: "parked" },
						},
					],
				}),
			);
			await writeFile(legacyPath, legacyBytes);

			await expect(
				loadPortfolioAttentionAuthority(legacyPath, root),
			).rejects.toThrow(
				"Authoritative portfolio generation pointer is required",
			);
		} finally {
			await rm(root, { recursive: true, force: true });
		}
	});

	test("atomically publishes isolated output with owner-only mode and no temp residue", async () => {
		const root = await mkdtemp(
			path.join(os.tmpdir(), "notion-snapshot-output-"),
		);
		try {
			const outputPath = path.join(root, "isolated", "project-snapshot.json");
			await writeJsonAtomically(
				outputPath,
				{ state: "verified", count: 2 },
				{ allowedRoot: root },
			);

			expect(JSON.parse(await readFile(outputPath, "utf8"))).toEqual({
				state: "verified",
				count: 2,
			});
			expect((await stat(outputPath)).mode & 0o777).toBe(0o600);
			expect(await readdir(path.dirname(outputPath))).toEqual([
				"project-snapshot.json",
			]);
		} finally {
			await rm(root, { recursive: true, force: true });
		}
	});

	test("does not replace a prior snapshot when serialization fails", async () => {
		const root = await mkdtemp(
			path.join(os.tmpdir(), "notion-snapshot-atomic-failure-"),
		);
		try {
			const outputPath = path.join(root, "project-snapshot.json");
			await writeFile(outputPath, "prior\n", { mode: 0o600 });
			const circular: { self?: unknown } = {};
			circular.self = circular;

			await expect(writeJsonAtomically(outputPath, circular)).rejects.toThrow();
			expect(await readFile(outputPath, "utf8")).toBe("prior\n");
			expect(await readdir(root)).toEqual(["project-snapshot.json"]);
		} finally {
			await rm(root, { recursive: true, force: true });
		}
	});

	test("rejects a group-writable output directory before creating a snapshot", async () => {
		const root = await mkdtemp(
			path.join(os.tmpdir(), "notion-snapshot-unsafe-output-"),
		);
		try {
			await chmod(root, 0o770);
			await expect(
				writeJsonAtomically(path.join(root, "project-snapshot.json"), {
					ok: true,
				}),
			).rejects.toThrow("unsafe ownership, type, or mode");
			expect(await readdir(root)).toEqual([]);
		} finally {
			await chmod(root, 0o700);
			await rm(root, { recursive: true, force: true });
		}
	});

	test("rejects lexical escapes and symlinked output parents", async () => {
		const root = await mkdtemp(
			path.join(os.tmpdir(), "notion-snapshot-output-root-"),
		);
		const outside = await mkdtemp(
			path.join(os.tmpdir(), "notion-snapshot-output-outside-"),
		);
		try {
			await expect(
				writeJsonAtomically(
					path.join(root, "..", "escaped.json"),
					{ ok: true },
					{ allowedRoot: root },
				),
			).rejects.toThrow("escapes the allowed root");

			const linkedParent = path.join(root, "linked");
			await symlink(outside, linkedParent);
			await expect(
				writeJsonAtomically(
					path.join(linkedParent, "created", "project-snapshot.json"),
					{ ok: true },
					{ allowedRoot: root },
				),
			).rejects.toThrow("unsafe ownership, type, or mode");
			expect(await readdir(outside)).toEqual([]);
		} finally {
			await rm(root, { recursive: true, force: true });
			await rm(outside, { recursive: true, force: true });
		}
	});

	test("fails closed when the current generation manifest digest drifts", async () => {
		const root = await mkdtemp(
			path.join(os.tmpdir(), "notion-portfolio-invalid-"),
		);
		try {
			const { generationDir } = await writePortfolioGenerationFixture(root);
			await writeFile(
				path.join(generationDir, "manifest.json"),
				JSON.stringify({ tampered: true }),
			);
			await expect(
				loadPortfolioAttentionAuthority(path.join(root, "legacy.json"), root),
			).rejects.toThrow("portfolio generation manifest hash mismatch");
		} finally {
			await rm(root, { recursive: true, force: true });
		}
	});

	test("binds a live extraction to its source, watermark, and content", async () => {
		const config = await loadLocalPortfolioControlTowerConfig(
			"./config/local-portfolio-control-tower.json",
		);
		const pages: DataSourcePageRef[] = [
			{
				id: "aaaaaaaa-bbbb-cccc-dddd-eeeeeeeeeeee",
				url: "https://notion.so/example",
				title: "Example",
				lastEditedTime: "2026-07-12T09:30:00.000Z",
				properties: {},
			},
		];

		const snapshot = buildProjectSnapshot({
			pages,
			dataSourceId: "11111111-2222-3333-4444-555555555555",
			today: "2026-07-12",
			generatedAt: "2026-07-12T10:00:00.000Z",
			extractionRunId: "run-123",
			config,
			attentionAuthority: {
				generatedAt: "2026-07-12T09:00:00.000Z",
				contentSha256: "abc123",
				byTitle: new Map([["Example", "parked"]]),
			},
		});

		expect(snapshot.schema_version).toBe("2.0.0");
		expect(snapshot.extraction_run_id).toBe("run-123");
		expect(snapshot.source).toEqual({
			workspace: {
				state: "unavailable",
				reason:
					"Notion API response does not expose a stable workspace identifier",
			},
			data_source_id: "11111111-2222-3333-4444-555555555555",
			watermark: "2026-07-12T09:30:00.000Z",
		});
		expect(snapshot.live_read_receipt).toEqual({
			state: "verified",
			observed_at: "2026-07-12T10:00:00.000Z",
			page_count: 1,
		});
		expect(snapshot.attention_authority_receipt).toEqual({
			source: "GithubRepoAuditor",
			generated_at: "2026-07-12T09:00:00.000Z",
			content_sha256: "abc123",
			state: "verified",
		});
		expect(snapshot.projects[0]?.attention_authority).toMatchObject({
			state: "parked",
			default_attention: false,
		});
		expect(snapshot.projects[0]?.source_last_edited_at).toBe(
			"2026-07-12T09:30:00.000Z",
		);
		expect(snapshot.content_sha256).toBe(
			createHash("sha256")
				.update(JSON.stringify(snapshot.projects))
				.digest("hex"),
		);
	});

	test("carries each row's Notion page id through to the snapshot entry", async () => {
		const config = await loadLocalPortfolioControlTowerConfig(
			"./config/local-portfolio-control-tower.json",
		);
		const pages: DataSourcePageRef[] = [
			{
				id: "aaaaaaaa-bbbb-cccc-dddd-eeeeeeeeeeee",
				url: "https://notion.so/first",
				title: "First",
				properties: {},
			},
			{
				id: "11111111-2222-3333-4444-555555555555",
				url: "https://notion.so/second",
				title: "Second",
				properties: {},
			},
		];

		const snapshot = buildProjectSnapshot({
			pages,
			dataSourceId: "source",
			today: "2026-07-12",
			generatedAt: "2026-07-12T10:00:00.000Z",
			extractionRunId: "run-pageids",
			config,
		});

		// Page ids must stay aligned with their own row, not merely present.
		expect(
			snapshot.projects.map((project) => [project.title, project.page_id]),
		).toEqual([
			["First", "aaaaaaaa-bbbb-cccc-dddd-eeeeeeeeeeee"],
			["Second", "11111111-2222-3333-4444-555555555555"],
		]);
	});

	test("never substitutes a page id for a row the provider gave none", async () => {
		const config = await loadLocalPortfolioControlTowerConfig(
			"./config/local-portfolio-control-tower.json",
		);
		const pages = [
			{ url: "https://notion.so/idless", title: "Idless", properties: {} },
		] as unknown as DataSourcePageRef[];

		const snapshot = buildProjectSnapshot({
			pages,
			dataSourceId: "source",
			today: "2026-07-12",
			generatedAt: "2026-07-12T10:00:00.000Z",
			extractionRunId: "run-idless",
			config,
		});

		expect(snapshot.projects[0]?.page_id).toBeNull();
	});

	test("does not invent a watermark when source timestamps are absent", async () => {
		const config = await loadLocalPortfolioControlTowerConfig(
			"./config/local-portfolio-control-tower.json",
		);
		const snapshot = buildProjectSnapshot({
			pages: [],
			dataSourceId: "source",
			today: "2026-07-12",
			generatedAt: "2026-07-12T10:00:00.000Z",
			extractionRunId: "run-empty",
			config,
		});

		expect(snapshot.source.watermark).toBeNull();
		expect(snapshot.live_read_receipt.page_count).toBe(0);
		expect(snapshot.attention_authority_receipt.state).toBe("unavailable");
	});
});

test("watermark uses valid source instants with complete fractional precision", async () => {
	const config = await loadLocalPortfolioControlTowerConfig(
		"./config/local-portfolio-control-tower.json",
	);
	const latest = "2026-01-01T00:00:00.000002Z";
	const pages = [
		"invalid",
		"2026-02-30T00:00:00Z",
		"2026-01-01T01:00:00+02:00",
		latest,
		"2026-01-01T00:00:00.000001Z",
	].map((lastEditedTime, i) => ({
		lastEditedTime,
		title: String(i),
		id: String(i),
		url: "",
		properties: {},
	}));
	for (const order of [pages, [...pages].reverse()]) {
		const snapshot = buildProjectSnapshot({
			pages: order,
			dataSourceId: "source",
			today: "2026-01-01",
			config,
		});
		expect(snapshot.source.watermark).toBe(latest);
		expect(
			snapshot.projects.filter((p) => p.source_last_edited_at === null),
		).toHaveLength(2);
	}
});

test("intelligence uses the verified generation and never recovers a damaged one from legacy data", async () => {
	const root = await mkdtemp(path.join(os.tmpdir(), "verified-inventory-"));
	try {
		const generation = path.join(root, ".generation");
		const legacy = path.join(root, "legacy.json");
		vi.stubEnv("PROJECTS_ROOT", root);
		vi.stubEnv("PORTFOLIO_GENERATION_ROOT", generation);
		vi.stubEnv("PORTFOLIO_TRUTH_PATH", legacy);
		vi.resetModules();
		const { buildProjectIntelligenceDataset } =
			await import("../src/portfolio-audit/project-intelligence.js");
		const { createWorkbook, writeWorkbookFile } =
			await import("../src/workbooks/file-workbook.js");
		const { generationDir } = await writePortfolioGenerationFixture(
			generation,
			"example",
		);
		await mkdir(path.join(root, "example"));
		await writeFile(
			legacy,
			JSON.stringify({
				projects: [
					{
						identity: {
							project_key: "wrong",
							display_name: "Legacy",
							path: "example",
						},
					},
				],
			}),
		);
		await writeFile(
			path.join(root, "project-registry.md"),
			"| Project | Status |\n|---|---|\n| Generated Project | active |",
		);
		const book = createWorkbook();
		book.addWorksheet("Projects").addRow(["Project Name"]);
		await writeWorkbookFile(
			book,
			path.join(root, "PORTFOLIO-AUDIT-REPORT.xlsx"),
		);
		vi.useFakeTimers({ toFake: ["Date"] });
		try {
			for (const day of ["2026-08-27", "2026-09-03"]) {
				vi.setSystemTime(new Date(day + "T18:00:00Z"));
				expect(
					(await buildProjectIntelligenceDataset()).projects[0]?.lastActive,
				).toBe("");
			}
		} finally {
			vi.useRealTimers();
		}
		const result = await buildProjectIntelligenceDataset();
		expect(result.scope.sourceCoverage).toMatchObject({
			source: "generation",
			truth: { matched: 1 },
			registry: { matched: 1 },
		});
		expect(result.projects[0]?.projectKey).toBe("generated");
		expect(result.projects[0]?.primaryContextDoc).toBe("");
		await symlink("missing", path.join(root, "example", "CLAUDE.md"));
		await symlink(
			"../legacy.json",
			path.join(root, "example", "DISCOVERY-SUMMARY.md"),
		);
		await mkdir(path.join(root, "example", "docs"));
		await writeFile(
			path.join(root, "example", "docs", "overview.md"),
			"overview",
		);
		await symlink("docs/overview.md", path.join(root, "example", "README.md"));
		expect(
			(await buildProjectIntelligenceDataset()).projects[0]?.contextDocs,
		).toEqual(["README.md"]);
		await writeFile(path.join(root, "example", "AGENTS.md"), "Context");
		expect(
			(await buildProjectIntelligenceDataset()).projects[0]?.primaryContextDoc,
		).toBe("AGENTS.md");
		await writeFile(path.join(generationDir, "portfolio-truth.json"), "{}");
		await expect(buildProjectIntelligenceDataset()).rejects.toThrow(
			/integrity mismatch/,
		);
	} finally {
		vi.unstubAllEnvs();
		vi.resetModules();
		await rm(root, { recursive: true, force: true });
	}
});

test("activity cannot postdate any observation on the same Pacific day", async () => {
	const { indexTruthProjects } =
		await import("../src/portfolio-audit/portfolio-truth.js");
	const read = (value: string, limit: unknown = "2026-08-27T16:00:00.0001Z") =>
		indexTruthProjects(
			{ projects: [{ derived: { last_meaningful_activity_at: value } }] },
			"2026-09-03",
			{ cutoffs: ["2026-08-28T10:00:00Z", limit] },
		).rows[0]?.derived.last_meaningful_activity_at;
	for (const date of [
		"2026-08-27T17:00:00-07:00",
		"2026-08-27T16:00:00.0002Z",
		"2026-08-27T09:00:00",
		"2026-08-28",
	])
		expect(read(date)).toBeNull();
	for (const date of ["2026-08-27T09:00:00.00010-07:00", "2026-08-27"])
		expect(read(date)).toBe("2026-08-27");
	expect(read("2026-08-27", "bad")).toBeNull();
});
