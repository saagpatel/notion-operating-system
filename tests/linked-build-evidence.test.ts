import { expect, test, vi } from "vitest";
const data = {
	sourceId: "33333333-3333-4333-8333-333333333333",
	buildId: "44444444-4444-4444-8444-444444444444",
};
test("the winning workflow must still point at the destination", async () => {
	const { confirmBuildDate } =
		await import("../src/notion/linked-build-evidence.js");
	const id = "11111111-1111-4111-8111-111111111111";
	const event = {
		id: "22222222-2222-4222-8222-222222222222",
		title: "Run",
		url: "",
		lastEditedTime: "2024-01-01T09:00:00Z",
		properties: {
			"Local Project": {
				id: "relation",
				type: "relation",
				has_more: false,
				relation: [{ id }],
			},
			"Occurred At": {
				id: "occurred",
				type: "date",
				date: { start: "2024-01-01", end: null },
			},
			"Signal Type": {
				id: "signal",
				type: "select",
				select: { id: "workflow", name: "Workflow Run" },
			},
		},
	};
	for (const moved of [false, true]) {
		const api = {
			retrievePageState: async () => ({
				...event,
				inTrash: false,
				archived: false,
				parentType: "data_source_id",
				parentDataSourceId: data.sourceId,
				rawParent: { type: "data_source_id", data_source_id: data.sourceId },
				properties: {
					...event.properties,
					"Signal Type": {
						type: "select",
						id: "signal",
						select: { id: "workflow", name: "Workflow Run", color: "green" },
					},
					"Local Project": {
						id: "relation",
						type: "relation",
						has_more: false,
						relation: [{ id: moved ? data.buildId : id }],
					},
				},
			}),
		};
		expect(
			await confirmBuildDate(
				api as unknown as Parameters<typeof confirmBuildDate>[0],
				id,
				"2024-01-01",
				"2024-01-02T09:00:00Z",
				[],
				data.buildId,
				[event],
				data.sourceId,
			),
		).toBe(!moved);
	}
});
test("a missing build source permits an independent witness, authentication failure does not", async () => {
	const { AppError } = await import("../src/utils/errors.js");
	const { confirmBuildDate } =
		await import("../src/notion/linked-build-evidence.js");
	const project = "11111111-1111-4111-8111-111111111111";
	const rows = [
		"22222222-2222-4222-8222-222222222222",
		"66666666-6666-4666-8666-666666666666",
	].map((id) => ({
		id,
		title: "Build",
		url: "",
		lastEditedTime: "2024-02-02T16:00:00Z",
		properties: {
			"Local Project": {
				id: "relation",
				type: "relation",
				has_more: false,
				relation: [{ id: project }],
			},
			"Session Date": {
				id: "date",
				type: "date",
				date: { start: "2024-02-01", end: null },
			},
		},
	}));
	const read = (status: number, reverse = false) =>
		confirmBuildDate(
			{
				retrievePageState: async (id: string) => {
					if (id === rows[0]!.id) {
						if (status === 200)
							return {
								...rows[0]!,
								parentType: "data_source_id",
								parentDataSourceId: data.buildId,
								rawParent: {
									type: "data_source_id",
									data_source_id: data.buildId,
								},
								archived: false,
								properties: {
									...rows[0]!.properties,
									"Session Date": {
										id: "date",
										type: "date",
										date: { start: "2024-02-02" },
									},
								},
							};
						throw new AppError("unavailable", { status });
					}
					return {
						...rows[1]!,
						parentType: "data_source_id",
						parentDataSourceId: data.buildId,
						rawParent: { type: "data_source_id", data_source_id: data.buildId },
						archived: false,
						inTrash: false,
					};
				},
			} as unknown as Parameters<typeof confirmBuildDate>[0],
			project,
			"2024-02-01",
			"2024-02-03T01:00:00Z",
			reverse ? [...rows].reverse() : rows,
			data.buildId,
			[],
		);
	await expect(read(200)).resolves.toBe(false);
	await expect(read(200, true)).resolves.toBe(false);
	await expect(read(404)).resolves.toBe(true);
	await expect(read(401)).rejects.toThrow(/unavailable/);
});
test("fresh query ranking ignores unrelated assets and checks source, membership and creation", async () => {
	const { confirmLatest, confirmNewLinks } =
		await import("../src/notion/linked-build-evidence.js");
	const { readBuildSources } =
		await import("../src/notion/build-source-list.js");
	const project = "11111111-1111-4111-8111-111111111111",
		source = data.buildId;
	const parent = { type: "data_source_id", data_source_id: source };
	const schema = { "Session Date": { id: "date", type: "date" } };
	for (const mode of [
		"stable",
		"attachment",
		"moved",
		"added",
		"created",
		"parent",
		"directCreation",
	]) {
		let queries = 0;
		const sdk = {
			request: async () => {
				const fresh = ++queries > 1;
				return {
					type: "page_or_data_source",
					page_or_data_source: {},
					object: "list",
					has_more: false,
					next_cursor: null,
					results: [
						"22222222-2222-4222-8222-222222222222",
						"55555555-5555-4555-8555-555555555555",
					].map((id, i) => ({
						id,
						parent,
						object: "page",
						archived: false,
						last_edited_time: "2024-02-05T12:00:00Z",
						created_time:
							fresh && mode === "created"
								? "2024-02-01T12:00:00Z"
								: "2024-02-02T12:00:00Z",
						properties: {
							"Session Date": {
								...schema["Session Date"],
								date: i ? { start: "2024-01-01", end: null } : null,
							},
							"Local Project": {
								id: "relation",
								type: "relation",
								has_more: false,
								relation:
									i &&
									((mode === "added" && !fresh) || (mode === "moved" && fresh))
										? []
										: [{ id: project }],
							},
							Attachment: {
								type: "files",
								files: [
									{ url: fresh && mode === "attachment" ? "new" : "old" },
								],
							},
						},
					})),
				};
			},
		} as never;
		const rows = await readBuildSources(sdk, source);
		const api = {
			retrieveDataSource: async () => ({ id: source, properties: schema }),
			retrievePageState: async () => ({
				...rows[0],
				createdTime:
					mode === "directCreation" ? undefined : rows[0]?.createdTime,
				archived: false,
				parentType: parent.type,
				parentDataSourceId: source,
				rawParent: mode === "parent" ? { ...parent, incomplete: true } : parent,
			}),
		} as never;
		let linked = 0;
		expect(
			await confirmLatest(
				sdk,
				{
					observed: "2024-02-06",
					observeSessions: (current) => {
						linked = current.filter(
							(r) => r.properties["Local Project"]?.relation?.length,
						).length;
					},
				},
				api,
				project,
				"2024-02-02",
				"2024-02-06T12:00:00Z",
				rows,
				source,
				[],
				undefined,
				schema,
			),
		).toBe(["stable", "attachment"].includes(mode));
		expect(queries).toBe(2);
		expect(linked).toBe(mode === "moved" ? 1 : 2);
		expect(
			await confirmNewLinks(
				api,
				project,
				[rows[0]!.id],
				rows,
				source,
				"2024-02-06T12:00:00Z",
			),
		).toBe(mode !== "parent");
	}
});
test("workflow evidence compares identity and classification separately from display metadata", async () => {
	const { confirmLatest } =
		await import("../src/notion/linked-build-evidence.js");
	const { readBuildSources } =
		await import("../src/notion/build-source-list.js");
	const project = "11111111-1111-4111-8111-111111111111";
	const parent = { type: "data_source_id", data_source_id: data.sourceId };
	for (const mode of [
		"color",
		"name",
		"id",
		"missing",
		"option",
		"blank",
		"stableOther",
		"conflictingName",
		"conflictingId",
	]) {
		let scan = 0;
		const property = (fresh: boolean) => ({
			type: "select",
			id: mode === "id" && fresh ? "other" : "signal",
			select: {
				...(mode === "missing"
					? {}
					: {
							id:
								mode === "blank"
									? "%20"
									: mode === "option" && fresh
										? "other"
										: "workflow",
						}),
				name: fresh && mode === "name" ? "Other" : "Workflow Run",
				color: fresh ? "green" : "blue",
			},
		});
		const sdk = {
			request: async ({ path }: { path: string }) => ({
				type: "page_or_data_source",
				page_or_data_source: {},
				object: "list",
				has_more: false,
				next_cursor: null,
				results: path.includes(data.buildId)
					? []
					: [
							{
								object: "page",
								id: "22222222-2222-4222-8222-222222222222",
								parent,
								archived: false,
								last_edited_time: "2024-01-02T10:00:00Z",
								properties: {
									"Occurred At": {
										id: "occurred",
										type: "date",
										date: { start: "2024-01-01", end: null },
									},
									"Signal Type": property(++scan > 1),
									"Local Project": {
										id: "relation",
										type: "relation",
										relation: [{ id: project }],
										has_more: false,
									},
								},
							},
							...(["stableOther", "conflictingName", "conflictingId"].includes(
								mode,
							)
								? [
										{
											object: "page",
											id: "55555555-5555-4555-8555-555555555555",
											parent,
											archived: false,
											last_edited_time: "2024-01-03T09:00:00Z",
											properties: {
												"Occurred At": {
													type: "date",
													id: "occurred",
													date: {
														start:
															mode === "conflictingId"
																? "2023-12-31"
																: "2024-01-02",
														end: null,
													},
												},
												"Local Project": {
													type: "relation",
													id: "relation",
													relation: [{ id: project }],
													has_more: false,
												},
												"Signal Type": {
													id: "signal",
													type: "select",
													select: {
														id:
															mode === "conflictingName"
																? "%77orkflow"
																: "other",
														name:
															mode === "conflictingId"
																? "Workflow Run"
																: "Other",
													},
												},
											},
										},
									]
								: []),
						],
			}),
		} as never;
		const events = await readBuildSources(sdk, data.sourceId);
		const api = {
			retrievePageState: async () => ({
				...events[0],
				archived: false,
				parentType: parent.type,
				parentDataSourceId: data.sourceId,
				rawParent: parent,
			}),
		} as never;
		expect(
			await confirmLatest(
				sdk,
				{ observed: "2024-01-03" },
				api,
				project,
				"2024-01-01",
				"2024-01-03T10:00:00Z",
				[],
				data.buildId,
				events.map((row) => ({ ...row, id: row.id.replaceAll("-", "") })),
				data.sourceId,
			),
		).toBe(mode === "color" || mode === "stableOther");
	}
});
test("direct witnesses cannot turn a date range into a point observation", async () => {
	const { confirmBuildDate } =
		await import("../src/notion/linked-build-evidence.js");
	const project = "11111111-1111-4111-8111-111111111111";
	for (const event of [true, false]) {
		const source = event ? data.sourceId : data.buildId;
		const row = {
			id: "22222222-2222-4222-8222-222222222222",
			title: "",
			url: "",
			lastEditedTime: "2024-02-04T12:00:00Z",
			properties: {
				"Local Project": {
					id: "relation",
					type: "relation",
					has_more: false,
					relation: [{ id: project }],
				},
				"Signal Type": {
					id: "signal",
					type: "select",
					select: { name: "Workflow Run", id: "workflow" },
				},
				[event ? "Occurred At" : "Session Date"]: {
					id: "date",
					type: "date",
					date: { start: "2024-02-01", end: "2024-02-03" },
				},
			},
		};
		const api = {
			retrievePageState: async () => ({
				...row,
				archived: false,
				parentType: "data_source_id",
				parentDataSourceId: source,
				rawParent: { type: "data_source_id", data_source_id: source },
			}),
		} as never;
		expect(
			await confirmBuildDate(
				api,
				project,
				"2024-02-01",
				"2024-02-05T12:00:00Z",
				event ? [] : [row],
				data.buildId,
				event ? [row] : [],
				data.sourceId,
			),
		).toBe(false);
	}
});
test("unchanged candidates still require the newest day within the cutoff, complete links and a source for ties", async () => {
	const { confirmBuildDate, confirmLatest, confirmNewLinks } =
		await import("../src/notion/linked-build-evidence.js");
	const { readBuildSources } =
		await import("../src/notion/build-source-list.js");
	const project = "11111111-1111-4111-8111-111111111111",
		source = data.buildId;
	const parent = { type: "data_source_id", data_source_id: source };
	const at = "2024-02-06T12:00:00Z",
		early = "2024-02-01",
		late = "2024-02-03";
	const sdk = {
		request: async () => ({
			object: "list",
			type: "page_or_data_source",
			page_or_data_source: {},
			has_more: false,
			next_cursor: null,
			results: [
				"22222222-2222-4222-8222-222222222222",
				"55555555-5555-4555-8555-555555555555",
			].map((id, i) => ({
				id,
				parent,
				object: "page",
				archived: false,
				last_edited_time: at,
				properties: {
					"Session Date": {
						id: "date",
						type: "date",
						date: { start: i ? late : early, end: null },
					},
					"Local Project": {
						id: "relation",
						type: "relation",
						relation: [{ id: project }],
						has_more: false,
					},
				},
			})),
		}),
	} as never;
	const rows = await readBuildSources(sdk, source);
	const api = {
		retrievePageState: async (id: string) => ({
			...rows.find((r) => r.id === id),
			archived: false,
			parentType: parent.type,
			parentDataSourceId: source,
			rawParent: parent,
		}),
	} as never;
	for (const day of [early, late])
		for (const observed of ["2024-02-02", "2024-02-04"]) {
			expect(
				await confirmLatest(
					sdk,
					{ observed },
					api,
					project,
					day,
					at,
					rows,
					source,
					[],
				),
			).toBe(day === (observed < late ? early : late));
		}
	const latest = rows[1]!;
	const event = {
		...latest,
		id: "66666666-6666-4666-8666-666666666666",
		properties: {
			...latest.properties,
			"Occurred At": { ...latest.properties["Session Date"]!, id: "occurred" },
			"Signal Type": {
				type: "select",
				id: "signal",
				select: { id: "workflow", name: "Workflow Run" },
			},
		},
	};
	const tied = {
		retrievePageState: async (id: string) => {
			const isEvent = id === event.id;
			const rawParent = {
				type: "data_source_id",
				data_source_id: isEvent ? data.sourceId : source,
			};
			return {
				...(isEvent ? event : rows.find((r) => r.id === id)),
				archived: false,
				parentType: rawParent.type,
				parentDataSourceId: rawParent.data_source_id,
				rawParent,
			};
		},
	} as never;
	expect(
		await confirmBuildDate(
			tied,
			project,
			late,
			at,
			rows,
			source,
			[event],
			data.sourceId,
		),
	).toBe(true);
	expect(
		await confirmBuildDate(tied, project, late, at, rows, source, [event]),
	).toBe(false);
	expect(
		await confirmNewLinks(
			api,
			project,
			[latest.id],
			rows,
			source,
			"2024-02-06T12:00:00Z",
		),
	).toBe(true);
	const ids = rows.map((row) => row.id);
	expect(
		await confirmNewLinks(
			api,
			project,
			ids,
			rows,
			source,
			"2024-02-06T12:00:00Z",
		),
	).toBe(true);
	rows[0]!.properties["Local Project"]!.id = "different";
	expect(
		await confirmNewLinks(
			api,
			project,
			ids,
			rows,
			source,
			"2024-02-06T12:00:00Z",
		),
	).toBe(false);
	rows[0]!.properties["Local Project"]!.id = "%72elation";
	expect(
		await confirmNewLinks(
			api,
			project,
			ids,
			rows,
			source,
			"2024-02-06T12:00:00Z",
		),
	).toBe(true);
	Object.assign(latest.properties["Local Project"]!, { select: null });
	expect(
		await confirmNewLinks(
			api,
			project,
			[latest.id],
			rows,
			source,
			"2024-02-06T12:00:00Z",
		),
	).toBe(false);
});
test("tied fallback witnesses read the shared schema once and require stable IDs", async () => {
	const { confirmBuildDate, confirmNewLinks } =
		await import("../src/notion/linked-build-evidence.js");
	const project = "11111111-1111-4111-8111-111111111111",
		source = data.buildId;
	const parent = { type: "data_source_id", data_source_id: source };
	const schema = { "Session Date": { id: "date", type: "date" } };
	for (const mode of [
		"ok",
		"schemaAlias",
		"schemaCollision",
		"initialCollision",
		"newId",
		"wrongSource",
		"missingDate",
		"missingLink",
		"blank",
		"changed",
		"alias",
	]) {
		let schemas = 0,
			pages = 0;
		const rows = [
			"22222222-2222-4222-8222-222222222222",
			"55555555-5555-4555-8555-555555555555",
		].map((id) => ({
			id,
			title: "",
			url: "",
			lastEditedTime: "2024-02-02T12:00:00Z",
			createdTime: "2024-02-01T12:00:00Z",
			properties: {
				"Session Date": {
					type: "date",
					date: null,
					...(mode === "missingDate"
						? {}
						: { id: mode === "blank" ? "%20" : "date" }),
				},
				"Local Project": {
					type: "relation",
					has_more: false,
					relation: [{ id: project }],
					...(mode === "missingLink" ? {} : { id: "link" }),
				},
			},
		}));
		const api = {
			retrieveDataSource: async () => {
				schemas++;
				return {
					id: mode === "wrongSource" ? data.sourceId : source,
					properties: {
						"Session Date": {
							type: "date",
							id:
								mode === "schemaAlias"
									? "%64ate"
									: mode === "newId"
										? "new"
										: "date",
						},
						...(mode === "schemaCollision"
							? { Other: { type: "date", id: "%64ate" } }
							: {}),
					},
				};
			},
			retrievePageState: async (id: string) => {
				pages++;
				const row = rows.find((r) => r.id === id)!;
				const properties = structuredClone(row.properties);
				if (mode === "alias") properties["Local Project"].id = "%6Cink";
				if (mode === "changed") properties["Local Project"].id = "other";
				return {
					...row,
					properties,
					archived: false,
					parentType: parent.type,
					parentDataSourceId: source,
					rawParent: parent,
				};
			},
		} as never;
		const valid = mode === "ok" || mode === "alias" || mode === "schemaAlias";
		expect(
			await confirmBuildDate(
				api,
				project,
				"2024-02-01",
				"2024-02-03T12:00:00Z",
				rows,
				source,
				[],
				undefined,
				mode === "initialCollision"
					? { ...schema, Other: { type: "date", id: "%64ate" } }
					: schema,
			),
		).toBe(valid);
		if (valid) {
			expect(schemas).toBe(1);
			expect(pages).toBe(2);
		}
		expect(
			await confirmNewLinks(
				api,
				project,
				[rows[0]!.id],
				rows,
				source,
				"2024-02-06T12:00:00Z",
			),
		).toBe(!["missingLink", "changed"].includes(mode));
	}
});
test("link and date eligibility respect independent observation and revision cutoffs", async () => {
	const { completeSessionLinks, verifiedRanking } =
		await import("../src/notion/linked-build-evidence.js");
	const { sourceDay } =
		await import("../src/notion/portfolio-date-evidence.js");
	const project = "11111111-1111-4111-8111-111111111111";
	const at = "2026-01-05T10:00:00Z",
		revision = "2026-01-02T10:00:00Z";
	const cell = {
		type: "date",
		id: "when",
		date: { start: "2026-01-04", end: null },
	};
	const row = {
		id: data.buildId,
		title: "build",
		url: "",
		lastEditedTime: revision,
		properties: {
			"Session Date": cell,
			"Local Project": {
				id: "link",
				type: "relation",
				has_more: false,
				relation: [{ id: project }],
			},
		},
	};
	expect(verifiedRanking(project, [row], [], at)).toBe(true);
	expect(sourceDay(cell, at, revision)).toBe("");
	expect(sourceDay(cell, at, at)).toBe("2026-01-04");
	expect(completeSessionLinks(project, [row], at)).toBe(true);
	expect(
		completeSessionLinks(project, [{ ...row, lastEditedTime: at }], revision),
	).toBe(false);
});

