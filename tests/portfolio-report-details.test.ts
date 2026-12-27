import { spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import { mkdtemp, mkdir, writeFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { test, expect } from "vitest";
const date = "2024-01-10T12:00:00Z";
const project = (key: string, relative: string, name = "Same") => ({
	identity: { project_key: key, path: relative, display_name: name },
	declared: { category: "Example", notes: "sensitive note" },
	derived: {
		attention_state: "active-product",
		stack: ["TypeScript"],
		last_meaningful_activity_at: key === "one" ? "2024-01-02T01:00:00Z" : null,
	},
});
const rows = [
	project("one", "one"),
	project("two", "nested/two"),
	project("third", "three", "Unique"),
];
function hash(s: string) {
	return createHash("sha256").update(s).digest("hex");
}
async function publish(
	root: string,
	projects: unknown[],
	schema = "0.12.0",
	generatedAt: string | null = date,
) {
	const truth = JSON.stringify({
		schema_version: schema,
		generated_at: generatedAt ?? undefined,
		projects,
	});
	// Keep the identity input in canonical key order.
	const core = {
		artifacts: [
			{
				contract_version: "ghra.portfolio_truth@" + schema,
				media_type: "application/json",
				name: "portfolio-truth.json",
				path: "portfolio-truth.json",
				sha256: hash(truth),
				size_bytes: Buffer.byteLength(truth),
			},
		],
		contract_version: "portfolio_generation_v1",
		created_at: date,
		github_security: {},
		prior_generation: null,
		producer: {},
		schema_version: "PortfolioGenerationManifestV1",
	};
	const identity = hash(JSON.stringify(core) + "\n");
	const generation_id = "portfolio-generation-" + identity.slice(0, 16);
	const dir = path.join(root, "releases", generation_id);
	await mkdir(dir, { recursive: true });
	const manifest = JSON.stringify({
		...core,
		generation_id,
		content_identity_sha256: identity,
	});
	const file = path.join(dir, "portfolio-truth.json");
	await writeFile(file, truth);
	await writeFile(path.join(dir, "manifest.json"), manifest);
	await writeFile(
		path.join(root, "pointer.json"),
		JSON.stringify({
			schema_version: "PortfolioGenerationPointerV1",
			current: { generation_id, manifest_sha256: hash(manifest) },
			previous: null,
			updated_at: date,
		}),
	);
	return { file, generation_id };
}
function run(root: string, ...args: string[]) {
	return spawnSync(
		process.execPath,
		["--import", "tsx", "src/portfolio-audit/report-details.ts", ...args],
		{
			encoding: "utf8",
			env: {
				PORTFOLIO_GENERATION_ROOT: root,
				HOME: root,
				TSX_DISABLE_CACHE: "1",
				TMPDIR: root,
			},
		},
	);
}
test("report preserves namesakes and unknown dates without emitting private notes", async () => {
	const root = await mkdtemp(path.join(tmpdir(), "details-"));
	try {
		for (const projects of [rows, [...rows].reverse()]) {
			const { generation_id } = await publish(root, projects);
			const result = run(root);
			expect(result.status, result.stderr).toBe(0);
			expect(result.stdout).not.toContain("sensitive note");
			const report = JSON.parse(result.stdout);
			expect(report).toMatchObject({
				generationId: generation_id,
				coverage: { usable: 3, unknownActivity: 2 },
			});
			expect(report.projects).toStrictEqual(
				projects.map(({ identity }) => ({
					...identity,
					shared_name: identity.display_name === "Same",
					attention_state: "active-product",
					category: "Example",
					stack: ["TypeScript"],
					last_activity_day_pacific:
						identity.project_key === "one" ? "2024-01-01" : null,
				})),
			);
		}
	} finally {
		await rm(root, { recursive: true, force: true });
	}
}, 20000);
test("no partial output, legacy fallback or write mode", async () => {
	const root = await mkdtemp(path.join(tmpdir(), "details-"));
	try {
		const fails = () => {
			const result = run(root);
			expect(result.status).toBe(1);
			expect(result.stdout).toBe("");
			expect(result.stderr).toContain("Portfolio details unavailable");
		};
		await writeFile(
			path.join(root, "portfolio-truth.json"),
			JSON.stringify({ projects: rows }),
		);
		fails();
		for (const invalid of [
			[],
			[rows[0], project("other", "one")],
			[rows[0], project("one", "other")],
			[project("", "one")],
			[project("one", "./one")],
		]) {
			await publish(root, invalid);
			fails();
		}
		for (const generated of [null, "2024-01-10T12:00:00.0000001Z"]) {
			await publish(root, rows, "0.12.0", generated);
			fails();
		}
		await publish(root, rows, "unsupported");
		fails();
		const { file } = await publish(root, rows);
		expect(run(root, "--live").status).toBe(2);
		await writeFile(file, "{}");
		fails();
	} finally {
		await rm(root, { recursive: true, force: true });
	}
}, 30000);
