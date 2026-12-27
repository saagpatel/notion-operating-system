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
		fetchAllPages: async (_: unknown, id: string) => {
			if (id === "projects" && data.provider) {
				const { fetchAllPages } =
					await original<
						typeof import("../src/notion/local-portfolio-control-tower-live.js")
					>();
				const client = {
					request: async () => ({
						results: data.provider,
						has_more: false,
						next_cursor: null,
					}),
				};
				return fetchAllPages(
					client as unknown as Parameters<typeof fetchAllPages>[0],
					id,
					"Name",
				);
			}
			return data[id] ?? [];
		},
	}),
);
const id = (n: number) => "aaaaaaaa-aaaa-4aaa-8aaa-" + String(n).repeat(12);
const page = (n: number, title: string, path: string) => ({
	id: id(n),
	title,
	properties: {
		"Build Sessions": { type: "relation", has_more: false, relation: [] },
		"Local Path": { rich_text: [{ plain_text: path }] },
	},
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
	const linked = page(1, "One", "Group/A-B");
	const pages = [
		{
			...linked,
			properties: {
				...linked.properties,
				"Build Sessions": {
					type: "relation",
					has_more: false,
					relation: [{ id: id(8) }],
				},
			},
		},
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
			"Build Sessions": { relation: [{ id: id(8) }, { id: id(4) }] },
		});
		expect(writes[id(2)]).toEqual({
			"Last Build Session Date": { date: { start: "2024-02-14" } },
		});
		expect(writes[id(3)]).toBeUndefined();
	}
});
test("disputed intelligence cannot advance activity but directly linked builds still count", async () => {
	const one = source("Alpha", "one");
	const two = source("Al-pha", "two", "2024-04-01");
	const good = source("Good", "good");
	const first = page(1, "Alpha", "one");
	const control = page(3, "Good", "good");
	data.builds = [build];
	data.events = [];
	for (const [sources, projects] of [
		[[one, two], [first]],
		[[two, one], [first]],
		[[one], [first, page(2, "Al-pha", "two")]],
		[[two], [page(1, "Alpha", "")]],
	] as const) {
		data.sources = [...sources, good];
		data.projects = [...projects, control];
		expect(await run(false)).toMatchObject({
			lastActiveUpdates: 1,
			buildDateUpdates: 1,
		});
		expect(update).not.toHaveBeenCalled();
		expect(await run()).toMatchObject({
			lastActiveUpdates: 1,
			buildDateUpdates: 1,
		});
		expect(update.mock.calls.map(([x]) => x.pageId)).toEqual([id(1), id(3)]);
		const direct = update.mock.calls[0]![0].properties;
		expect(direct).not.toHaveProperty("Last Active");
		expect(direct["Last Build Session Date"]).toEqual({
			date: { start: "2024-02-01" },
		});
		expect(update.mock.calls[1]![0].properties["Last Active"]).toEqual({
			date: { start: good.lastActive },
		});
	}
});
test("two rows claiming the same ID cannot receive even a directly linked build", async () => {
	data.builds = [build];
	data.events = [];
	data.sources = [
		source("Alpha", "one"),
		source("Other", "two"),
		source("Good", "good"),
	];
	data.projects = [
		page(1, "Alpha", "one"),
		{ ...page(2, "Other", "two"), id: id(1).replaceAll("-", "") },
		page(3, "Good", "good"),
	];
	expect(await run()).toMatchObject({
		withheldActivityTitles: ["Alpha", "Other"],
		changedRows: 1,
	});
	expect(update.mock.calls.map(([x]) => x.pageId)).toEqual([id(3)]);
});
test("a competing legacy path blocks activity and symbol labels remain distinct", async () => {
	data.builds = [];
	data.events = [];
	data.sources = [
		source("Atlas", "Group/Atlas"),
		source("+1", "plus"),
		source("-1", "minus"),
		source("\u2600\ufe0f", "sun"),
		source("\u2601\ufe0f", "cloud"),
	];
	data.projects = [
		page(1, "Atlas", ""),
		page(2, "Renamed", "Group/Atlas."),
		page(3, "+1", "plus"),
		page(4, "-1", "minus"),
		page(5, "\u2600\ufe0f", "sun"),
		page(6, "\u2601\ufe0f", "cloud"),
	];
	expect(await run()).toMatchObject({
		lastActiveUpdates: 4,
		withheldActivityTitles: ["Atlas", "Renamed"],
	});
	expect(update.mock.calls.map(([x]) => x.pageId)).toEqual([
		id(3),
		id(4),
		id(5),
		id(6),
	]);
});
test("only an uncontested title owner can retain its legacy path", async () => {
	data.events = [];
	data.builds = [];
	const owner = source("Atlas", "Group/Atlas");
	const old = page(1, "Atlas", "Group/Atlas.");
	const control = page(2, " research  AND development ", "");
	const other = source("Research & Development", "science");
	data.projects = [old, control];
	data.sources = [owner, other];
	expect(await run()).toMatchObject({
		lastActiveUpdates: 2,
		withheldActivityTitles: [],
	});
	expect(
		update.mock.calls.map(([x]) => x.properties["Last Active"].date.start),
	).toEqual([owner.lastActive, other.lastActive]);
	data.sources = [owner, other, source("Different", "Group/Atlas.")];
	expect((await run()).withheldActivityTitles).toEqual(["Atlas"]);
	expect(update.mock.calls.map(([x]) => x.pageId)).toEqual([id(2)]);
	data.sources = [owner, other];
	data.projects = [old, control, page(3, "Different", "Group/Atlas")];
	expect((await run()).withheldActivityTitles).toEqual(["Atlas", "Different"]);
	expect(update.mock.calls.map(([x]) => x.pageId)).toEqual([id(2)]);
});
test("compact destinations receive dashed evidence without changing the write target", async () => {
	const compact = id(1).replaceAll("-", "").toUpperCase();
	data.projects = [{ ...page(1, "One", "one"), id: compact }];
	data.sources = [];
	data.builds = [build, { ...build, id: id(4).replaceAll("-", "") }];
	data.events = [
		{
			id: id(7),
			title: "Run",
			properties: {
				"Local Project": { relation: [{ id: id(1) }] },
				"Signal Type": { select: { name: "Workflow Run" } },
				"Occurred At": { date: { start: "2024-02-14" } },
			},
		},
	];
	await run();
	expect(update).toHaveBeenCalledExactlyOnceWith({
		pageId: compact,
		properties: {
			"Build Sessions": { relation: [{ id: id(4) }] },
			"Last Build Session Date": { date: { start: "2024-02-14" } },
		},
	});
});

