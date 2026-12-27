import { test, expect, vi } from "vitest";
const { update, projects, builds, data } = vi.hoisted(() => ({
	update: vi.fn(),
	data: {
		row: {},
		stale: false,
		driftTitle: false as boolean | string,
		advance: false,
		sourceReads: 0,
		creation: "match",
		pathSchema: false,
		truncate: false,
		bound: false,
		initial: "",
		rejectEvent: false,
		rejectSource: false,
		changedGeneration: false,
		missingDoc: false,
		unavailable: false,
		incompleteInventory: false,
		renamedTitle: false,
		envelope: {} as Record<string, unknown>,
		disjoint: false,
		sources: new Map<string, unknown>(),
		moved: false,
		lifecycle: "both",
		rename: false,
		mismatch: "",
		history: [] as string[][],
		sourceId: "33333333-3333-4333-8333-333333333333",
		buildId: "44444444-4444-4444-8444-444444444444",
		pages: new Map<string, Record<string, unknown>>(),
		source: "legacy",
		doc: "",
		activity: "2024-02-02",
		columns: {
			Category: {
				id: "cat",
				type: "select",
				select: { options: [{ id: "tool", name: "Tools" }] },
			},
			"Key Integrations": { type: "rich_text", id: "integration" },
			"Latest External Activity": { id: "external", type: "date" },
			"Session Date": { id: "session", type: "date" },
			Name: { type: "title", id: "title" },
			"Project Health Notes": { type: "rich_text", id: "notes" },
			Status: {
				id: "status",
				type: "select",
				select: { options: [{ id: "one", name: "Running" }] },
			},
			"Build Sessions": {
				type: "relation",
				id: "links",
				writable: true,
				relation: {
					data_source_id: "44444444-4444-4444-8444-444444444444",
					type: "dual_property",
					dual_property: { synced_property_id: "relation" },
				},
			},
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
vi.mock(
	"../src/notion/local-portfolio-control-tower.js",
	async (importOriginal) => {
		const actual =
			await importOriginal<
				typeof import("../src/notion/local-portfolio-control-tower.js")
			>();
		return {
			...actual,
			loadLocalPortfolioControlTowerConfig: async () => {
				const config = await actual.loadLocalPortfolioControlTowerConfig();
				return {
					...config,
					relatedDataSources: {
						...config.relatedDataSources,
						buildLogId: data.buildId,
					},
					database: { ...config.database, dataSourceId: data.sourceId },
				};
			},
		};
	},
);
vi.mock("../src/cli/context.js", () => ({
	resolveRequiredNotionToken: () => "fixture",
}));
vi.mock("../src/config/workspace-ids.js", () => ({
	WorkspaceIds: { load: async () => ({ getDataSource: () => data.sourceId }) },
}));
vi.mock("../src/notion/notion-sdk.js", () => ({
	createNotionSdkClient: () => {
		let eventReads = 0;
		let schemaRead = 0;
		const cache = new Map<string, Awaited<ReturnType<typeof builds>>>();
		return {
			request: async ({ path, method }: { path: string; method: string }) => {
				if (method === "post") {
					const source = path.split("/")[1]!;
					const repeat = cache.has(source);
					if (
						data.mismatch === "paged" &&
						source !== data.buildId &&
						eventReads === 1
					) {
						eventReads++;
						throw new Error("second event page failed");
					}
					if (
						!repeat &&
						data.initial === (source === data.buildId ? "sessions" : "events")
					)
						throw new Error("list unavailable");
					if (repeat && data.rejectEvent && source !== data.buildId)
						throw new Error("events unreadable");
					const rows = repeat
						? structuredClone(cache.get(source))
						: await builds();
					if (!repeat) cache.set(source, structuredClone(rows));
					if (
						repeat &&
						source === data.buildId &&
						["moveList", "dateList", "gainList"].includes(data.mismatch) &&
						++eventReads === 1
					) {
						if (data.mismatch === "gainList")
							rows.push({
								...structuredClone(rows[1]),
								id: "88888888-8888-4888-8888-888888888888",
							});
						else if (data.mismatch === "moveList")
							rows[1].properties["Local Project"].relation = [];
						else rows[1].properties["Session Date"].date.start = "2024-01-06";
					}
					if (
						data.mismatch === "otherFailure" &&
						repeat &&
						source === data.buildId &&
						eventReads === 0
					)
						throw new Error("first session failure");
					if (
						["otherWinner", "otherFailure", "paged"].includes(data.mismatch) &&
						repeat &&
						source !== data.buildId &&
						++eventReads === 1
					) {
						rows.push({
							...structuredClone(rows[1]),
							id: "77777777-7777-4777-8777-777777777777",
						});
						rows[2].properties["Occurred At"].date.start = "2024-01-05";
					}
					if (
						repeat &&
						source !== data.buildId &&
						data.mismatch === "newExcluded"
					)
						rows.push({
							id: "88888888-8888-4888-8888-888888888888",
							properties: {
								"Local Project": {
									type: "relation",
									id: "stale",
									relation: [],
									has_more: false,
								},
							},
						});
					if (
						repeat &&
						["added", "singleConflict"].includes(data.creation) &&
						rows.length
					)
						rows.push({
							...rows[0],
							id: "88888888-8888-4888-8888-888888888888",
							properties: {
								...rows[0].properties,
								"Session Date": {
									type: "date",
									id: "session",
									date: { start: "2024-01-05" },
								},
							},
						});
					if (
						["otherWinner", "otherFailure", "paged"].includes(data.mismatch) &&
						source !== data.buildId &&
						repeat
					)
						data.history.push(rows.map((r: { id: string }) => r.id));
					if (repeat && data.creation === "moved" && rows.length)
						rows[0].properties["Local Project"].relation = [];
					if (repeat && data.advance && rows.length === 2)
						rows[1].properties["Session Date"].date.start = "2024-01-05";
					if (repeat && data.creation === "other" && !rows.length) {
						vi.setSystemTime(new Date("2026-03-23T16:02:00Z"));
						rows.push({
							id: "88888888-8888-4888-8888-888888888888",
							properties: {
								"Local Project": {
									type: "relation",
									relation: [{ id: "33333333-3333-4333-8333-333333333333" }],
								},
								"Signal Type": {
									id: "signal",
									type: "select",
									select: { id: "workflow", name: "Workflow Run" },
								},
								"Occurred At": { type: "date", date: { start: "2026-03-23" } },
							},
						});
					}
					if (repeat && data.creation === "otherSession" && rows.length) {
						vi.setSystemTime(new Date("2026-03-23T16:02:00Z"));
						rows.push({
							...rows[0],
							id: "88888888-8888-4888-8888-888888888888",
							properties: {
								...rows[0].properties,
								"Local Project": { type: "relation", relation: [] },
							},
						});
					}
					for (const row of rows) {
						for (const [key, id] of [
							["Local Project", "relation"],
							["Session Date", "session"],
							["Occurred At", "occurred"],
						] as const)
							if (row.properties[key]) row.properties[key].id ??= id;
						if (row.properties["Local Project"])
							row.properties["Local Project"].has_more ??= false;
						for (const key of ["Session Date", "Occurred At"])
							if (row.properties[key]?.date)
								row.properties[key].date.end ??= null;
						row.lastEditedTime =
							(data.creation === "otherSession" &&
								row.id.startsWith("88888888")) ||
							(data.creation === "other" && row.properties["Occurred At"])
								? "2026-03-23T16:01:00Z"
								: data.creation === "late"
									? "2099-01-02T01:00:00Z"
									: "2024-02-04T01:00:00Z";
						data.sources.set(row.id, {
							...row,
							createdTime:
								data.creation === "missing"
									? undefined
									: data.creation === "different"
										? "2024-01-02T12:00:00Z"
										: row.createdTime,
							archived: data.lifecycle === "trash" ? undefined : false,
							inTrash: data.lifecycle === "archived" ? undefined : false,
							parentType: "data_source_id",
							parentDataSourceId: source,
							rawParent: { type: "data_source_id", data_source_id: source },
							properties: data.moved
								? {
										...row.properties,
										"Local Project": { type: "relation", relation: [] },
									}
								: row.properties,
						});
					}

					return {
						object: "list",
						type: "page_or_data_source",
						page_or_data_source: {},
						has_more: false,
						next_cursor: null,
						results: rows.map((row: Record<string, unknown>) => ({
							...row,
							object: "page",
							created_time: row.createdTime,
							last_edited_time: row.lastEditedTime,
							archived: data.lifecycle === "trash" ? undefined : false,
							in_trash: data.lifecycle === "archived" ? undefined : false,
							parent: { type: "data_source_id", data_source_id: source },
						})),
						...data.envelope,
						...(data.mismatch === "paged" &&
						source !== data.buildId &&
						eventReads === 1
							? { has_more: true, next_cursor: "page2" }
							: {}),
						...(repeat && data.truncate && source === data.buildId
							? { has_more: true, next_cursor: null }
							: {}),
					};
				}
				const id = path.split("/")[1]!;
				if (id === data.buildId) schemaRead++;
				if (data.initial === "SDK project schema" && id === data.sourceId)
					throw new Error("unavailable");
				if (data.initial === "SDK session schema" && id === data.buildId)
					throw new Error("session unavailable");
				if (id !== data.sourceId)
					return {
						id,
						properties: {
							"Local Project": {
								type: "relation",
								id: (
									id === data.buildId
										? data.mismatch === "oneway"
										: data.mismatch === "excluded"
								)
									? "changed"
									: "relation",
								relation: {
									data_source_id: data.sourceId,
									type: "dual_property",
									dual_property: {
										synced_property_id: [
											"singleStable",
											"singleConflict",
										].includes(data.creation)
											? "unrelated"
											: data.mismatch === "reverseNumeric"
												? 42
												: ["reverse", "conflictingReaders"].includes(
															data.mismatch,
													  )
													? "other"
													: "links",
									},
								},
							},
							"Session Date": {
								type: "date",
								id:
									data.initial === "numeric"
										? 42
										: (data.initial === "lastBinding" && schemaRead === 3) ||
											  data.mismatch === "session"
											? "new"
											: "session",
							},
							"Signal Type": {
								type: "select",
								id: data.mismatch === "signal" ? "new" : "signal",
								select: {
									options: [
										{
											id: "workflow",
											name:
												data.mismatch === "option"
													? "Different"
													: "Workflow Run",
										},
									],
								},
							},
							"Occurred At": {
								type: "date",
								id: data.mismatch === "occurred" ? "new" : "occurred",
							},
						},
					};
				const properties = structuredClone(data.columns);
				Object.assign(properties, {
					Unrelated: { id: "unrelated", type: "unsupported" },
				});
				if (["singleStable", "singleConflict"].includes(data.creation))
					return {
						id,
						properties: {
							...properties,
							"Build Sessions": {
								...properties["Build Sessions"],
								relation: {
									type: "single_property",
									single_property: {},
									data_source_id: data.buildId,
								},
							},
						},
					};
				if (data.mismatch === "conflictingReaders")
					return {
						id,
						properties: {
							...properties,
							"Build Sessions": {
								...properties["Build Sessions"],
								relation: {
									data_source_id: data.buildId,
									type: "single_property",
									single_property: {},
								},
							},
						},
					};
				Object.assign(
					properties["Build Sessions"].relation,
					data.mismatch === "reverseNumeric" ||
						data.mismatch === "oneway" ||
						data.creation === "singleConflict"
						? { type: "single_property", single_property: {} }
						: {
								type: "dual_property",
								dual_property: {
									synced_property_id:
										data.mismatch === "pair" ? "other" : "relation",
								},
							},
				);
				if (data.pathSchema)
					Object.assign(properties, {
						"Local Path": { type: "rich_text", id: "path" },
						"Project Key": { type: "rich_text", id: "key" },
					});
				if (data.rename && projects.mock.calls.length > 0)
					properties.Category.select.options[0]!.name = "Parked";
				if (data.renamedTitle) {
					const { Name, ...rest } = properties;
					return { id: data.sourceId, properties: { ...rest, Project: Name } };
				}
				return { id: data.sourceId, properties };
			},
		};
	},
}));
vi.mock("../src/notion/direct-notion-client.js", () => ({
	TitleHydrationConflict: class extends Error {},
	PageIdentityReader: class {
		retrieveFullTitle = async () =>
			Array.from({ length: 25 }, () => ({ plain_text: "A" }));
		retrievePageState = async (id: string) => data.pages.get(id);
	},
	DirectNotionClient: class {
		retrieveFullTitle = async () => {
			if (data.driftTitle === "throw") {
				const { TitleHydrationConflict } =
					await import("../src/notion/direct-notion-client.js");
				throw new TitleHydrationConflict("changed");
			}
			return Array.from({ length: 25 }, () => ({
				plain_text: data.driftTitle ? "B" : "A",
			}));
		};
		buildReads = 0;
		retrieveDataSource = async (id: string) => {
			if (id === data.buildId) this.buildReads++;
			if (
				id !== data.sourceId &&
				data.initial ===
					(id === data.buildId ? "session schema" : "event schema")
			)
				throw new Error("schema unavailable");
			return {
				id,
				titlePropertyName: "Name",
				properties:
					id === data.sourceId
						? ["singleStable", "singleConflict"].includes(data.creation)
							? {
									...data.columns,
									"Build Sessions": {
										...data.columns["Build Sessions"],
										relation: {
											type: "single_property",
											single_property: {},
											data_source_id: data.buildId,
										},
									},
								}
							: data.columns
						: {
								...data.columns,
								"Signal Type": { id: "signal", type: "select" },
								"Occurred At": { id: "occurred", type: "date" },
								"Local Project": {
									id: "relation",
									type: "relation",
									relation: {
										type: "dual_property",
										dual_property: {
											synced_property_id: [
												"singleStable",
												"singleConflict",
											].includes(data.creation)
												? "unrelated"
												: "links",
										},
										data_source_id:
											((data.initial === "wrongBuild" ||
												(data.initial === "changedBuild" &&
													this.buildReads > 1)) &&
												id === data.buildId) ||
											(data.mismatch === "wrongEvent" && id !== data.buildId)
												? data.buildId
												: data.sourceId,
									},
								},
							},
			};
		};
		retrievePageState = async (id: string) => {
			if (data.driftTitle === "gone" && id.startsWith("11111111")) {
				const { AppError } = await import("../src/utils/errors.js");
				throw new AppError("gone", { status: 404 });
			}
			if (
				data.creation === "corrected" &&
				data.sources.has(id) &&
				++data.sourceReads === 2
			) {
				const original = structuredClone(data.sources.get(id)) as {
					properties: Record<string, unknown>;
				};
				original.properties["Session Date"] = {
					id: "session",
					type: "date",
					date: { start: "2024-01-01", end: null },
				};
				return original;
			}
			if (
				["truncated", "sharedArchive"].includes(data.mismatch) &&
				id.startsWith("55555555") &&
				++data.sourceReads === 1
			) {
				const page = structuredClone(data.sources.get(id)) as {
					archived: boolean;
					properties: Record<string, unknown>;
				};
				if (data.mismatch === "sharedArchive") page.archived = true;
				else
					page.properties["Local Project"] = {
						id: "relation",
						type: "relation",
						relation: [{ id: "11111111-1111-4111-8111-111111111111" }],
						has_more: true,
					};
				return page;
			}
			if (data.mismatch === "moveDirect" && id.startsWith("55555555")) {
				const row = structuredClone(data.sources.get(id)) as {
					properties: Record<string, unknown>;
				};
				row.properties["Local Project"] = {
					type: "relation",
					id: "relation",
					has_more: false,
					relation: [{ id: "22222222-2222-4222-8222-222222222222" }],
				};
				return row;
			}
			if (data.creation === "existingMoved" && id.startsWith("22222222"))
				return {
					...(data.sources.get(id) as object),
					properties: {
						"Local Project": {
							id: "relation",
							type: "relation",
							relation: [],
							has_more: false,
						},
					},
				};
			if (
				data.creation === "secondMove" &&
				data.sources.has(id) &&
				++data.sourceReads === 2
			)
				return {
					...(data.sources.get(id) as object),
					properties: {
						"Local Project": {
							type: "relation",
							id: "relation",
							has_more: false,
							relation: [],
						},
					},
				};
			if (data.mismatch === "directKey" && id.startsWith("11111111")) {
				const row = structuredClone(data.pages.get(id)) as {
					properties: Record<string, unknown>;
				};
				row.properties["Project Key"] = {
					type: "rich_text",
					id: "key",
					rich_text: [
						{ plain_text: "key-b", type: "text", text: { content: "key-b" } },
					],
				};
				return row;
			}
			return data.pages.get(id) ?? data.sources.get(id);
		};
		updatePageProperties = update;
	},
}));
vi.mock("../src/portfolio-audit/project-intelligence.js", () => ({
	buildProjectIntelligenceDataset: async () => {
		if (data.unavailable) throw new Error("Generation unavailable");
		return {
			projects: [],
			lookupTruth: () => ({ state: "unknown" }),
			sourcesUnchanged: async (doc?: unknown) => {
				if (data.rejectSource) throw new Error("source unavailable");
				return !data.changedGeneration && !(doc && data.missingDoc);
			},
			scope: { sourceCoverage: { source: data.source } },
		};
	},
	joinIntelligencePages: (rows: unknown[]) =>
		rows.map(() =>
			data.disjoint || (!data.stale && rows.length !== 1)
				? { state: "ambiguous" }
				: {
						state: "matched",
						row: Object.assign(data.row, {
							projectHealthNotes: "private CLAUDE.md phase",
							verifiedHealthNotes: "",
							verifiedCategory: data.bound ? "Tools" : "",
							workbookSelections: {
								Status: "Running",
								Category: data.bound ? "Tools" : "",
							},
							verifiedIntegrations: data.bound ? "Service" : "",
							canonicalCategory: "Tools",
							keyIntegrations: "Service",
							primaryContextDoc: data.doc,
							stack: "Node",
							canonicalNotes: "Stack: Node.js",
							verifiedStack: "",
							relativePath: "alpha",
							lastActive: data.activity,
							projectKey: "stale",
						}),
					},
		),
}));
vi.mock(
	"../src/notion/local-portfolio-control-tower-live.js",
	async (importOriginal) => ({
		...(await importOriginal<
			typeof import("../src/notion/local-portfolio-control-tower-live.js")
		>()),
		fetchProjectInventory: async (
			_sdk: unknown,
			source: string,
			name: string,
			schema: unknown,
			partial: boolean,
		) => {
			const rows = await projects();
			if (!data.stale || projects.mock.calls.length === 1) data.pages.clear();
			for (const row of rows) {
				row.properties[name] ??= {
					type: "title",
					id: "title",
					title: [{ plain_text: row.title }],
				};
				row.lastEditedTime = "2024-02-03T01:00:00Z";
				if (!data.stale || projects.mock.calls.length === 1)
					data.pages.set(row.id, {
						...row,
						archived: data.lifecycle === "trash" ? undefined : false,
						inTrash: data.lifecycle === "archived" ? undefined : false,
						parentType: "data_source_id",
						parentDataSourceId: source,
					});
			}
			{
				const { fetchProjectInventory } =
					await importOriginal<
						typeof import("../src/notion/local-portfolio-control-tower-live.js")
					>();
				const result = {
					...(data.incompleteInventory ? { incomplete: true } : {}),
					results: rows.map(
						(row: {
							id: string;
							properties: unknown;
							lastEditedTime: string;
						}) => ({
							...row,
							last_edited_time: row.lastEditedTime,
							archived: false,
							in_trash: false,
							parent: { type: "data_source_id", data_source_id: source },
						}),
					),
					has_more: false,
					next_cursor: null,
				};
				return fetchProjectInventory(
					{ request: async () => result } as never,
					source,
					name,
					schema as never,
					partial,
				);
			}
		},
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
				"Build Sessions": {
					id: "links",
					type: "relation",
					relation: [],
					has_more: false,
				},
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
		update.mockClear();
		for (const live of [false, true]) {
			const truncated = structuredClone(sessions.slice(0, 2));
			Object.assign(truncated[1]!.properties["Local Project"], {
				has_more: true,
			});
			builds.mockReset().mockResolvedValueOnce(truncated).mockResolvedValue([]);
			await runActivityRefreshCommand({ live });
			expect(JSON.parse(log.mock.calls.at(-1)?.[0]).buildRelationUpdates).toBe(
				0,
			);
			expect(update).not.toHaveBeenCalled();
		}
		data.columns["Build Sessions"].relation.data_source_id = data.sourceId;
		builds
			.mockReset()
			.mockResolvedValueOnce(sessions.slice(0, 1))
			.mockResolvedValue([]);
		try {
			await runActivityRefreshCommand({ live: true });
			expect(update.mock.calls.map(([patch]) => patch.properties)).toEqual(
				ids.map(() => ({
					"Last Build Session Date": { date: { start: "2024-01-02" } },
				})),
			);
		} finally {
			data.columns["Build Sessions"].relation.data_source_id = data.buildId;
		}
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
				Name: { type: "title", id: "title", title: [{ plain_text: "Alpha" }] },

				"Last Active": {
					type: "date",
					id: "active",
					date: { start: "2024-02-01", end: null },
				},
				"Project Health Notes": { ...rich, id: "notes" },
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
				{ ...empty, date: "invalid" },
				{ ...empty, date: {} },
				{ ...empty, incomplete: true },
				{ ...empty, id: "other" },
				{ ...empty, date: { start: "2020-02-03", end: null } },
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
		for (const activity of ["", "2026-03-01"]) {
			data.activity = activity;
			for (const cell of [
				{ date: { start: "2026-03-23T17:00:00-07:00", end: null } },
				{ date: { start: "2026-02-22", end: null }, incomplete: true },
				{ date: { start: "2026-02-22", end: "2026-03-22" } },
				{ date: { start: "2026-03-22", end: null } },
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
		}
	} finally {
		vi.useRealTimers();
		data.source = "legacy";
		data.activity = "2024-02-02";
		log.mockRestore();
	}
});

test("live writes withhold renamed select options and disputed owners while preserving linked evidence", async () => {
	const { main } =
		await import("../src/internal/notion-maintenance/fill-empty-local-project-fields.js");
	const { runActivityRefreshCommand } =
		await import("../src/notion/activity-refresh.js");
	const id = "11111111-1111-4111-8111-111111111111";
	const row = {
		id,
		title: "Alpha",
		url: "",
		properties: {
			"Last Active": { id: "active", type: "date", date: null },
			Category: { id: "cat", type: "select", select: null },
			Status: { id: "status", type: "select", select: null },
			"Last Build Session Date": { id: "when", type: "date", date: null },
			"Primary Context Doc": { id: "doc", type: "rich_text", rich_text: [] },
		},
	};
	const other = { ...row, id: "22222222-2222-4222-8222-222222222222" };
	const log = vi.spyOn(console, "log").mockImplementation(() => {});
	try {
		data.source = "generation";
		data.doc = "AGENTS.md";
		data.activity = "2024-02-02";
		for (const dispute of [
			"stable",
			"duplicate",
			"reread",
			"reject",
			"events",
			"generationChanged",
			"document",
			"unavailable",
			"partial",
		])
			for (const refresh of [true, false]) {
				const command = () =>
					refresh
						? runActivityRefreshCommand({ live: true })
						: main(["--live"]);
				data.rejectEvent = dispute === "events";
				data.rejectSource = dispute === "reject";
				data.missingDoc = dispute === "document";
				data.incompleteInventory = dispute === "partial";
				data.unavailable = dispute === "unavailable";
				data.changedGeneration = dispute === "generationChanged";
				data.bound = dispute === "stable";
				data.rename = dispute !== "generationChanged";
				projects
					.mockReset()
					.mockResolvedValueOnce([row])
					.mockResolvedValue(dispute === "duplicate" ? [row, other] : [row]);
				if (dispute === "reread")
					projects.mockRejectedValueOnce(new Error("unavailable"));
				builds
					.mockReset()
					.mockResolvedValueOnce([
						{
							id: "66666666-6666-4666-8666-666666666666",
							title: "Build",
							properties: {
								"Session Date": { type: "date", date: { start: "2024-01-02" } },
								"Local Project": { type: "relation", relation: [{ id }] },
							},
						},
					])
					.mockResolvedValue([]);
				update.mockClear();
				if (data.incompleteInventory) {
					await expect(command()).rejects.toThrow(
						/incomplete project inventory/i,
					);
					expect(update).not.toHaveBeenCalled();
					continue;
				}
				const prev = process.exitCode;
				try {
					await command();
					if (dispute === "events") {
						expect(process.exitCode).toBe(1);
						expect(JSON.parse(log.mock.calls.at(-1)?.[0])).toMatchObject({
							ok: false,
							buildReadFailures: [id],
						});
					}
					if (dispute === "reject") {
						expect(process.exitCode).toBe(1);
						expect(
							JSON.parse(log.mock.calls.at(-1)?.[0]).sourceReadFailures,
						).toEqual([id]);
					}
					if (dispute === "reread") {
						expect(process.exitCode).toBe(1);
						expect(
							JSON.parse(log.mock.calls.at(-1)?.[0]).ownershipReadFailures,
						).toEqual([id]);
					}
					if (data.unavailable) {
						expect(process.exitCode).toBe(1);
						expect(log.mock.calls.at(-1)?.[0]).toContain("portfolioError");
					}
				} finally {
					process.exitCode = prev;
				}
				expect(update).toHaveBeenCalledTimes(1);
				const props = update.mock.calls[0]?.[0].properties;
				if (dispute === "events") {
					expect(props["Last Active"]).toEqual({
						date: { start: "2024-02-02" },
					});
					expect(props).not.toHaveProperty("Last Build Session Date");
					continue;
				}
				expect(props).not.toHaveProperty("Category");
				expect(props["Last Build Session Date"]).toEqual({
					date: { start: "2024-01-02" },
				});
				if (dispute !== "stable" && !(data.missingDoc && refresh))
					expect(Object.keys(props)).toEqual(["Last Build Session Date"]);
				else
					expect(props["Last Active"]).toEqual({
						date: { start: "2024-02-02" },
					});
			}
	} finally {
		data.incompleteInventory = data.unavailable = data.missingDoc = false;
		data.rejectEvent = false;
		data.rejectSource = false;
		data.changedGeneration = false;
		data.bound = false;
		data.rename = false;
		data.source = "legacy";
		data.doc = "";
		log.mockRestore();
	}
});

test("renamed session dates keep links and only explicitly empty dates use creation time", async () => {
	const { runActivityRefreshCommand } =
		await import("../src/notion/activity-refresh.js");
	const { main } =
		await import("../src/internal/notion-maintenance/fill-empty-local-project-fields.js");
	const id = "11111111-1111-4111-8111-111111111111";
	const session = "22222222-2222-4222-8222-222222222222";
	const row = {
		id,
		title: "Alpha",
		url: "",
		properties: {
			"Last Build Session Date": { id: "when", type: "date", date: null },
			"Build Sessions": {
				id: "links",
				type: "relation",
				relation: [],
				has_more: false,
			},
		},
	};
	const log = vi.spyOn(console, "log").mockImplementation(() => {});
	try {
		projects.mockReset().mockResolvedValue([row]);
		for (const mode of [
			"Renamed",
			"late",
			"scheduled",
			"Session Date",
			"old-dated",
			"replaced",
			"missing",
			"different",
			"advance",
			"moved",
			"added",
			"singleStable",
			"singleConflict",
			"corrected",
			"existingMoved",
			"secondMove",
		]) {
			data.creation = mode;
			row.properties["Build Sessions"].relation.splice(0);
			if (mode === "existingMoved")
				(row.properties["Build Sessions"].relation as { id: string }[]).push({
					id: session,
				});
			data.sourceReads = 0;
			data.advance = mode === "advance";
			const key = [
				"old-dated",
				"late",
				"scheduled",
				"missing",
				"different",
				"advance",
				"moved",
				"added",
				"singleStable",
				"singleConflict",
				"corrected",
				"existingMoved",
				"secondMove",
			].includes(mode)
				? "Session Date"
				: mode;
			builds
				.mockReset()
				.mockResolvedValueOnce([
					{
						id: session,
						title: "Build",
						createdTime: "2024-01-03T12:00:00Z",
						properties: {
							[key === "replaced" ? "Session Date" : key]: {
								type: "date",
								id:
									key === "replaced" || mode === "old-dated"
										? "old"
										: "session",
								date:
									mode === "old-dated"
										? { start: "2024-01-02" }
										: mode === "scheduled"
											? { start: "2099-01-01" }
											: null,
							},
							"Local Project": { type: "relation", relation: [{ id }] },
						},
					},
					...(mode === "existingMoved" || key === "replaced" || data.advance
						? [
								{
									id: "88888888-8888-4888-8888-888888888888",
									properties: {
										"Session Date": {
											id: "session",
											type: "date",
											date: { start: "2024-01-01" },
										},
										"Local Project": { type: "relation", relation: [{ id }] },
									},
								},
							]
						: []),
				])
				.mockResolvedValue([]);
			update.mockClear();
			await runActivityRefreshCommand({ live: true });
			const patch = update.mock.calls[0]?.[0].properties;
			if (mode === "corrected") expect(data.sourceReads).toBe(2);
			if (mode === "secondMove") expect(data.sourceReads).toBe(2);
			if (
				["added", "secondMove"].includes(mode) ||
				mode === "existingMoved" ||
				mode === "moved" ||
				mode === "late"
			) {
				expect(update).not.toHaveBeenCalled();
				continue;
			}
			expect(patch, mode).toBeDefined();
			expect(patch["Build Sessions"].relation).toContainEqual({ id: session });
			expect(patch["Last Build Session Date"]).toEqual(
				["singleStable", "Session Date"].includes(mode)
					? { date: { start: "2024-01-03" } }
					: undefined,
			);
		}
		data.advance = false;
		data.creation = "match";
		for (const moved of [false, true]) {
			data.moved = moved;
			projects.mockResolvedValue([
				{
					...row,
					id: "55555555-5555-4555-8555-555555555555",
					properties: {
						"Last Build Session Date": {
							type: "date",
							id: "when",
							date: { start: 123 },
						},
					},
				},
				row,
			]);
			builds
				.mockReset()
				.mockResolvedValueOnce([
					{
						id: session,
						title: "Build",
						properties: {
							"Session Date": {
								id: "session",
								type: "date",
								date: { start: "2024-01-02" },
							},
							"Local Project": { type: "relation", relation: [{ id }] },
						},
					},
				])
				.mockResolvedValue([]);
			update.mockClear();
			await main(["--live"]);
			expect(update).toHaveBeenCalledTimes(moved ? 0 : 1);
		}
	} finally {
		data.disjoint = false;
		data.moved = false;
		log.mockRestore();
	}
});

test("real inventory retains partial selectors without blocking a different page's build date", async () => {
	const { runActivityRefreshCommand } =
		await import("../src/notion/activity-refresh.js");
	const id = "11111111-1111-4111-8111-111111111111";
	const session = "22222222-2222-4222-8222-222222222222";
	const log = vi.spyOn(console, "log").mockImplementation(() => {});
	try {
		projects.mockReset().mockResolvedValue([
			{
				id: session,
				title: "Partial",
				url: "",
				properties: {
					"Local Path": {
						type: "rich_text",
						id: "alias",
						has_more: true,
						rich_text: [],
					},
				},
			},
			{
				id,
				title: "Alpha",
				url: "",
				properties: {
					"Last Build Session Date": { id: "when", type: "date", date: null },
				},
			},
		]);
		for (const incomplete of [true, false])
			for (const live of [false, true]) {
				update.mockClear();
				builds
					.mockReset()
					.mockResolvedValueOnce([
						{
							id: "66666666-6666-4666-8666-666666666666",
							title: "Build",
							properties: {
								"Session Date": { type: "date", date: { start: "2024-01-02" } },
								"Local Project": {
									type: "relation",
									relation: [{ id }],
									...(incomplete ? { incomplete: true } : {}),
								},
							},
						},
					])
					.mockResolvedValue([]);
				await runActivityRefreshCommand({ live });
				expect(JSON.parse(log.mock.calls.at(-1)?.[0]).buildDateUpdates).toBe(
					incomplete ? 0 : 1,
				);
				expect(update).toHaveBeenCalledTimes(live && !incomplete ? 1 : 0);
			}
	} finally {
		log.mockRestore();
	}
});
test("a reassigned workflow cannot supply either external or build activity", async () => {
	const { main } =
		await import("../src/internal/notion-maintenance/fill-empty-local-project-fields.js");
	const id = "11111111-1111-4111-8111-111111111111";
	const row = {
		id,
		title: "Alpha",
		url: "",
		properties: {
			"Last Build Session Date": { id: "when", type: "date", date: null },
			"Latest External Activity": { id: "external", type: "date", date: null },
		},
	};
	const log = vi.spyOn(console, "log").mockImplementation(() => {});
	try {
		data.source = "generation";
		data.disjoint = true;
		projects.mockReset().mockResolvedValue([row]);
		for (const moved of [false, true]) {
			data.moved = moved;
			builds.mockReset();
			for (let i = 0; i < 1; i++)
				builds.mockResolvedValueOnce([
					{
						id: "55555555-5555-4555-8555-555555555555",
						properties: {
							"Session Date": {
								type: "date",
								id: "session",
								date: { start: "2024-01-01" },
							},
							"Local Project": { type: "relation", relation: [{ id }] },
							Outcome: { type: "select", select: { name: 42 } },
						},
					},
				]);
			builds.mockResolvedValueOnce([
				{
					id: "22222222-2222-4222-8222-222222222222",
					title: "Workflow",
					properties: {
						"Signal Type": {
							id: "signal",
							type: "select",
							select: { id: "workflow", name: "Workflow Run" },
						},
						"Occurred At": { type: "date", date: { start: "2024-01-02" } },
						"Local Project": { type: "relation", relation: [{ id }] },
					},
				},
			]);
			update.mockClear();
			await main(["--live"]);
			expect(update).toHaveBeenCalledTimes(moved ? 0 : 1);
			if (!moved)
				expect(
					Object.keys(update.mock.calls[0]?.[0].properties).sort(),
				).toEqual(["Last Build Session Date"]);
		}
	} finally {
		data.disjoint = false;
		data.moved = false;
		data.source = "legacy";
		log.mockRestore();
	}
});

test("partial source inventories cannot advance a date in either command", async () => {
	const { main } =
		await import("../src/internal/notion-maintenance/fill-empty-local-project-fields.js");
	const { runActivityRefreshCommand } =
		await import("../src/notion/activity-refresh.js");
	const id = "11111111-1111-4111-8111-111111111111";
	const row = {
		id,
		title: "Alpha",
		url: "",
		properties: {
			"Last Build Session Date": { id: "when", type: "date", date: null },
		},
	};
	const log = vi.spyOn(console, "log").mockImplementation(() => {});
	try {
		projects.mockReset().mockResolvedValue([row]);
		for (const command of [
			() => main(["--live"]),
			() => runActivityRefreshCommand({ live: true }),
		])
			for (const envelope of [
				{},
				{ request_status: { type: "incomplete" } },
				{ has_more: true, next_cursor: null },
			]) {
				data.envelope = envelope;
				builds
					.mockReset()
					.mockResolvedValueOnce(
						[
							"22222222-2222-4222-8222-222222222222",
							"66666666-6666-4666-8666-666666666666",
						].map((sid, i) => ({
							id: sid,
							properties: {
								"Session Date": {
									type: "date",
									date: { start: i ? "2024-02-02" : "2024-01-01" },
								},
								"Local Project": {
									type: "relation",
									relation: i ? [] : [{ id }],
									has_more: i === 1,
								},
							},
						})),
					)
					.mockResolvedValue([]);
				update.mockClear();
				const prev = process.exitCode;
				try {
					await command();
					if (Object.keys(envelope).length) {
						expect(process.exitCode).toBe(1);
						expect(JSON.parse(log.mock.calls.at(-1)?.[0]).ok).toBe(false);
					}
				} finally {
					process.exitCode = prev;
				}
				expect(update).not.toHaveBeenCalled();
			}
	} finally {
		data.envelope = {};
		log.mockRestore();
	}
});

test("both inventory reads follow a renamed project title", async () => {
	const { main } =
		await import("../src/internal/notion-maintenance/fill-empty-local-project-fields.js");
	const id = "11111111-1111-4111-8111-111111111111";
	const log = vi.spyOn(console, "log").mockImplementation(() => {});
	try {
		data.renamedTitle = true;
		data.source = "generation";
		data.doc = "README.md";
		projects.mockReset().mockResolvedValue([
			{
				id,
				title: "Alpha",
				url: "",
				properties: {
					"Primary Context Doc": {
						id: "doc",
						type: "rich_text",
						rich_text: [],
					},
				},
			},
		]);
		builds.mockReset().mockResolvedValue([]);
		update.mockClear();
		await main(["--live"]);
		expect(projects).toHaveBeenCalledTimes(2);
		expect(update).toHaveBeenCalledTimes(1);
	} finally {
		data.renamedTitle = false;
		data.source = "legacy";
		data.doc = "";
		log.mockRestore();
	}
});

test("incomplete workflow evidence blocks an older date in both commands without breaking an independent link", async () => {
	const { main } =
		await import("../src/internal/notion-maintenance/fill-empty-local-project-fields.js");
	const { runActivityRefreshCommand } =
		await import("../src/notion/activity-refresh.js");
	const id = "11111111-1111-4111-8111-111111111111";
	const sid = "22222222-2222-4222-8222-222222222222";
	const eid = "66666666-6666-4666-8666-666666666666";
	const log = vi.spyOn(console, "log").mockImplementation(() => {});
	try {
		const existing: { id: string }[] = [];
		projects.mockReset().mockResolvedValue([
			{
				id: "77777777-7777-4777-8777-777777777777",
				title: "Partial",
				url: "",
				properties: {
					"Local Path": { id: "alias", type: "rich_text", rich_text: "bad" },
				},
			},
			{
				id,
				title: "Alpha",
				url: "",
				properties: {
					"Last Build Session Date": { id: "when", type: "date", date: null },
					"Build Sessions": {
						id: "links",
						type: "relation",
						relation: existing,
						has_more: false,
					},
				},
			},
		]);
		for (const lifecycle of ["archived", "trash"])
			for (const mismatch of [
				"",
				"session",
				"occurred",
				"signal",
				"option",
				"pair",
				"reverse",
				"reverseNumeric",
				"conflictingReaders",
				"disputed",
				"oneway",
				"excluded",
				"newExcluded",
				"sameParent",
				"wrongEvent",
				"incomplete",
			])
				for (const refresh of [false, true]) {
					if (!refresh && mismatch === "wrongEvent") continue;
					data.mismatch = mismatch;
					existing.length = 0;
					if (mismatch === "conflictingReaders" || mismatch === "disputed")
						existing.push({ id: "88888888-8888-4888-8888-888888888888" });
					const incomplete = mismatch === "incomplete";
					data.lifecycle = lifecycle;
					const relation = {
						type: "relation",
						relation: [{ id }],
						has_more: false,
					};
					const seed = () =>
						builds
							.mockReset()
							.mockResolvedValueOnce([
								{
									id: sid,
									properties: {
										"Local Project": relation,
										"Session Date": {
											type: "date",
											date: { start: "2024-01-01" },
										},
									},
								},
							])
							.mockResolvedValueOnce([
								{
									id: eid,
									properties: {
										"Local Project":
											mismatch === "excluded"
												? { ...relation, relation: [] }
												: relation,
										"Signal Type": {
											id: "signal",
											type: "select",
											select: { id: "workflow", name: "Workflow Run" },
										},
										"Occurred At": {
											type: "date",
											date: { start: "2024-01-02" },
											...(incomplete ? { incomplete: true } : {}),
										},
									},
								},
								...(mismatch === "sameParent"
									? [
											{
												id: sid,
												properties: {
													"Local Project": relation,
													"Occurred At": {
														type: "date",
														date: { start: "2023-01-01" },
													},
													"Signal Type": {
														id: "signal",
														type: "select",
														select: { id: "workflow", name: "Workflow Run" },
													},
												},
											},
										]
									: []),
							]);
					if (refresh && mismatch === "disputed") {
						seed();
						await runActivityRefreshCommand({ live: false });
						expect(
							JSON.parse(log.mock.calls.at(-1)?.[0]).buildRelationUpdates,
						).toBe(0);
					}
					seed();
					update.mockClear();
					if (refresh) await runActivityRefreshCommand({ live: true });
					else await main(["--live"]);
					expect(
						update.mock.calls[0]?.[0].properties["Last Build Session Date"],
					).toEqual(
						mismatch &&
							![
								"pair",
								"reverse",
								"reverseNumeric",
								"conflictingReaders",
								"disputed",
							].includes(mismatch)
							? undefined
							: { date: { start: "2024-01-02" } },
					);
					if (refresh)
						expect(
							update.mock.calls[0]?.[0].properties["Build Sessions"],
						).toEqual(
							[
								"pair",
								"reverse",
								"reverseNumeric",
								"conflictingReaders",
								"disputed",
								"oneway",
								"sameParent",
							].includes(mismatch)
								? undefined
								: { relation: [{ id: sid }] },
						);
				}
	} finally {
		data.mismatch = "";
		data.lifecycle = "both";
		log.mockRestore();
	}
});
test("hydrated destinations recheck the full title before writing", async () => {
	const { main } =
		await import("../src/internal/notion-maintenance/fill-empty-local-project-fields.js");
	const { runActivityRefreshCommand } =
		await import("../src/notion/activity-refresh.js");
	const id = "11111111-1111-4111-8111-111111111111",
		other = "33333333-3333-4333-8333-333333333333";
	const log = vi.spyOn(console, "log").mockImplementation(() => {});
	try {
		for (const refresh of [true, false])
			for (const drift of [false, true, "throw", "gone"]) {
				data.driftTitle = drift;
				projects.mockReset().mockImplementation(async () =>
					[id, other].map((key, i) => ({
						id: key,
						title: i ? "B" : "A".repeat(25),
						url: "",
						properties: {
							Name: {
								type: "title",
								id: "title",
								title: Array.from({ length: i ? 1 : 25 }, () => ({
									plain_text: i ? "B" : "A",
								})),
							},
							"Last Build Session Date": {
								type: "date",
								id: "when",
								date: null,
							},
						},
					})),
				);
				builds
					.mockReset()
					.mockResolvedValueOnce([
						{
							id: "22222222-2222-4222-8222-222222222222",
							properties: {
								"Session Date": {
									type: "date",
									id: "session",
									date: { start: "2024-01-01" },
								},
								"Local Project": {
									type: "relation",
									relation: [{ id }, { id: other }],
								},
							},
						},
					])
					.mockResolvedValue([]);
				update.mockClear();
				const run = refresh
					? runActivityRefreshCommand({ live: true })
					: main(["--live"]);
				const prev = process.exitCode;
				try {
					await run;
					if (drift) {
						expect(process.exitCode).toBe(1);
						if (refresh)
							expect(JSON.parse(log.mock.calls.at(-1)?.[0])).toMatchObject({
								buildDateUpdates: 1,
								changedRows: 1,
								ok: false,
							});
						if (refresh)
							expect(JSON.parse(log.mock.calls.at(-1)?.[0]).conflicts).toEqual([
								id,
							]);
					}
				} finally {
					process.exitCode = prev;
				}
				expect(update.mock.calls.map(([arg]) => arg.pageId)).toEqual(
					drift ? [other] : [id, other],
				);
			}
	} finally {
		data.driftTitle = false;
		log.mockRestore();
	}
});
test("maintenance confirms the same historical cutoff as its dry run", async () => {
	const { main } =
		await import("../src/internal/notion-maintenance/fill-empty-local-project-fields.js");
	const id = "11111111-1111-4111-8111-111111111111";
	const log = vi.spyOn(console, "log").mockImplementation(() => {});
	try {
		projects.mockReset().mockResolvedValue([
			{
				id,
				title: "Alpha",
				url: "",
				properties: {
					"Last Build Session Date": { id: "when", type: "date", date: null },
				},
			},
		]);
		for (const live of [false, true]) {
			builds
				.mockReset()
				.mockResolvedValueOnce(
					[
						"22222222-2222-4222-8222-222222222222",
						"66666666-6666-4666-8666-666666666666",
					].map((key, i) => ({
						id: key,
						properties: {
							"Session Date": {
								type: "date",
								id: "session",
								date: { start: i ? "2024-01-02" : "2023-12-30" },
							},
							"Local Project": { type: "relation", relation: [{ id }] },
						},
					})),
				)
				.mockResolvedValue([]);
			update.mockClear();
			await main(["--today", "2024-01-01", ...(live ? ["--live"] : [])]);
			expect(
				JSON.parse(log.mock.calls.at(-1)?.[0]).fieldCounts[
					"Last Build Session Date"
				],
			).toBe(1);
			if (live)
				expect(
					update.mock.calls[0]?.[0].properties["Last Build Session Date"],
				).toEqual({ date: { start: "2023-12-30" } });
			else expect(update).not.toHaveBeenCalled();
		}
	} finally {
		log.mockRestore();
	}
});

test("a fresh event elsewhere preserves this date, conflicting session identities withhold it", async () => {
	const { main } =
		await import("../src/internal/notion-maintenance/fill-empty-local-project-fields.js");
	const { runActivityRefreshCommand } =
		await import("../src/notion/activity-refresh.js");
	const id = "11111111-1111-4111-8111-111111111111",
		other = "33333333-3333-4333-8333-333333333333";
	const log = vi.spyOn(console, "log").mockImplementation(() => {});
	vi.useFakeTimers({ toFake: ["Date"] });
	try {
		for (const refresh of [true, false])
			for (const live of [true, false])
				for (const mixed of [false, true]) {
					vi.setSystemTime(new Date("2026-03-23T16:00:00Z"));
					data.creation = mixed ? "match" : "other";
					projects.mockReset().mockResolvedValue(
						[id, other].map((key, i) => ({
							id: key,
							title: i ? "Beta" : "Alpha",
							url: "",
							properties: {
								"Last Build Session Date": {
									type: "date",
									id: "when",
									date: null,
								},
							},
						})),
					);
					builds
						.mockReset()
						.mockResolvedValueOnce(
							[
								"22222222-2222-4222-8222-222222222222",
								"66666666-6666-4666-8666-666666666666",
							].map((key, i) => ({
								id: key,
								properties: {
									"Session Date": {
										id: mixed && i ? "replacement" : "session",
										type: "date",
										date: { start: "2024-01-01" },
									},
									"Local Project": { type: "relation", relation: [{ id }] },
								},
							})),
						)
						.mockResolvedValue([]);
					update.mockClear();
					if (refresh) await runActivityRefreshCommand({ live });
					else await main(live ? ["--live"] : []);
					const result = JSON.parse(log.mock.calls.at(-1)?.[0]);
					expect(
						refresh
							? result.buildDateUpdates
							: (result.fieldCounts["Last Build Session Date"] ?? 0),
					).toBe(mixed ? 0 : 1);
					expect(update.mock.calls.map(([arg]) => arg.pageId)).toEqual(
						!mixed && live ? [id] : [],
					);
					if (!mixed && live)
						expect(new Date().toISOString()).toBe("2026-03-23T16:02:00.000Z");
				}
	} finally {
		data.creation = "match";
		vi.useRealTimers();
		log.mockRestore();
	}
});

test("scheduled sessions do not displace eligible workflow dates", async () => {
	const { main } =
		await import("../src/internal/notion-maintenance/fill-empty-local-project-fields.js");
	const { runActivityRefreshCommand } =
		await import("../src/notion/activity-refresh.js");
	const id = "11111111-1111-4111-8111-111111111111";
	const log = vi.spyOn(console, "log").mockImplementation(() => {});
	try {
		projects.mockReset().mockResolvedValue([
			{
				id,
				title: "Alpha",
				url: "",
				properties: {
					"Last Build Session Date": { type: "date", id: "when", date: null },
				},
			},
		]);
		for (const refresh of [true, false])
			for (const live of [true, false])
				for (const start of ["2099-01-02", "2024-03-02", "invalid"]) {
					const relation = { type: "relation", relation: [{ id }] };
					builds
						.mockReset()
						.mockResolvedValueOnce([
							{
								id: "22222222-2222-4222-8222-222222222222",
								properties: {
									"Local Project": relation,
									"Session Date": { type: "date", date: { start } },
								},
							},
						])
						.mockResolvedValueOnce([
							{
								id: "66666666-6666-4666-8666-666666666666",
								properties: {
									"Local Project": relation,
									"Occurred At": {
										type: "date",
										date: { start: "2024-01-02" },
									},
									"Signal Type": {
										type: "select",
										id: "signal",
										select: { id: "workflow", name: "Workflow Run" },
									},
								},
							},
						]);
					update.mockClear();
					if (refresh) await runActivityRefreshCommand({ live });
					else await main(live ? ["--live"] : []);
					const result = JSON.parse(log.mock.calls.at(-1)?.[0]);
					expect(
						refresh
							? result.buildDateUpdates
							: (result.fieldCounts["Last Build Session Date"] ?? 0),
					).toBe(start === "invalid" ? 0 : 1);
					if (live && start !== "invalid")
						expect(
							update.mock.calls[0]?.[0].properties["Last Build Session Date"],
						).toEqual({ date: { start: "2024-01-02" } });
					else expect(update).not.toHaveBeenCalled();
				}
	} finally {
		log.mockRestore();
	}
});

test("a path repair cannot flatten a mention, link or style", async () => {
	const { main } =
		await import("../src/internal/notion-maintenance/fill-empty-local-project-fields.js");
	const log = vi.spyOn(console, "log").mockImplementation(() => {});
	const simple = {
		type: "text",
		plain_text: "alpha.",
		text: { content: "alpha.", link: null },
		href: null,
	};
	try {
		data.pathSchema = true;
		data.source = "generation";
		for (const parts of [
			[simple],
			[
				{ type: "mention", plain_text: "alpha", mention: { type: "page" } },
				{ type: "text", plain_text: ".", text: { content: "." } },
			],
			[{ ...simple, href: "https://example.org" }],
			[{ ...simple, annotations: { bold: true } }],
		]) {
			projects.mockReset().mockResolvedValue([
				{
					id: "11111111-1111-4111-8111-111111111111",
					title: "Alpha",
					url: "",
					properties: {
						"Project Key": {
							type: "rich_text",
							id: "key",
							rich_text: [{ plain_text: "stale" }],
						},
						"Local Path": { type: "rich_text", id: "path", rich_text: parts },
					},
				},
			]);
			builds.mockReset().mockResolvedValue([]);
			update.mockClear();
			await main(["--live"]);
			expect(update.mock.calls.length).toBe(parts[0] === simple ? 1 : 0);
		}
	} finally {
		data.pathSchema = false;
		data.source = "legacy";
		log.mockRestore();
	}
});
test("a newly observed unrelated session preserves the original verified link", async () => {
	const { runActivityRefreshCommand } =
		await import("../src/notion/activity-refresh.js");
	const id = "11111111-1111-4111-8111-111111111111",
		session = "22222222-2222-4222-8222-222222222222";
	const log = vi.spyOn(console, "log").mockImplementation(() => {});
	vi.useFakeTimers({ toFake: ["Date"] });
	const prev = process.exitCode;
	try {
		for (const mode of ["valid", "events", "truncated"]) {
			process.exitCode = 0;
			data.rejectEvent = mode === "events";
			data.truncate = mode === "truncated";
			vi.setSystemTime(new Date("2026-03-23T16:00:00Z"));
			data.creation = "otherSession";
			projects.mockReset().mockResolvedValue([
				{
					id,
					title: "Alpha",
					url: "",
					properties: {
						"Build Sessions": {
							id: "links",
							type: "relation",
							relation: [],
							has_more: false,
						},
						"Last Build Session Date": { type: "date", id: "when", date: null },
					},
				},
			]);
			builds
				.mockReset()
				.mockResolvedValueOnce([
					{
						id: session,
						properties: {
							"Local Project": { type: "relation", relation: [{ id }] },
							"Session Date": { type: "date", date: { start: "2024-01-02" } },
						},
					},
				])
				.mockResolvedValue([]);
			update.mockClear();
			await runActivityRefreshCommand({ live: true });
			if (mode !== "valid") {
				expect(process.exitCode).toBe(1);
				expect(
					JSON.parse(log.mock.calls.at(-1)?.[0]).buildReadFailures,
				).toEqual([id]);
				if (mode === "events")
					expect(update.mock.calls[0]?.[0].properties).toEqual({
						"Build Sessions": { relation: [{ id: session }] },
					});
				else expect(update).not.toHaveBeenCalled();
				continue;
			}
			expect(update.mock.calls[0]?.[0].properties).toEqual({
				"Build Sessions": { relation: [{ id: session }] },
				"Last Build Session Date": { date: { start: "2024-01-02" } },
			});
		}
	} finally {
		data.truncate = data.rejectEvent = false;
		process.exitCode = prev;
		data.creation = "match";
		vi.useRealTimers();
		log.mockRestore();
	}
});

test("only declared category populates the destination and workbook integrations stay absent", async () => {
	const { main } =
		await import("../src/internal/notion-maintenance/fill-empty-local-project-fields.js");
	const log = vi.spyOn(console, "log").mockImplementation(() => {});
	try {
		data.source = "generation";
		for (const bound of [true, false]) {
			data.bound = bound;
			projects.mockReset().mockResolvedValue([
				{
					id: "11111111-1111-4111-8111-111111111111",
					title: "Alpha",
					url: "",
					properties: {
						Category: { id: "cat", type: "select", select: null },
						"Key Integrations": {
							id: "integration",
							type: "rich_text",
							rich_text: [],
						},
					},
				},
			]);
			builds.mockReset().mockResolvedValue([]);
			update.mockClear();
			await main(["--live"]);
			if (bound)
				expect(update.mock.calls[0]?.[0].properties).toEqual({
					Category: { select: { id: "tool" } },
				});
			else expect(update).not.toHaveBeenCalled();
		}
	} finally {
		data.bound = false;
		data.source = "legacy";
		log.mockRestore();
	}
});

test("initial source outages preserve independent updates and report failure", async () => {
	const { main } =
		await import("../src/internal/notion-maintenance/fill-empty-local-project-fields.js");
	const { runActivityRefreshCommand } =
		await import("../src/notion/activity-refresh.js");
	const log = vi.spyOn(console, "log").mockImplementation(() => {}),
		prev = process.exitCode;
	const id = "11111111-1111-4111-8111-111111111111",
		session = "22222222-2222-4222-8222-222222222222";
	try {
		data.source = "generation";
		for (const refresh of [true, false])
			for (const initial of refresh
				? [
						"event schema",
						"events",
						"sessions",
						"session schema",
						"SDK session schema",
						"SDK project schema",
						"wrongBuild",
						"changedBuild",
						"lastBinding",
						"numeric",
					]
				: ["events", "sessions", "SDK session schema", "numeric"]) {
				data.initial = initial;
				process.exitCode = 0;
				projects.mockReset().mockResolvedValue([
					{
						id,
						title: "Alpha",
						url: "",
						properties: {
							"Last Active": { type: "date", id: "active", date: null },
							"Build Sessions": {
								type: "relation",
								id: "links",
								relation: [],
								has_more: false,
							},
							"Last Build Session Date": {
								id: "when",
								type: "date",
								date: null,
							},
						},
					},
				]);
				builds
					.mockReset()
					.mockResolvedValueOnce(
						initial === "sessions"
							? []
							: [
									{
										id: session,
										properties: {
											"Session Date": {
												type: "date",
												date: { start: "2024-01-02" },
											},
											"Local Project": { type: "relation", relation: [{ id }] },
										},
									},
								],
					)
					.mockResolvedValue([]);
				update.mockClear();
				if (refresh) await runActivityRefreshCommand({ live: true });
				else await main(["--live"]);
				expect(update.mock.calls[0]?.[0].properties).toEqual({
					"Last Active": { date: { start: "2024-02-02" } },
					...(initial === "SDK project schema"
						? { "Last Build Session Date": { date: { start: "2024-01-02" } } }
						: {}),
					...(refresh &&
					initial !== "sessions" &&
					initial !== "SDK session schema" &&
					initial !== "wrongBuild" &&
					initial !== "changedBuild" &&
					initial !== "SDK project schema"
						? { "Build Sessions": { relation: [{ id: session }] } }
						: {}),
				});
				if (
					initial === "changedBuild" ||
					initial === "wrongBuild" ||
					initial === "numeric" ||
					initial === "lastBinding"
				)
					continue;
				expect(JSON.parse(log.mock.calls.at(-1)?.[0])).toMatchObject({
					inventoryFailures: [initial],
					ok: false,
					completeBuildInventory: false,
				});
				expect(process.exitCode).toBe(1);
			}
	} finally {
		data.initial = "";
		process.exitCode = prev;
		data.source = "legacy";
		log.mockRestore();
	}
});

test("a newer inventory edit vetoes a stale direct read", async () => {
	const { main } =
		await import("../src/internal/notion-maintenance/fill-empty-local-project-fields.js");
	const { runActivityRefreshCommand } =
		await import("../src/notion/activity-refresh.js");
	const id = "11111111-1111-4111-8111-111111111111";
	const log = vi.spyOn(console, "log").mockImplementation(() => {}),
		prev = process.exitCode;
	try {
		data.source = "generation";
		for (const omit of [false, true, "formula"])
			for (const refresh of [true, false]) {
				const row = {
					id,
					title: "Example",
					url: "",
					properties: {
						"Last Active": { type: "date", id: "active", date: null },
						"Last Build Session Date": { type: "date", id: "when", date: null },
					},
				};
				const other = {
					...row,
					id: "99999999-9999-4999-8999-999999999999",
					properties: {
						"Last Build Session Date": { type: "date", id: "when", date: null },
					},
				};
				projects
					.mockReset()
					.mockResolvedValueOnce([row, other])
					.mockResolvedValue(
						omit === "formula"
							? [row, other].map((r) => ({
									...r,
									properties: {
										...r.properties,
										Now: {
											type: "formula",
											formula: { type: "number", number: 2 },
										},
									},
								}))
							: omit
								? []
								: [
										{
											...other,
											properties: {
												"Last Build Session Date": {
													type: "date",
													id: "when",
													date: { start: "2025-01-02", end: null },
												},
											},
										},
										{
											...row,
											properties: {
												"Last Active": {
													type: "date",
													id: "active",
													date: { start: "2025-02-02", end: null },
												},
											},
										},
									],
					);
				builds
					.mockReset()
					.mockResolvedValueOnce([
						{
							id: "22222222-2222-4222-8222-222222222222",
							properties: {
								"Session Date": { type: "date", date: { start: "2024-01-01" } },
								"Local Project": {
									type: "relation",
									relation: [{ id }, { id: other.id }],
								},
							},
						},
					])
					.mockResolvedValue([]);
				update.mockClear();
				data.stale = true;
				if (refresh) await runActivityRefreshCommand({ live: true });
				else await main(["--live"]);
				expect(projects.mock.calls.length).toBeGreaterThan(1);
				if (omit === "formula") expect(update).toHaveBeenCalled();
				else expect(update).not.toHaveBeenCalled();
			}
	} finally {
		data.stale = false;
		data.source = "legacy";
		process.exitCode = prev;
		log.mockRestore();
	}
});

test("earlier confirmations retain later project conflicts and undated sessions never lose to an older workflow", async () => {
	const { main } =
		await import("../src/internal/notion-maintenance/fill-empty-local-project-fields.js");
	const { runActivityRefreshCommand } =
		await import("../src/notion/activity-refresh.js");
	const a = "11111111-1111-4111-8111-111111111111",
		b = "22222222-2222-4222-8222-222222222222";
	const rel = (id: string) => ({ type: "relation", relation: [{ id }] });
	const log = vi.spyOn(console, "log").mockImplementation(() => {});
	try {
		for (const refresh of [true, false])
			for (const other of [false, true, "failure", "paged"]) {
				data.history = [];
				const previous = process.exitCode;
				data.mismatch =
					other === "paged"
						? "paged"
						: other === "failure"
							? "otherFailure"
							: other
								? "otherWinner"
								: "";
				const ids = other ? [a, b] : [a];
				projects.mockReset().mockResolvedValue(
					ids.map((id) => ({
						id,
						title: "A",
						url: "",
						properties: {
							"Last Build Session Date": {
								id: "when",
								type: "date",
								date: null,
							},
						},
					})),
				);
				builds
					.mockReset()
					.mockResolvedValueOnce(
						other
							? []
							: [
									{
										id: "33333333-3333-4333-8333-333333333333",
										createdTime: "2024-01-03T12:00:00Z",
										properties: {
											"Session Date": { type: "date", date: null },
											"Local Project": rel(a),
										},
									},
								],
					)
					.mockResolvedValueOnce(
						ids.map((id, i) => ({
							id: i
								? "55555555-5555-4555-8555-555555555555"
								: "66666666-6666-4666-8666-666666666666",
							properties: {
								"Local Project": rel(id),
								"Signal Type": {
									id: "signal",
									type: "select",
									select: { id: "workflow", name: "Workflow Run" },
								},
								"Occurred At": { type: "date", date: { start: "2024-01-02" } },
							},
						})),
					);
				update.mockClear();
				if (refresh) await runActivityRefreshCommand({ live: true });
				else await main(["--live"]);
				process.exitCode = previous;
				if (other)
					expect(data.history.map((ids) => ids.length)).toEqual([3, 2]);
				if (other === "paged" || other === "failure") {
					expect(update).not.toHaveBeenCalled();
					continue;
				}
				if (other || refresh) {
					expect(update).toHaveBeenCalledTimes(1);
					expect(update.mock.calls[0]?.[0]).toMatchObject({
						pageId: a,
						properties: {
							"Last Build Session Date": {
								date: { start: other ? "2024-01-02" : "2024-01-03" },
							},
						},
					});
				} else expect(update).not.toHaveBeenCalled();
			}
	} finally {
		data.mismatch = "";
		log.mockRestore();
	}
});

test("a transient session move vetoes stale owners while date changes leave membership intact", async () => {
	const { main } =
		await import("../src/internal/notion-maintenance/fill-empty-local-project-fields.js");
	const { runActivityRefreshCommand } =
		await import("../src/notion/activity-refresh.js");
	const a = "11111111-1111-4111-8111-111111111111",
		b = "22222222-2222-4222-8222-222222222222";
	const log = vi.spyOn(console, "log").mockImplementation(() => {});
	try {
		for (const refresh of [true, false])
			for (const mode of [
				"moveList",
				"dateList",
				"gainList",
				"truncated",
				"sharedArchive",
				"moveDirect",
			]) {
				data.sourceReads = 0;
				data.mismatch = mode;
				projects.mockReset().mockResolvedValue(
					[a, b].map((id) => ({
						id,
						title: "A",
						url: "",
						properties: {
							"Last Build Session Date": {
								id: "when",
								type: "date",
								date: null,
							},
							"Build Sessions": {
								id: "links",
								type: "relation",
								has_more: false,
								relation: [],
							},
						},
					})),
				);
				builds
					.mockReset()
					.mockResolvedValueOnce(
						[a, b].map((id, i) => ({
							id: i
								? "66666666-6666-4666-8666-666666666666"
								: "55555555-5555-4555-8555-555555555555",
							properties: {
								"Local Project": {
									type: "relation",
									relation:
										mode === "sharedArchive" && !i
											? [{ id }, { id: b }]
											: [{ id }],
								},
								"Session Date": {
									type: "date",
									date: { start: i ? "2024-01-01" : "2024-01-05" },
								},
							},
						})),
					)
					.mockResolvedValue([]);
				update.mockClear();
				if (refresh) await runActivityRefreshCommand({ live: true });
				else await main(["--live"]);
				const calls = update.mock.calls.map(([call]) => call);
				expect(calls.some((call) => call.pageId === a)).toBe(
					!["moveDirect", "sharedArchive", "truncated"].includes(mode),
				);
				const patch = calls.find((call) => call.pageId === b)?.properties;
				if (refresh && mode === "dateList")
					expect(Object.keys(patch)).toEqual(["Build Sessions"]);
				else expect(patch).toBeUndefined();
			}
	} finally {
		data.mismatch = "";
		log.mockRestore();
	}
});

test("a competing key on direct read invalidates later stale matches", async () => {
	const { main } =
		await import("../src/internal/notion-maintenance/fill-empty-local-project-fields.js");
	const { runActivityRefreshCommand } =
		await import("../src/notion/activity-refresh.js");
	const log = vi.spyOn(console, "log").mockImplementation(() => {}),
		prev = process.exitCode;
	try {
		data.source = "generation";
		data.stale = true;
		for (const refresh of [true, false])
			for (const mismatch of ["", "directKey"]) {
				data.mismatch = mismatch;
				projects.mockReset().mockResolvedValue(
					[
						"11111111-1111-4111-8111-111111111111",
						"22222222-2222-4222-8222-222222222222",
					].map((id, i) => ({
						id,
						title: i ? "Beta" : "Example",
						url: "",
						properties: {
							"Last Active": { type: "date", id: "active", date: null },
						},
					})),
				);
				builds.mockReset().mockResolvedValue([]);
				update.mockClear();
				if (refresh) await runActivityRefreshCommand({ live: true });
				else await main(["--live"]);
				expect(update.mock.calls.length).toBe(mismatch ? 0 : 2);
			}
	} finally {
		data.stale = false;
		data.mismatch = "";
		process.exitCode = prev;
		log.mockRestore();
	}
});
