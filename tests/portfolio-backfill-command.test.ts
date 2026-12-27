import { expect, test, vi } from "vitest";
import { main } from "../src/internal/notion-maintenance/fill-empty-local-project-fields.js";
const { update, summary, pages } = vi.hoisted(() => ({
	update: vi.fn(),
	summary: vi.fn(),
	pages: vi.fn(),
}));
vi.mock("../src/cli/context.js", () => ({
	resolveRequiredNotionToken: () => "fixture",
}));
vi.mock("../src/config/workspace-ids.js", () => ({
	WorkspaceIds: { load: async () => ({ getDataSource: () => "projects" }) },
}));
vi.mock("../src/cli/command-summary.js", () => ({
	recordCommandOutputSummary: summary,
}));
vi.mock("../src/notion/notion-sdk.js", () => ({
	createNotionSdkClient: () => ({}),
}));
vi.mock("../src/notion/direct-notion-client.js", () => ({
	DirectNotionClient: class {
		updatePageProperties = update;
	},
}));
vi.mock("../src/portfolio-audit/project-intelligence.js", () => ({
	buildProjectIntelligenceDataset: async () => ({ projects: [] }),
}));
vi.mock(
	"../src/notion/local-portfolio-control-tower-live.js",
	async (original) => ({
		...(await original<
			typeof import("../src/notion/local-portfolio-control-tower-live.js")
		>()),
		fetchAllPages: async (_: unknown, id: string) =>
			id === "projects" ? pages() : [],
	}),
);
const rows = ["1", "2", "3"].map((n) => ({
	id: n.repeat(32),
	title: "Project " + n,
	url: "",
	properties: {},
}));
async function run(live: boolean) {
	const prior = process.exitCode;
	const log = vi.spyOn(console, "log").mockImplementation(() => {});
	try {
		process.exitCode = 0;
		summary.mockClear();
		await main(live ? ["--live"] : []);
		const result = JSON.parse(log.mock.calls.at(-1)![0]);
		expect(summary).toHaveBeenCalledExactlyOnceWith(result);
		return { result, exit: process.exitCode };
	} finally {
		process.exitCode = prior;
		log.mockRestore();
	}
}
test("partial failures are visible and later pages are still attempted", async () => {
	pages.mockReturnValue(rows);
	update
		.mockReset()
		.mockImplementation(async ({ pageId }) => ({ id: pageId }))
		.mockRejectedValueOnce(new Error("unavailable"))
		.mockResolvedValueOnce({ id: rows[0]!.id });
	const { result, exit } = await run(true);
	expect(exit).toBe(1);
	expect(result).toMatchObject({
		ok: false,
		live: true,
		projectsNeedingUpdates: 3,
		projectsUpdated: 1,
		failureCount: 2,
		failures: [{ title: "Project 1" }, { title: "Project 2" }],
	});
	expect(update.mock.calls.map(([call]) => call.pageId)).toEqual(
		rows.map((row) => row.id),
	);
});
test("dry runs, empty plans, acknowledged writes and total failure", async () => {
	pages.mockReturnValue(rows);
	update.mockReset().mockImplementation(async ({ pageId }) => ({ id: pageId }));
	expect(await run(false)).toMatchObject({
		exit: 0,
		result: {
			ok: true,
			projectsNeedingUpdates: 3,
			projectsUpdated: 0,
			failureCount: 0,
		},
	});
	expect(update).not.toHaveBeenCalled();
	expect(await run(true)).toMatchObject({
		exit: 0,
		result: { ok: true, projectsUpdated: 3, failureCount: 0 },
	});
	update.mockRejectedValue(new Error("unavailable"));
	expect(await run(true)).toMatchObject({
		exit: 1,
		result: { ok: false, projectsUpdated: 0, failureCount: 3 },
	});
	pages.mockReturnValue([]);
	update.mockClear();
	expect(await run(true)).toMatchObject({
		exit: 0,
		result: {
			ok: true,
			projectsNeedingUpdates: 0,
			projectsUpdated: 0,
			failureCount: 0,
		},
	});
	expect(update).not.toHaveBeenCalled();
});