test("provider previews cannot replace a partial or unknown relation, but direct dates still advance", async () => {
	const links = Array.from({ length: 26 }, (_, i) => ({
		id: "bbbbbbbb-bbbb-4bbb-8bbb-" + String(i).padStart(12, "0"),
	}));
	data.builds = [build];
	data.events = [];
	data.sources = [];
	try {
		for (const has_more of [true, undefined, false]) {
			const relation = has_more === false ? links : links.slice(0, 25);
			data.provider = [
				{
					id: id(1),
					url: "",
					properties: {
						Name: { type: "title", title: [{ plain_text: "Atlas" }] },
						"Build Sessions": {
							id: "build",
							type: "relation",
							relation,
							has_more,
						},
					},
				},
			];
			const result = await run();
			expect(result.buildDateUpdates).toBe(1);
			const patch = update.mock.calls[0]![0].properties;
			expect(patch["Last Build Session Date"].date.start).toBe("2024-02-01");
			if (has_more === false)
				expect(patch["Build Sessions"].relation).toEqual([
					...links,
					{ id: id(4) },
				]);
			else {
				expect(patch).not.toHaveProperty("Build Sessions");
				expect(result.withheldBuildRelations).toBe(1);
			}
		}
	} finally {
		delete data.provider;
	}
});

