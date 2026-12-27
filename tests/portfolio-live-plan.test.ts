import { test, expect, vi } from "vitest";
const { update, projects, builds } = vi.hoisted(() => ({
	update: vi.fn(),
	projects: vi.fn(),
	builds: vi.fn(),
}));
vi.mock("../src/cli/context.js", () => ({
	resolveRequiredNotionToken: () => "fixture",
}));
vi.mock("../src/config/workspace-ids.js", () => ({
	WorkspaceIds: { load: async () => ({ getDataSource: () => "projects" }) },
}));
vi.mock("../src/notion/notion-sdk.js", () => ({
	createNotionSdkClient: () => ({
		request: async () => ({ id: "projects", properties: {} }),
	}),
}));
vi.mock("../src/notion/direct-notion-client.js", () => ({
	DirectNotionClient: class {
		retrieveDataSource = async () => ({ titlePropertyName: "Name" });
		updatePageProperties = update;
	},
}));
vi.mock("../src/portfolio-audit/project-intelligence.js", () => ({
	buildProjectIntelligenceDataset: async () => ({
		projects: [],
		scope: { sourceCoverage: { source: "legacy" } },
	}),
	joinIntelligencePages: (rows: unknown[]) =>
		rows.map(() => ({
			state: "matched",
			row: { lastActive: "2024-02-02", projectKey: "stale" },
		})),
}));
vi.mock(
	"../src/notion/local-portfolio-control-tower-live.js",
	async (importOriginal) => ({
		...(await importOriginal<
			typeof import("../src/notion/local-portfolio-control-tower-live.js")
		>()),
		fetchProjectInventory: projects,
		fetchAllPages: builds,
	}),
);
test("legacy matches cannot authorize patches and oversized relations do not suppress dates or later pages", async () => {
	const { runActivityRefreshCommand } =
		await import("../src/notion/activity-refresh.js");
	const { main } =
		await import("../src/internal/notion-maintenance/fill-empty-local-project-fields.js");
	const ids = [
		"11111111-1111-4111-8111-111111111111",
		"22222222-2222-4222-8222-222222222222",
	];
	projects.mockResolvedValue(
		ids.map((id) => ({
			id,
			title: "Example",
			url: "",
			properties: {
				"Build Sessions": { type: "relation", relation: [], has_more: false },
			},
		})),
	);
	const sessions = Array.from({ length: 101 }, (_, i) => ({
		id: "aaaaaaaa-aaaa-4aaa-8aaa-" + String(i).padStart(12, "0"),
		title: "Build",
		properties: {
			"Session Date": { type: "date", date: { start: "2024-01-02" } },
			"Local Project": {
				type: "relation",
				relation: ids.map((id) => ({ id })),
			},
		},
	}));
	const log = vi.spyOn(console, "log").mockImplementation(() => {});
	try {
		for (const run of [
			() => runActivityRefreshCommand({ live: true }),
			() => main(["--live"]),
		]) {
			update.mockClear();
			builds.mockReset().mockResolvedValueOnce(sessions).mockResolvedValue([]);
			await run();
			expect(update.mock.calls.map(([patch]) => patch)).toEqual(
				ids.map((pageId) => ({
					pageId,
					properties: {
						"Last Build Session Date": { date: { start: "2024-01-02" } },
					},
				})),
			);
		}
		expect(
			log.mock.calls.some(([v]) => JSON.parse(v).oversizedBuildRelations === 2),
		).toBe(true);
	} finally {
		log.mockRestore();
	}
});