test("a delayed event query cannot validate a future session revision", async () => {
	const { readBuildSources } =
		await import("../src/notion/build-source-list.js");
	const { confirmNewLinks, confirmLatest } =
		await import("../src/notion/linked-build-evidence.js");
	const project = "11111111-1111-4111-8111-111111111111",
		source = data.buildId;
	const at = "2026-01-02T10:00:00Z",
		later = "2026-01-02T10:02:00.000Z";
	const parent = { type: "data_source_id", data_source_id: source };
	const row = (future: boolean) => ({
		id: future
			? "22222222-2222-4222-8222-222222222222"
			: "55555555-5555-4555-8555-555555555555",
		object: "page",
		parent,
		archived: false,
		last_edited_time: future ? "2026-01-02T10:01:00Z" : at,
		properties: {
			"Local Project": {
				id: "link",
				type: "relation",
				has_more: false,
				relation: [{ id: project }],
			},
			"Session Date": {
				id: "date",
				type: "date",
				date: { start: "2026-01-01", end: null },
			},
		},
	});
	vi.useFakeTimers({ toFake: ["Date"] });
	try {
		for (const mode of ["absent", "early", "visible"]) {
			const future = mode !== "absent";
			vi.setSystemTime(new Date(mode === "visible" ? later : at));
			const unrelated = row(true);
			unrelated.properties["Local Project"].relation = [];
			const sdk = {
				request: async ({ path }: { path: string }) => {
					const event = path.includes(data.sourceId);
					if (event) {
						await Promise.resolve();
						vi.setSystemTime(new Date(later));
					}
					return {
						object: "list",
						type: "page_or_data_source",
						page_or_data_source: {},
						has_more: false,
						next_cursor: null,
						results: event
							? []
							: future
								? [row(false), unrelated]
								: [row(false)],
					};
				},
			} as never;
			const rows = await readBuildSources(sdk, source);
			const api = {
				retrievePageState: async () => ({
					...rows[0],
					archived: false,
					parentType: parent.type,
					parentDataSourceId: source,
					rawParent: parent,
				}),
			} as never;
			expect(
				await confirmLatest(
					sdk,
					{ observed: "2026-01-02" },
					api,
					project,
					"2026-01-01",
					at,
					rows.slice(0, 1),
					source,
					[],
					data.sourceId,
				),
			).toBe(mode !== "early");
			expect(new Date().toISOString()).toBe(later);
			expect(
				await confirmNewLinks(api, project, [rows[0]!.id], rows, source, later),
			).toBe(mode !== "early");
		}
	} finally {
		vi.useRealTimers();
	}
});
