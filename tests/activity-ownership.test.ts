import { test, expect, vi } from "vitest";
import { runActivityRefreshCommand } from "../src/notion/activity-refresh.js";
const { update, data } = vi.hoisted(() => ({
	update: vi.fn(),
	data: {} as Record<string, unknown[]>,
}));
vi.mock("../src/cli/context.js", () => ({
	resolveRequiredNotionToken: () => "fixture",
}));
vi.mock("../src/cli/command-summary.js", () => ({
	recordCommandOutputSummary: vi.fn(),
}));
vi.mock("../src/notion/notion-sdk.js", () => ({
	createNotionSdkClient: () => ({}),
}));
vi.mock("../src/notion/direct-notion-client.js", () => ({
	DirectNotionClient: class {
		retrieveDataSource = async () => ({ titlePropertyName: "Name" });
		updatePageProperties = update;
	},
}));
vi.mock("../src/portfolio-audit/project-intelligence.js", () => ({
	buildProjectIntelligenceDataset: async () => ({ projects: data.sources }),
}));
vi.mock("../src/notion/local-portfolio-control-tower.js", () => ({
	DEFAULT_LOCAL_PORTFOLIO_CONTROL_TOWER_PATH: "fixture",
	loadLocalPortfolioControlTowerConfig: async () => ({
		database: { dataSourceId: "projects" },
		relatedDataSources: { buildLogId: "builds" },
		phase5ExternalSignals: { events: { dataSourceId: "events" } },
	}),
}));
vi.mock(
	"../src/notion/local-portfolio-control-tower-live.js",
	async (original) => ({
		...(await original<
			typeof import("../src/notion/local-portfolio-control-tower-live.js")
		>()),
		fetchAllPages: async (_: unknown, id: string) => data[id] ?? [],
	}),
);
const id = (n: number) => "aaaaaaaa-aaaa-4aaa-8aaa-" + String(n).repeat(12);
const page = (n: number, title: string, path: string) => ({
	id: id(n),
	title,
	properties: { "Local Path": { rich_text: [{ plain_text: path }] } },
});
const source = (
	projectName: string,
	relativePath: string,
	lastActive = "2024-03-02",
) => ({ projectName, relativePath, lastActive });
const build = {
	id: id(4),
	title: "direct",
	properties: {
		"Session Date": { date: { start: "2024-02-01" } },
		"Local Project": { relation: [{ id: id(1) }] },
	},
};
async function run(live = true) {
	update.mockClear();
	const log = vi.spyOn(console, "log").mockImplementation(() => {});
	try {
		await runActivityRefreshCommand({ live });
		return JSON.parse(log.mock.calls.at(-1)![0]);
	} finally {
		log.mockRestore();
	}
}

test("neither identical nor punctuation-colliding paths can transfer builds or workflow evidence", async () => {
	data.sources = [];
	data.builds = [build];
	data.events = [
		{
			id: id(5),
			title: "Workflow",
			properties: {
				"Local Project": { relation: [{ id: id(2) }] },
				"Signal Type": { select: { name: "Workflow Run" } },
				"Occurred At": { date: { start: "2024-02-14" } },
			},
		},
	];
	const pages = [
		page(1, "One", "Group/A-B"),
		page(2, "Two", "Group/AB"),
		page(3, "Three", "Group/A-B"),
	];
	for (const order of [pages, [...pages].reverse()]) {
		data.projects = order;
		expect(await run(false)).toMatchObject({
			changedRows: 2,
			buildDateUpdates: 2,
			buildRelationUpdates: 1,
		});
		expect(update).not.toHaveBeenCalled();
		await run();
		expect(update).toHaveBeenCalledTimes(2);
		const writes = Object.fromEntries(
			update.mock.calls.map(([x]) => [x.pageId, x.properties]),
		);
		expect(writes[id(1)]).toEqual({
			"Last Build Session Date": { date: { start: "2024-02-01" } },
			"Build Sessions": { relation: [{ id: id(4) }] },
		});
		expect(writes[id(2)]).toEqual({
			"Last Build Session Date": { date: { start: "2024-02-14" } },
		});
		expect(writes[id(3)]).toBeUndefined();
	}
});