test("validate original direct IDs and use previews only to prove presence", async () => {
	data.sources = [];
	data.events = [];
	for (const bad of ["", "  ", "not-a-reference"]) {
		data.projects = [page(1, "One", "one")];
		data.builds = [build, { ...build, id: bad }];
		expect(await run()).toMatchObject({
			buildDateUpdates: 1,
			buildRelationUpdates: 0,
			withheldBuildRelations: 1,
		});
		expect(update.mock.calls[0]![0].properties).toEqual({
			"Last Build Session Date": { date: { start: "2024-02-01" } },
		});
	}
	data.builds = [build];
	data.projects = [
		{
			...page(1, "One", "one"),
			properties: {
				"Build Sessions": {
					type: "relation",
					has_more: true,
					relation: [{ id: id(4).replaceAll("-", "") }],
				},
			},
		},
	];
	expect(await run()).toMatchObject({
		buildDateUpdates: 1,
		buildRelationUpdates: 0,
		withheldBuildRelations: 0,
	});
	expect(update.mock.calls[0]![0].properties).not.toHaveProperty(
		"Build Sessions",
	);
});

test("only exact ID spellings and at most 100 links authorize replacement", async () => {
	data.sources = [];
	data.events = [];
	for (const count of [99, 100]) {
		const relation = Array.from({ length: count }, (_, i) => ({
			id: "bbbbbbbb-bbbb-4bbb-8bbb-" + String(i).padStart(12, "0"),
		}));
		data.projects = [
			{
				...page(1, "One", "one"),
				properties: {
					"Build Sessions": { type: "relation", has_more: false, relation },
				},
			},
		];
		data.builds = [build];
		expect(await run()).toMatchObject({
			buildDateUpdates: 1,
			withheldBuildRelations: count === 100 ? 1 : 0,
		});
		const props = update.mock.calls[0]![0].properties;
		if (count === 99)
			expect(props["Build Sessions"].relation).toEqual([
				...relation,
				{ id: build.id },
			]);
		else expect(props).not.toHaveProperty("Build Sessions");
	}
	data.projects = [page(1, "One", "one")];
	for (const bad of [
		" " + id(4),
		id(4) + " ",
		id(4) + "\n",
		id(4).replace("-", ""),
	]) {
		data.builds = [{ ...build, id: bad }];
		expect(await run()).toMatchObject({
			buildDateUpdates: 1,
			withheldBuildRelations: 1,
		});
		expect(update.mock.calls[0]![0].properties).not.toHaveProperty(
			"Build Sessions",
		);
	}
});
test("path reads preserve significant spaces when checking a competing fallback", async () => {
	data.projects = [page(1, "Dotted", " Widget."), page(2, "Widget", "")];
	data.events = [];
	data.builds = [];
	data.sources = [
		source("Dotted", " Widget."),
		source("Widget", "Group/Widget"),
	];
	expect((await run()).lastActiveUpdates).toBe(2);
	data.projects = [page(1, "Dotted", "Widget."), page(2, "Widget", "")];
	expect((await run()).withheldActivityTitles).toEqual(["Dotted", "Widget"]);
	expect(update).not.toHaveBeenCalled();
});
test("stored historical paths veto empty claimants before any activity write", async () => {
	data.builds = [];
	data.events = [];
	data.sources = [
		source("Dotted", "Group/Atlas."),
		source("Good", "Group/Good"),
	];
	for (const stored of ["Group/Atlas", "Group/./Atlas/", "Group/x/../Atlas/"]) {
		const first = page(1, "Former", stored),
			second = page(2, "Dotted", "");
		for (const order of [
			[first, second],
			[second, first],
		]) {
			data.projects = [...order, page(3, "Good", "")];
			expect((await run()).withheldActivityTitles).toEqual(
				order.map((p) => p.title),
			);
			expect(update.mock.calls.map(([x]) => x.pageId)).toEqual([id(3)]);
		}
	}
});
