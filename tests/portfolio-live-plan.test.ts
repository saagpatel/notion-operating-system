import { test, expect, vi } from "vitest";
const { update, projects, builds, data } = vi.hoisted(() => ({
	update: vi.fn(),
	data: {
		source: "legacy",
		doc: "",
		activity: "2024-02-02",
		columns: {
			"Last Active": { type: "date", id: "active" },
			Stack: { type: "rich_text", id: "stack" },
			"Recommendation Score": { type: "number", id: "score" },
			"Last Build Session Date": { type: "date", id: "when" },
			"Last Meaningful Work": { type: "rich_text", id: "work" },
			"Primary Context Doc": { type: "rich_text", id: "doc" },
		},
	},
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
		request: async () => ({ id: "projects", properties: data.columns }),
	}),
}));
vi.mock("../src/notion/direct-notion-client.js", () => ({
	DirectNotionClient: class {
		retrieveDataSource = async () => ({
			titlePropertyName: "Name",
			properties: data.columns,
		});
		updatePageProperties = update;
	},
}));
vi.mock("../src/portfolio-audit/project-intelligence.js", () => ({
	buildProjectIntelligenceDataset: async () => ({
		projects: [],
		scope: { sourceCoverage: { source: data.source } },
	}),
	joinIntelligencePages: (rows: unknown[]) =>
		rows.map(() => ({
			state: "matched",
			row: {
				primaryContextDoc: data.doc,
				stack: "Node",
				canonicalNotes: "Stack: Node.js",
				verifiedStack: "",
				relativePath: "alpha",
				lastActive: data.activity,
				projectKey: "stale",
			},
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
				"Last Build Session Date": { id: "when", type: "date", date: null },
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

test("generation plans leave missing context and run commands empty until a document is discovered", async () => {
	const { main } =
		await import("../src/internal/notion-maintenance/fill-empty-local-project-fields.js");
	const rich = { type: "rich_text", rich_text: [] };
	projects.mockResolvedValue([
		{
			id: "11111111-1111-4111-8111-111111111111",
			title: "Alpha",
			url: "",
			properties: {
				Name: { type: "title", title: [{ plain_text: "Alpha" }] },
				"Project Key": rich,
				"Local Path": rich,
				"Primary Context Doc": { ...rich, id: "doc" },
				"Last Meaningful Work": { ...rich, id: "work" },
				"Primary Run Command": rich,
				Stack: { ...rich, id: "stack" },
				"Recommendation Score": { type: "number", id: "score", number: 1 },
			},
		},
	]);
	builds.mockReset().mockResolvedValue([]);
	const log = vi.spyOn(console, "log").mockImplementation(() => {});
	try {
		data.source = "generation";
		for (const doc of ["", "AGENTS.md"]) {
			data.doc = doc;
			data.activity = doc ? "2024-02-02" : "";
			update.mockClear();
			await main(["--live"]);
			if (!doc) {
				expect(update).not.toHaveBeenCalled();
				continue;
			}
			const properties = update.mock.calls[0]?.[0].properties;
			expect(Object.keys(properties).sort()).toEqual([
				"Last Meaningful Work",
				"Primary Context Doc",
			]);
			expect(properties).toBeDefined();
			expect(properties).not.toHaveProperty("Primary Run Command");
			if (doc)
				expect(
					properties["Last Meaningful Work"].rich_text[0].text.content,
				).toBe("Latest recorded activity: 2024-02-02.");
			else expect(properties).not.toHaveProperty("Last Meaningful Work");
			if (doc)
				expect(
					properties["Primary Context Doc"].rich_text[0].text.content,
				).toBe(doc);
			else expect(properties).not.toHaveProperty("Primary Context Doc");
		}
	} finally {
		log.mockRestore();
		data.source = "legacy";
		data.doc = "";
	}
});

test("linked maintenance only fills explicitly empty dates for both kinds of match", async () => {
	const { main } =
		await import("../src/internal/notion-maintenance/fill-empty-local-project-fields.js");
	const id = "11111111-1111-4111-8111-111111111111";
	const empty = { type: "date", id: "when", date: null };
	const log = vi.spyOn(console, "log").mockImplementation(() => {});
	try {
		for (const source of ["generation", "legacy"]) {
			data.source = source;
			for (const cell of [
				empty,
				undefined,
				{ ...empty, date: {} },
				{ ...empty, incomplete: true },
				{ ...empty, id: "other" },
				{ ...empty, date: { start: "2020-02-03" } },
			]) {
				projects.mockResolvedValue([
					{
						id,
						title: "Example",
						url: "",
						properties: cell ? { "Last Build Session Date": cell } : {},
					},
				]);
				builds
					.mockReset()
					.mockResolvedValueOnce([
						{
							id: "22222222-2222-4222-8222-222222222222",
							title: "Build",
							properties: {
								"Session Date": { type: "date", date: { start: "2024-01-02" } },
								"Local Project": { type: "relation", relation: [{ id }] },
							},
						},
					])
					.mockResolvedValue([]);
				update.mockClear();
				await main(["--live"]);
				expect(
					update.mock.calls[0]?.[0].properties["Last Build Session Date"],
				).toEqual(
					cell === empty ? { date: { start: "2024-01-02" } } : undefined,
				);
			}
		}
	} finally {
		log.mockRestore();
		data.source = "legacy";
	}
});

test("incomplete and future live activity cannot authorize descriptions", async () => {
	const { main } =
		await import("../src/internal/notion-maintenance/fill-empty-local-project-fields.js");
	const log = vi.spyOn(console, "log").mockImplementation(() => {});
	vi.useFakeTimers({ toFake: ["Date"] });
	vi.setSystemTime(new Date("2026-03-23T09:00:00-07:00"));
	try {
		data.source = "generation";
		data.activity = "";
		for (const cell of [
			{ date: { start: "2026-03-23T17:00:00-07:00" } },
			{ date: { start: "2026-03-22" }, incomplete: true },
		]) {
			projects.mockResolvedValue([
				{
					id: "11111111-1111-4111-8111-111111111111",
					title: "Alpha",
					url: "",
					properties: {
						"Last Active": { type: "date", id: "active", ...cell },
						"Last Meaningful Work": {
							id: "work",
							type: "rich_text",
							rich_text: [],
						},
					},
				},
			]);
			update.mockClear();
			builds.mockReset().mockResolvedValue([]);
			await main(["--live"]);
			expect(update).not.toHaveBeenCalled();
		}
	} finally {
		vi.useRealTimers();
		data.source = "legacy";
		data.activity = "2024-02-02";
		log.mockRestore();
	}
});
