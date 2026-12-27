import { expect, test } from "vitest";
import {
	buildDateProperties,
	healthProperties,
} from "../src/internal/notion-maintenance/fill-empty-local-project-fields.js";
test("build dates require real linked evidence", () => {
	const missing = { buildSessions: [], workflowRuns: [] };
	expect(buildDateProperties("", "2025-01-01", missing)).toEqual({});
	const linked = {
		...missing,
		buildSessions: [
			{ sessionDate: "2024-12-30" },
			{ sessionDate: "2025-01-02" },
		],
	};
	expect(buildDateProperties("", "2025-01-01", linked)).toEqual({
		"Last Build Session Date": { date: { start: "2024-12-30" } },
	});
	expect(buildDateProperties("2024-12-01", "2025-01-01", linked)).toEqual({});
});
test("health payload preserves complete Unicode text and bounds extreme input", () => {
	const prefix = "[security: 1 open secrets] ";
	for (const n of [3000, 210000]) {
		const text = prefix.padEnd(1999, "a") + "🧭" + "x".repeat(n) + ".";
		const result = healthProperties(
			"",
			{ projectHealthNotes: text },
			"generic",
		);
		const { rich_text } = result["Project Health Notes"] as {
			rich_text: { text: { content: string } }[];
		};
		expect(rich_text.length).toBeLessThanOrEqual(100);
		expect(
			rich_text.every(
				(item) =>
					item.text.content.length <= 2000 &&
					Buffer.from(item.text.content).toString() === item.text.content,
			),
		).toBe(true);
		const payload = rich_text.map((item) => item.text.content).join("");
		if (n === 3000) expect(payload).toBe(text);
		else {
			expect(payload.startsWith(prefix)).toBe(true);
			expect(payload.endsWith("…")).toBe(true);
		}
	}
	expect(healthProperties("existing", undefined, "generic")).toEqual({});
});

test("workflow-only and mixed evidence use the newest eligible event", () => {
	for (const buildSessions of [[], [{ sessionDate: "2024-12-29" }]]) {
		expect(
			buildDateProperties("", "2025-01-01", {
				buildSessions,
				workflowRuns: [{ occurredAt: "2024-12-31" }],
			}),
		).toEqual({ "Last Build Session Date": { date: { start: "2024-12-31" } } });
	}
});
test("the nineteenth full chunk is preserved and only overflow gets a separate ellipsis", () => {
	const exact = "x".repeat(37999) + ".";
	for (const note of [exact, exact + "y."]) {
		const payload = healthProperties("", { projectHealthNotes: note }, "")[
			"Project Health Notes"
		] as { rich_text: { text: { content: string } }[] };
		const parts = payload.rich_text.map((item) => item.text.content);
		expect(parts.slice(0, 19).join("")).toBe(exact);
		expect(parts.slice(19)).toEqual(note === exact ? [] : ["…"]);
	}
});
test("direct maintenance loads env file overrides before resolving portfolio paths", async () => {
	const { vi } = await import("vitest");
	const fs = await import("node:fs/promises");
	const { tmpdir } = await import("node:os");
	const path = await import("node:path");
	const dir = await fs.mkdtemp(path.join(tmpdir(), "maintenance-env-"));
	const env = path.join(dir, ".env");
	const root = path.join(dir, "projects");
	const truth = path.join(dir, "truth.json");
	try {
		await fs.writeFile(
			env,
			"PROJECTS_ROOT=" +
				JSON.stringify(root) +
				"\nPORTFOLIO_TRUTH_PATH=" +
				JSON.stringify(truth) +
				"\n",
		);
		vi.stubEnv("PROJECTS_ROOT", undefined);
		vi.stubEnv("PORTFOLIO_TRUTH_PATH", undefined);
		vi.resetModules();
		vi.doMock("dotenv", async () => {
			const real = await vi.importActual<typeof import("dotenv")>("dotenv");
			return { ...real, config: () => real.config({ path: env, quiet: true }) };
		});
		const read = vi.fn(async () => {
			throw new Error("fixture");
		});
		const workbook = vi.fn(async () => {
			throw new Error("fixture");
		});
		vi.doMock("../src/portfolio-generation-reader.js", () => ({
			readPortfolioTruth: read,
		}));
		vi.doMock("../src/workbooks/file-workbook.js", () => ({
			readWorkbook: workbook,
		}));
		await import("../src/internal/notion-maintenance/fill-empty-local-project-fields.js");
		const { buildProjectIntelligenceDataset } =
			await import("../src/portfolio-audit/project-intelligence.js");
		await expect(buildProjectIntelligenceDataset()).rejects.toThrow();
		expect(read).toHaveBeenCalledWith({ legacyPath: truth });
		expect(workbook).toHaveBeenCalledWith(
			path.join(root, "PORTFOLIO-AUDIT-REPORT.xlsx"),
		);
	} finally {
		vi.doUnmock("dotenv");
		vi.doUnmock("../src/portfolio-generation-reader.js");
		vi.doUnmock("../src/workbooks/file-workbook.js");
		vi.unstubAllEnvs();
		vi.resetModules();
		await fs.rm(dir, { recursive: true, force: true });
	}
});
