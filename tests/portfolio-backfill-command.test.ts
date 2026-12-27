import { loadLocalPortfolioControlTowerConfig } from "../src/notion/local-portfolio-control-tower.js";
import { expect, test, vi } from "vitest";
import { main } from "../src/internal/notion-maintenance/fill-empty-local-project-fields.js";
const { update, summary, pages, evidence } = vi.hoisted(() => ({
	update: vi.fn(),
	summary: vi.fn(),
	pages: vi.fn(),
	evidence: {
		lastActive: "",
		projects: [] as {
			projectName: string;
			relativePath: string;
			primaryTool: string;
			canonicalCategory?: string;
			stack?: string;
			verifiedStack?: string[];
		}[],
		primaryTool: "",
		contextQuality: "",
		external: "",
		sync: "",
		sourceId: "",
		eventId: "",
	},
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
	buildProjectIntelligenceDataset: async () => ({
		projects: evidence.projects.length
			? evidence.projects
			: evidence.lastActive
				? [
						{
							projectName: "Project 1",
							relativePath: "Group/Project 1",
							lastActive: evidence.lastActive,
							primaryTool: evidence.primaryTool,
							contextQuality: evidence.contextQuality,
						},
					]
				: [],
	}),
}));
vi.mock(
	"../src/notion/local-portfolio-control-tower-live.js",
	async (original) => ({
		...(await original<
			typeof import("../src/notion/local-portfolio-control-tower-live.js")
		>()),
		fetchAllPages: async (_: unknown, id: string) => {
			if (id === "projects") return pages();
			const source = id === evidence.sourceId;
			const start = source
				? evidence.sync
				: id === evidence.eventId
					? evidence.external
					: "";
			if (!start) return [];
			return [
				{
					id: (source ? "4" : "5").repeat(32),
					url: "",
					title: "Signal",
					properties: {
						"Local Project": { relation: [{ id: rows[0]!.id }] },
						Status: { select: { name: "Active" } },
						[source ? "Last Synced At" : "Occurred At"]: { date: { start } },
					},
				},
			];
		},
	}),
);
const rows = ["1", "2", "3"].map((n) => ({
	id: "aaaaaaaa-aaaa-4aaa-8aaa-" + n.repeat(12),
	title: "Project " + n,
	url: "",
	properties: {},
}));
async function run(live: boolean, extra: string[] = []) {
	const prior = process.exitCode;
	const log = vi.spyOn(console, "log").mockImplementation(() => {});
	try {
		process.exitCode = 0;
		summary.mockClear();
		await main(live ? ["--live", ...extra] : []);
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
		fieldCounts: { Status: 3 },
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

test("backfill never substitutes the run date or local activity for missing events", async () => {
	const config = await loadLocalPortfolioControlTowerConfig();
	evidence.sourceId = config.phase5ExternalSignals!.sources.dataSourceId;
	evidence.eventId = config.phase5ExternalSignals!.events.dataSourceId;
	const fields = [
		"Last Active",
		"External Signal Updated",
		"Latest External Activity",
	];
	async function patch(start?: string, extra: string[] = []) {
		pages.mockReturnValue([
			{
				...rows[0],
				properties: Object.fromEntries(
					fields.map((name) => [
						name,
						{ type: "date", date: start ? { start } : null },
					]),
				),
			},
		]);
		update
			.mockReset()
			.mockImplementation(async ({ pageId }) => ({ id: pageId }));
		const { result } = await run(true, extra);
		expect(result.ok).toBe(true);
		const props = update.mock.calls[0]![0].properties;
		expect(result.fieldCounts).toEqual(
			Object.fromEntries(Object.keys(props).map((k) => [k, 1])),
		);
		return props;
	}
	try {
		for (const value of ["", "invalid", "2999-01-01"]) {
			evidence.lastActive = evidence.external = evidence.sync = value;
			const props = await patch(undefined, ["--today", "2999-02-01"]);
			for (const name of [...fields, "Last Meaningful Work"])
				expect(props).not.toHaveProperty(name);
			expect(props).toHaveProperty("Recommendation Updated");
		}
		evidence.lastActive = "2023-03-01";
		evidence.external = evidence.sync = "";
		const local = await patch(undefined, ["--today", "2023-03-02"]);
		expect(local["Recommendation Updated"]).toEqual({
			date: { start: "2023-03-02" },
		});
		expect(local["Last Active"]).toEqual({
			date: { start: evidence.lastActive },
		});
		expect(JSON.stringify(local["Last Meaningful Work"])).toContain(
			evidence.lastActive,
		);
		expect(local).not.toHaveProperty("Latest External Activity");
		expect(local).not.toHaveProperty("External Signal Updated");
		evidence.sync = "2023-02-02";
		const synced = await patch();
		expect(synced["External Signal Updated"]).toEqual({
			date: { start: evidence.sync },
		});
		expect(synced).not.toHaveProperty("Latest External Activity");
		// The existing summary uses event time first, and sync time only without an event.
		evidence.external = "2023-02-01";
		const events = await patch();
		expect(events["Latest External Activity"]).toEqual({
			date: { start: evidence.external },
		});
		expect(events["External Signal Updated"]).toEqual({
			date: { start: evidence.external },
		});
		const midnight = await patch("2023-03-01T01:00:00Z");
		expect(JSON.stringify(midnight["Last Meaningful Work"])).toContain(
			"2023-02-28",
		);
		expect(await patch("2023-03-01garbage")).not.toHaveProperty(
			"Last Meaningful Work",
		);
		const existing = await patch("2023-01-01");
		for (const name of fields) expect(existing).not.toHaveProperty(name);
		expect(JSON.stringify(existing["Last Meaningful Work"])).toContain(
			"2023-01-01",
		);
	} finally {
		evidence.lastActive = evidence.external = evidence.sync = "";
	}
});

test("only fills empty registry selects with supplied values", async () => {
	const tool = "Primary Tool",
		quality = "Context Quality";
	async function patch(properties = {}) {
		pages.mockReturnValue([{ ...rows[0], properties }]);
		update
			.mockReset()
			.mockImplementation(async ({ pageId }) => ({ id: pageId }));
		const { result } = await run(true);
		expect(result.ok).toBe(true);
		const props = update.mock.calls[0]![0].properties;
		for (const key of [tool, quality])
			expect(result.fieldCounts[key]).toBe(key in props ? 1 : undefined);
		return props;
	}
	try {
		const absent = await patch();
		expect(absent).not.toHaveProperty(tool);
		expect(absent).not.toHaveProperty(quality);
		evidence.lastActive = "2023-01-01";
		evidence.primaryTool = "claude-code";
		evidence.contextQuality = " ";
		const partial = await patch();
		expect(partial[tool]).toEqual({ select: { name: "claude-code" } });
		expect(partial).not.toHaveProperty(quality);
		evidence.contextQuality = "full";
		const known = await patch({ [tool]: { select: { name: "codex" } } });
		expect(known).not.toHaveProperty(tool);
		expect(known[quality]).toEqual({ select: { name: "full" } });
		expect(
			await patch({ [quality]: { select: { name: "standard" } } }),
		).not.toHaveProperty(quality);
	} finally {
		evidence.lastActive = evidence.primaryTool = evidence.contextQuality = "";
	}
});

test("ambiguous sources and destinations withhold the entire disputed patch", async () => {
	const source = {
		projectName: "Project 1",
		relativePath: "Group/Project 1",
		primaryTool: "codex",
	};
	const alias = {
		projectName: "Project-1",
		relativePath: "Second",
		primaryTool: "claude-code",
	};
	try {
		for (const projects of [[source, alias], [alias, source], [source]]) {
			evidence.projects = projects;
			const disputed =
				projects.length === 1
					? [rows[0], { ...rows[2], title: "Project-1" }]
					: [rows[0]];
			pages.mockReturnValue([...disputed, rows[1]]);
			update
				.mockReset()
				.mockImplementation(async ({ pageId }) => ({ id: pageId }));
			const { result } = await run(true);
			expect(result.withheldTitles).toEqual(disputed.map((p) => p!.title));
			expect(update.mock.calls.map(([arg]) => arg.pageId)).toEqual([
				rows[1]!.id,
			]);
		}
	} finally {
		evidence.projects = [];
	}
});

test("exact path survives repeat backfill and competing ID or path claims block both pages", async () => {
	const relativePath = "Group/Project 1";
	const first = rows[0]!;
	const withPath = (row: typeof first, path: string) => ({
		...row,
		properties: { "Local Path": { rich_text: [{ plain_text: path }] } },
	});
	async function apply(batch: typeof rows) {
		pages.mockReturnValue(batch);
		update
			.mockReset()
			.mockImplementation(async ({ pageId }) => ({ id: pageId }));
		return (await run(true)).result;
	}
	try {
		evidence.projects = [
			{ projectName: first.title, relativePath, primaryTool: "codex" },
		];
		await apply([first]);
		const path =
			update.mock.calls[0]![0].properties["Local Path"].rich_text[0].text
				.content;
		expect(path).toBe(relativePath);
		expect((await apply([withPath(first, path)])).withheldTitles).toEqual([]);
		expect(update.mock.calls[0]![0].properties).not.toHaveProperty(
			"Local Path",
		);
		for (const other of [
			{ ...rows[1]!, id: first.id.replaceAll("-", "") },
			withPath(rows[1]!, path),
		]) {
			expect((await apply([first, other, rows[2]!])).withheldTitles).toEqual([
				first.title,
				other.title,
			]);
			expect(update.mock.calls.map(([call]) => call.pageId)).toEqual([
				rows[2]!.id,
			]);
		}
	} finally {
		evidence.projects = [];
	}
});

test("ampersands and non-Latin qualifiers cannot redirect registry writes", async () => {
	try {
		evidence.projects = [
			{
				projectName: "R and D",
				relativePath: "Research",
				primaryTool: "codex",
			},
			{ projectName: "RD", relativePath: "Other", primaryTool: "claude-code" },
			{ projectName: "Alpha", relativePath: "Alpha", primaryTool: "gpt" },
		];
		pages.mockReturnValue([
			{ ...rows[0], title: "R&D" },
			{ ...rows[1], title: "Alpha (東京)" },
		]);
		update
			.mockReset()
			.mockImplementation(async ({ pageId }) => ({ id: pageId }));
		expect((await run(true)).result.ok).toBe(true);
		const [research, qualified] = update.mock.calls.map(
			([call]) => call.properties,
		);
		expect(research["Local Path"].rich_text[0].text.content).toBe("Research");
		expect(research["Primary Tool"].select.name).toBe("codex");
		expect(qualified).not.toHaveProperty("Local Path");
		expect(qualified).not.toHaveProperty("Primary Tool");
	} finally {
		evidence.projects = [];
	}
});

test("a loose key cannot transfer data between symbol-qualified projects", async () => {
	try {
		for (const [projectName, title] of [
			["Atlas (C++)", "Atlas (C#)"],
			["Foo Bar", "Foobar"],
			["Sensor (offset -1)", "Sensor (offset 1)"],
			["Data_Set", "Data Set"],
			["foo-bar", "foo bar"],
			["One (+)", "One (*)"],
		] as const) {
			evidence.projects = [
				{ projectName, relativePath: "other", primaryTool: "codex" },
			];
			pages.mockReturnValue([{ ...rows[0], title }]);
			update.mockReset();
			expect((await run(true)).result.withheldTitles).toEqual([title]);
			expect(update).not.toHaveBeenCalled();
		}
	} finally {
		evidence.projects = [];
	}
});

test("caseless competitors block both destinations, including symbol-only labels", async () => {
	try {
		for (const [name, other] of [
			["Straße", "STRASSE"],
			["ẞ", "ss"],
			["ΟΣ", "ος"],
			["++", "++"],
			["+ +", "+  +"],
			["+ +", "+\t+"],
			["Café", "Cafe\u0301"],
			["R&D", "R and D"],
		] as const) {
			evidence.projects = [
				{ projectName: name, relativePath: "example", primaryTool: "codex" },
			];
			const first = { ...rows[0], title: name };
			pages.mockReturnValue([first, { ...rows[1], title: other }]);
			update
				.mockReset()
				.mockImplementation(async ({ pageId }) => ({ id: pageId }));
			expect((await run(true)).result.withheldTitles).toEqual([name, other]);
			expect(update).not.toHaveBeenCalled();
			pages.mockReturnValue([first]);
			expect((await run(true)).result.projectsUpdated).toBe(1);
			expect(
				update.mock.calls[0]![0].properties["Primary Tool"].select.name,
			).toBe("codex");
		}
	} finally {
		evidence.projects = [];
	}
});

test("old sentence paths can veto a new claimant but never authorize a write", async () => {
	const relativePath = "Group/Atlas";
	const owner = { ...rows[0]!, title: "Atlas" };
	const former = {
		...rows[1]!,
		title: "Renamed",
		properties: {
			"Local Path": { rich_text: [{ plain_text: relativePath + "." }] },
		},
	};
	try {
		evidence.projects = [
			{ projectName: owner.title, relativePath, primaryTool: "codex" },
		];
		for (const order of [
			[owner, former],
			[former, owner],
		]) {
			pages.mockReturnValue([...order, rows[2]]);
			update
				.mockReset()
				.mockImplementation(async ({ pageId }) => ({ id: pageId }));
			expect((await run(true)).result.withheldTitles).toEqual(
				order.map((p) => p.title),
			);
			expect(update.mock.calls.map(([x]) => x.pageId)).toEqual([rows[2]!.id]);
		}
	} finally {
		evidence.projects = [];
	}
});
test("symbol-only qualifiers stay distinct even with the same variation selector", async () => {
	try {
		const names = ["\u2600\ufe0f", "\u2601\ufe0f"];
		evidence.projects = names.map((projectName, i) => ({
			projectName,
			relativePath: "path" + i,
			primaryTool: i ? "codex" : "gpt",
		}));
		pages.mockReturnValue(names.map((title, i) => ({ ...rows[i], title })));
		update
			.mockReset()
			.mockImplementation(async ({ pageId }) => ({ id: pageId }));
		expect((await run(true)).result.withheldTitles).toEqual([]);
		expect(
			update.mock.calls.map(
				([call]) => call.properties["Primary Tool"].select.name,
			),
		).toEqual(["gpt", "codex"]);
	} finally {
		evidence.projects = [];
	}
});
test("preflight proposed paths against other legacy owners before any write", async () => {
	try {
		const names = ["++", "++.", "Safe"];
		const batch = names.map((title, i) => ({ ...rows[i]!, title }));
		for (const order of [batch, [...batch].reverse()]) {
			evidence.projects = order.map(({ title }) => ({
				projectName: title,
				relativePath: "Group/" + title,
				primaryTool: "codex",
			}));
			let current = order;
			for (let pass = 0; pass < 2; pass++) {
				pages.mockReturnValue(current);
				update
					.mockReset()
					.mockImplementation(async ({ pageId }) => ({ id: pageId }));
				expect((await run(true)).result.withheldTitles).toEqual(
					order.filter((p) => p.title !== "Safe").map((p) => p.title),
				);
				expect(update.mock.calls.map(([x]) => x.pageId)).toEqual([
					batch[2]!.id,
				]);
				const path = update.mock.calls[0]![0].properties["Local Path"];
				if (pass === 0) {
					expect(path.rich_text[0].text.content).toBe("Group/Safe");
					current = order.map((p) =>
						p.title === "Safe"
							? {
									...p,
									properties: {
										"Local Path": {
											rich_text: [
												{ plain_text: path.rich_text[0].text.content },
											],
										},
									},
								}
							: p,
					);
				} else expect(path).toBeUndefined();
			}
		}
	} finally {
		evidence.projects = [];
	}
});
test("all legacy owners trim before punctuation, including unselected sources", async () => {
	const page = {
		...rows[0]!,
		title: "Dotted",
		properties: {
			"Local Path": { rich_text: [{ plain_text: "Group/Atlas." }] },
		},
	};
	try {
		for (const path of ["Group/Atlas ", " Group/Atlas", "Group/Atlas.  "]) {
			const sources = [
				{ projectName: "Earlier", relativePath: path, primaryTool: "codex" },
				{
					projectName: "Dotted",
					relativePath: "Group/Atlas.",
					primaryTool: "gpt",
				},
			];
			for (const order of [sources, [...sources].reverse()]) {
				evidence.projects = order;
				pages.mockReturnValue([page]);
				update.mockReset();
				expect((await run(true)).result.withheldTitles).toEqual(["Dotted"]);
				expect(update).not.toHaveBeenCalled();
			}
		}
	} finally {
		evidence.projects = [];
	}
});
test("an empty source path reserves its old title fallback only as a veto", async () => {
	const page = {
		...rows[0]!,
		title: "Dotted",
		properties: { "Local Path": { rich_text: [{ plain_text: "Atlas." }] } },
	};
	try {
		for (const relativePath of ["", "   "]) {
			const sources = [
				{ projectName: "Atlas", relativePath, primaryTool: "codex" },
				{ projectName: "Dotted", relativePath: "Atlas.", primaryTool: "gpt" },
			];
			for (const order of [sources, [...sources].reverse()]) {
				evidence.projects = order;
				pages.mockReturnValue([page, { ...rows[1]!, title: "Atlas" }]);
				update
					.mockReset()
					.mockImplementation(async ({ pageId }) => ({ id: pageId }));
				expect((await run(true)).result.withheldTitles).toEqual([
					"Dotted",
					"Atlas",
				]);
				expect(update.mock.calls.map(([x]) => x.pageId)).toEqual([]);
			}
		}
	} finally {
		evidence.projects = [];
	}
});
test("the historical fallback used the actual page title for absent and empty sources", async () => {
	const dotted = {
		...rows[0]!,
		title: "Dotted",
		properties: { "Local Path": { rich_text: [{ plain_text: "R&D." }] } },
	};
	const owner = { ...rows[1]!, title: "R&D" };
	const empty = {
		projectName: "R and D",
		relativePath: "",
		primaryTool: "gpt",
	};
	const other = { ...empty, projectName: "R and D (old)", relativePath: "Old" };
	const exact = {
		projectName: "Dotted",
		relativePath: "R&D.",
		primaryTool: "codex",
	};
	try {
		for (const sources of [
			[],
			[empty],
			[empty, other],
			[other, empty],
			[{ ...empty, projectName: "R&D", relativePath: "Group/R&D" }],
		]) {
			evidence.projects = [exact, ...sources];
			for (const order of [
				[owner, dotted],
				[dotted, owner],
			]) {
				pages.mockReturnValue(order);
				update
					.mockReset()
					.mockImplementation(async ({ pageId }) => ({ id: pageId }));
				expect((await run(true)).result.withheldTitles).toEqual(
					order.map((p) => p.title),
				);
				expect(update).not.toHaveBeenCalled();
			}
		}
	} finally {
		evidence.projects = [];
	}
});
test("a proposed path cannot appropriate a missing project's old title fallback", async () => {
	const former = { ...rows[0]!, title: "R&D" };
	const claimant = { ...rows[1]!, title: "Dotted" };
	try {
		evidence.projects = [
			{ projectName: "Dotted", relativePath: "R&D.", primaryTool: "gpt" },
		];
		for (const order of [
			[former, claimant],
			[claimant, former],
		]) {
			pages.mockReturnValue(order);
			update.mockReset();
			expect((await run(true)).result.withheldTitles).toEqual(
				order.map((p) => p.title),
			);
			expect(update).not.toHaveBeenCalled();
		}
	} finally {
		evidence.projects = [];
	}
});
test("read back significant path spaces without creating a false title dispute", async () => {
	const first = { ...rows[0]!, title: "Dotted" };
	const second = { ...rows[1]!, title: "Widget" };
	try {
		evidence.projects = [
			{ projectName: "Dotted", relativePath: " Widget.", primaryTool: "codex" },
			{
				projectName: "Widget",
				relativePath: "Group/Widget",
				primaryTool: "gpt",
			},
		];
		pages.mockReturnValue([first, second]);
		update
			.mockReset()
			.mockImplementation(async ({ pageId }) => ({ id: pageId }));
		expect((await run(true)).result.withheldTitles).toEqual([]);
		const path =
			update.mock.calls[0]![0].properties["Local Path"].rich_text[0].text
				.content;
		expect(path).toBe(" Widget.");
		pages.mockReturnValue([
			{
				...first,
				properties: { "Local Path": { rich_text: [{ plain_text: path }] } },
			},
			second,
		]);
		update.mockClear();
		expect((await run(true)).result.withheldTitles).toEqual([]);
		expect(update.mock.calls[0]![0].properties).not.toHaveProperty(
			"Local Path",
		);
	} finally {
		evidence.projects = [];
	}
});
test("case and canonical path aliases veto both claims without affecting an unrelated page", async () => {
	try {
		for (const [relativePath, stored] of [
			["Group/Atlas", "group/atlas"],
			["Group/Café", "group/Cafe\u0301"],
			["Group/Atlas", "GROUP/./Atlas/"],
			["Group/Atlas", "group/atlas."],
		] as const) {
			evidence.projects = [
				{ projectName: "Atlas", relativePath, primaryTool: "codex" },
			];
			const claimant = { ...rows[0]!, title: "Atlas" };
			const holder = {
				...rows[1]!,
				title: "Former",
				properties: { "Local Path": { rich_text: [{ plain_text: stored }] } },
			};
			for (const order of [
				[claimant, holder],
				[holder, claimant],
			]) {
				pages.mockReturnValue([...order, rows[2]]);
				update
					.mockReset()
					.mockImplementation(async ({ pageId }) => ({ id: pageId }));
				expect((await run(true)).result.withheldTitles).toEqual(
					order.map((p) => p.title),
				);
				expect(update.mock.calls.map(([x]) => x.pageId)).toEqual([rows[2]!.id]);
			}
		}
	} finally {
		evidence.projects = [];
	}
});
test("a disappeared source still reserves its stored path against a dotted claim", async () => {
	try {
		evidence.projects = [
			{
				projectName: "Dotted",
				relativePath: "Group/Atlas.",
				primaryTool: "gpt",
			},
		];
		for (const existing of ["", "Group/Atlas."]) {
			for (const stored of [
				"Group/Atlas",
				"group/atlas",
				"./Group/Atlas/",
				"Group/./Atlas/",
				"Group/Else/../Atlas/",
			]) {
				const withPath = (i: number, title: string, path: string) => ({
					...rows[i]!,
					title,
					properties: { "Local Path": { rich_text: [{ plain_text: path }] } },
				});
				const missing = withPath(0, "Former", stored),
					dotted = withPath(1, "Dotted", existing);
				for (const order of [
					[missing, dotted],
					[dotted, missing],
				]) {
					pages.mockReturnValue([...order, rows[2]]);
					update
						.mockReset()
						.mockImplementation(async ({ pageId }) => ({ id: pageId }));
					expect((await run(true)).result.withheldTitles).toEqual(
						order.map((p) => p.title),
					);
					expect(update.mock.calls.map(([x]) => x.pageId)).toEqual([
						rows[2]!.id,
					]);
				}
			}
		}
	} finally {
		evidence.projects = [];
	}
});
test("dotless i stays distinct in exact directory paths", async () => {
	try {
		const paths = ["Group/kır", "Group/kir"];
		evidence.projects = paths.map((relativePath, i) => ({
			projectName: rows[i]!.title,
			relativePath,
			primaryTool: "codex",
		}));
		pages.mockReturnValue(rows.slice(0, 2));
		update
			.mockReset()
			.mockImplementation(async ({ pageId }) => ({ id: pageId }));
		expect((await run(true)).result.withheldTitles).toEqual([]);
		expect(
			update.mock.calls.map(
				([call]) => call.properties["Local Path"].rich_text[0].text.content,
			),
		).toEqual(paths);
	} finally {
		evidence.projects = [];
	}
});
test("resolve root-relative aliases before rendering a legacy directory name", async () => {
	try {
		evidence.projects = [
			{ projectName: "Dotted", relativePath: "Widget.", primaryTool: "gpt" },
		];
		const dotted = { ...rows[1]!, title: "Dotted" };
		for (const stored of [
			"././ Widget",
			"Group/../ Widget",
			"././ Widget /",
			"././ WIDGET",
			"././Other/ Widget",
		]) {
			const former = {
				...rows[0]!,
				title: "Former",
				properties: { "Local Path": { rich_text: [{ plain_text: stored }] } },
			};
			for (const order of [
				[former, dotted],
				[dotted, former],
			]) {
				pages.mockReturnValue(order);
				update
					.mockReset()
					.mockImplementation(async ({ pageId }) => ({ id: pageId }));
				const result = (await run(true)).result;
				if (stored.includes("Other/")) {
					expect(result.withheldTitles).toEqual(["Former"]);
					expect(update.mock.calls.map(([x]) => x.pageId)).toEqual([dotted.id]);
				} else {
					expect(result.withheldTitles).toEqual(order.map((p) => p.title));
					expect(update).not.toHaveBeenCalled();
				}
			}
		}
	} finally {
		evidence.projects = [];
	}
});
test("omit unsupported Stack from plans and patches even with legacy hints", async () => {
	try {
		for (const hint of ["", "Unknown", "Legacy framework"]) {
			evidence.projects = [
				{
					projectName: "Project 1",
					relativePath: "One",
					primaryTool: "codex",
					stack: hint,
				},
			];
			pages.mockReturnValue([
				{
					...rows[0],
					properties: { Stack: { type: "rich_text", rich_text: [] } },
				},
				{ ...rows[1], title: "da-scaffold" },
				{
					...rows[2],
					properties: { Stack: { rich_text: [{ plain_text: "Existing" }] } },
				},
			]);
			update
				.mockReset()
				.mockImplementation(async ({ pageId }) => ({ id: pageId }));
			expect((await run(false)).result.fieldCounts).not.toHaveProperty("Stack");
			expect(update).not.toHaveBeenCalled();
			expect((await run(true)).result.fieldCounts).not.toHaveProperty("Stack");
			expect(update).toHaveBeenCalledTimes(3);
			for (const [patch] of update.mock.calls)
				expect(patch.properties).not.toHaveProperty("Stack");
		}
	} finally {
		evidence.projects = [];
	}
});
test("omit unsupported Category from plans and patches even with legacy hints", async () => {
	try {
		for (const hint of ["", "Unknown", "Dev Tool"]) {
			evidence.projects = [
				{
					projectName: "Project 1",
					relativePath: "One",
					primaryTool: "codex",
					canonicalCategory: hint,
				},
			];
			pages.mockReturnValue([
				{
					...rows[0],
					properties: { Category: { type: "select", select: null } },
				},
				{ ...rows[1], title: "da-scaffold" },
				{
					...rows[2],
					properties: { Category: { select: { name: "Existing" } } },
				},
			]);
			update
				.mockReset()
				.mockImplementation(async ({ pageId }) => ({ id: pageId }));
			expect((await run(false)).result.fieldCounts).not.toHaveProperty(
				"Category",
			);
			expect(update).not.toHaveBeenCalled();
			expect((await run(true)).result.fieldCounts).not.toHaveProperty(
				"Category",
			);
			expect(update).toHaveBeenCalledTimes(3);
			for (const [patch] of update.mock.calls)
				expect(patch.properties).not.toHaveProperty("Category");
		}
	} finally {
		evidence.projects = [];
	}
});
test("only complete structured Stack evidence fills confirmed empty text", async () => {
	const empty = { type: "rich_text", rich_text: [] };
	async function check(
		verifiedStack: string[],
		cell: unknown,
		expected?: string,
	) {
		evidence.projects = [
			{
				projectName: "Project 1",
				relativePath: "One",
				primaryTool: "codex",
				stack: "legacy",
				verifiedStack,
			},
		];
		pages.mockReturnValue([
			{
				...rows[0],
				properties: { Stack: cell, Category: { type: "select", select: null } },
			},
		]);
		update
			.mockReset()
			.mockImplementation(async ({ pageId }) => ({ id: pageId }));
		const count = expected ? 1 : undefined;
		expect((await run(false)).result.fieldCounts.Stack).toBe(count);
		expect(update).not.toHaveBeenCalled();
		expect((await run(true)).result.fieldCounts.Stack).toBe(count);
		expect(update).toHaveBeenCalledTimes(1);
		const props = update.mock.calls[0]![0].properties;
		expect(props).not.toHaveProperty("Category");
		if (expected)
			expect(props.Stack).toEqual({
				rich_text: [{ type: "text", text: { content: expected } }],
			});
		else expect(props).not.toHaveProperty("Stack");
	}
	try {
		await check(["C++", "Node.js"], empty, "C++, Node.js");
		await check(["x".repeat(2000)], empty, "x".repeat(2000));
		for (const bad of [
			[],
			["Unknown"],
			["Rust", "UNKNOWN"],
			[" "],
			["x".repeat(2001)],
			["a\nb"],
			["\ud800"],
		])
			await check(bad, empty);
		for (const cell of [
			undefined,
			{},
			{ ...empty, type: "title" },
			{ ...empty, has_more: true },
			{ ...empty, incomplete: true },
			{ ...empty, select: null },
			{ ...empty, rich_text: [{ plain_text: "existing" }] },
			{ ...empty, rich_text: [{ plain_text: "" }] },
		])
			await check(["Rust"], cell);
	} finally {
		evidence.projects = [];
	}
});

vi.mock("../src/portfolio-generation-reader.js", () => ({
	readPortfolioTruth: vi.fn(),
}));
test("raw Stack tokens must survive generation parsing unchanged before writing", async () => {
	const { loadRegistry } =
		await import("../src/portfolio-audit/generation-registry.js");
	const { readPortfolioTruth } =
		await import("../src/portfolio-generation-reader.js");
	const { homedir } = await import("node:os");
	const { join } = await import("node:path");
	const date = "2024-01-01T00:00:00Z";
	const owner = {
		projectName: "Project 1",
		relativePath: "One",
		primaryTool: "codex",
	};
	const valid = ["Swift", "Rust"];
	try {
		for (const stack of [
			valid,
			["Swift", "\tRust\n"],
			["Swift", " Rust"],
			["x".repeat(2000) + "\n"],
			["Swift", null],
			["Swift", "Unknown"],
		]) {
			vi.mocked(readPortfolioTruth).mockResolvedValueOnce({
				authoritative: true,
				artifactSha256: "a".repeat(64),
				manifestSha256: "b".repeat(64),
				generationId: "fixture",
				generationCreatedAt: date,
				payload: {
					schema_version: "0.12.0",
					generated_at: date,
					projects: [
						{
							identity: {
								project_key: "one",
								display_name: owner.projectName,
								path: owner.relativePath,
							},
							derived: { stack },
						},
					],
				},
			});
			const find = (await loadRegistry(join(homedir(), "Projects")))([owner]);
			evidence.projects = [
				{ ...owner, verifiedStack: find(owner)!.verifiedStack },
			];
			pages.mockReturnValue([
				{
					...rows[0],
					properties: { Stack: { type: "rich_text", rich_text: [] } },
				},
			]);
			update
				.mockReset()
				.mockImplementation(async ({ pageId }) => ({ id: pageId }));
			const count = stack === valid ? 1 : undefined;
			expect((await run(false)).result.fieldCounts.Stack).toBe(count);
			expect(update).not.toHaveBeenCalled();
			expect((await run(true)).result.fieldCounts.Stack).toBe(count);
			const patch = update.mock.calls[0]![0].properties;
			if (stack === valid)
				expect(patch.Stack.rich_text[0].text.content).toBe("Swift, Rust");
			else expect(patch).not.toHaveProperty("Stack");
		}
	} finally {
		evidence.projects = [];
	}
});
test("unreadable Stack in the middle fails visibly and leaves both neighboring plans intact", async () => {
	try {
		evidence.projects = rows.map(({ title }) => ({
			projectName: title,
			relativePath: title,
			primaryTool: "codex",
			verifiedStack: ["Rust"],
		}));
		for (const malformed of [{}, [null], ["bad"], [{ plain_text: {} }], null]) {
			pages.mockReturnValue(
				rows.map((p, i) => ({
					...p,
					properties: {
						Stack: { type: "rich_text", rich_text: i === 1 ? malformed : [] },
					},
				})),
			);
			for (const live of [false, true]) {
				update
					.mockReset()
					.mockImplementation(async ({ pageId }) => ({ id: pageId }));
				const { result, exit } = await run(live);
				expect(exit).toBe(1);
				expect(result).toMatchObject({
					ok: false,
					scannedProjects: 3,
					projectsNeedingUpdates: 2,
					projectsUpdated: live ? 2 : 0,
					fieldCounts: { Stack: 2 },
					failureCount: 1,
					failures: [
						{ title: rows[1]!.title, error: "Unreadable Stack rich text" },
					],
				});
				expect(update.mock.calls.map(([call]) => call.pageId)).toEqual(
					live ? [rows[0]!.id, rows[2]!.id] : [],
				);
			}
		}
	} finally {
		evidence.projects = [];
	}
});
