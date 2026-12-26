import { mkdtemp, rm, readFile } from "node:fs/promises";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { test, vi, expect } from "vitest";
import {
	buildProjectSnapshot,
	runExportProjectSnapshotCommand,
} from "../src/notion/export-project-snapshot.js";
const schemaInput = vi.hoisted(() => vi.fn());
const schemaDrift = vi.hoisted(() => ({ omit: false, relation: "sessions" }));
const revision = vi.hoisted(() => vi.fn());
const getSessions = vi.hoisted(() => vi.fn());
const aggregate = vi.hoisted(() => vi.fn());
const hydrateBlocker = vi.hoisted(() =>
	vi.fn().mockRejectedValue(new Error("Unverified snapshot blocker")),
);
const hydrate = vi.hoisted(() => vi.fn());
const query = vi.hoisted(() => vi.fn());
vi.mock("../src/cli/command-summary.js", () => ({
	recordCommandOutputSummary: vi.fn(),
}));
vi.mock("../src/config/runtime-config.js", () => ({
	loadRuntimeConfig: () => ({ notion: { token: "fixture" } }),
}));
vi.mock("../src/logging/run-logger.js", () => ({
	RunLogger: { fromRuntimeConfig: () => ({ init: vi.fn() }) },
}));
vi.mock("../src/notion/runtime-generation.js", () => ({
	verifySnapshotRuntimeSource: () => ({ mode: "fixture" }),
}));
vi.mock("../src/notion/direct-notion-client.js", () => ({
	DirectNotionClient: class {
		async retrieveDataSource(id: string) {
			const schema = {
				id,
				properties: {
					"Build Sessions": { id: "sessions", type: "relation" },
					"Current State": { id: "state", type: "select" },
					...(schemaDrift.omit
						? {}
						: {
								"Build Session Count": {
									id: "count",
									type: "rollup",
									rollup: {
										relation_property_id: schemaDrift.relation,
										function: "count",
									},
								},
							}),
					...{
						"Needs Review": { type: "checkbox", id: "field-0" },
						"Portfolio Call": { type: "select", id: "field-1" },
						Category: { type: "select", id: "field-2" },
						"Ship Readiness": { type: "select", id: "field-3" },
						"Runs Locally": { type: "select", id: "field-4" },
						"Setup Friction": { type: "select", id: "field-5" },
						"Last Active": { type: "date", id: "field-6" },
						"Last Build Session Date": { type: "date", id: "field-7" },
					},
					"Biggest Blocker": { id: "block", type: "rich_text" },
					Name: { id: "title", type: "title" },
					"Local Path": { id: "path", type: "rich_text" },
					"Project Key": { id: "key", type: "rich_text" },
				},
				titlePropertyName: "Name",
			};
			return schemaInput(schema) ?? schema;
		}
		retrieveSessionIds = getSessions;
		retrieveRollupCount = aggregate;
		retrievePageState = revision;
		retrieveFullTitle = hydrate;
		retrieveRichTextIdentity = hydrateBlocker;
		queryDataSourcePages = query;
	},
}));
vi.mock("../src/portfolio-generation-reader.js", () => ({
	DEFAULT_PORTFOLIO_GENERATION_ROOT: "fixture",
	readPortfolioTruth: async () => ({
		authoritative: true,
		artifactSha256: "a".repeat(64),
		payload: {
			generated_at: "2026-01-01",
			projects: [
				...["team-alpha", "other"].map((name) => ({
					identity: { project_key: name, path: name, display_name: name },
					derived: { attention_state: "parked" },
				})),
				...["left", "right"].map((path, i) => ({
					identity: { project_key: path, path, display_name: "Twin" },
					derived: { attention_state: i ? "active-product" : "parked" },
				})),
			],
		},
	}),
}));
test("export preserves pages and withholds disputed attention even with incomplete selectors", async () => {
	const root = await mkdtemp(join(tmpdir(), "partial-export-"));
	const log = vi.spyOn(console, "log").mockImplementation(() => {});
	try {
		vi.stubEnv("NOTION_SNAPSHOT_OUTPUT_ROOT", root);
		const output = join(root, "out.json");
		const run = () => runExportProjectSnapshotCommand({ output });
		query.mockResolvedValueOnce({
			results: [],
			has_more: false,
			next_cursor: null,
			request_status: {
				type: "incomplete",
				incomplete_reason: "query_result_limit_reached",
			},
		});
		await expect(run()).rejects.toThrow(/Incomplete project inventory/);
		await expect(readFile(output)).rejects.toMatchObject({ code: "ENOENT" });
		const parentDataSourceId = query.mock.calls[0]![0].dataSourceId;
		const sessions = (n: number, has_more = false) => ({
			type: "relation",
			id: "sessions",
			has_more,
			relation: Array.from({ length: n }, (_, i) => ({
				id: (i + 1).toString(16).padStart(32, "0"),
			})),
		});
		function page(n: number, name: string, fields: Record<string, unknown>) {
			return {
				parent: { data_source_id: parentDataSourceId },
				in_trash: false,
				id: String(n).repeat(32),
				last_edited_time: "2026-01-01T00:00:00Z",
				url: "",
				properties: {
					"Build Sessions": sessions(0),
					...{
						"Needs Review": {
							type: "checkbox",
							id: "field-0",
							checkbox: false,
						},
						"Portfolio Call": { type: "select", id: "field-1", select: null },
						Category: { type: "select", id: "field-2", select: null },
						"Ship Readiness": { type: "select", id: "field-3", select: null },
						"Runs Locally": { type: "select", id: "field-4", select: null },
						"Setup Friction": { type: "select", id: "field-5", select: null },
						"Last Active": { type: "date", id: "field-6", date: null },
						"Last Build Session Date": {
							type: "date",
							id: "field-7",
							date: null,
						},
					},
					"Current State": { id: "state", type: "select", select: null },
					"Build Session Count": {
						id: "count",
						type: "rollup",
						rollup: { function: "count", type: "number", number: 0 },
					},
					"Biggest Blocker": { id: "block", type: "rich_text", rich_text: [] },
					Name: { id: "title", type: "title", title: [{ plain_text: name }] },
					"Local Path": { id: "path", type: "rich_text", rich_text: [] },
					"Project Key": { id: "key", type: "rich_text", rich_text: [] },
					...fields,
				},
			};
		}
		const rich = (plain_text: string, id = "key") => ({
			id,
			type: "rich_text",
			rich_text: [{ plain_text }],
		});
		const a = page(1, "team-alpha", {
			"Local Path": rich("team-alpha", "path"),
		});
		const other = page(2, "other", { "Local Path": rich("other", "path") });
		for (const marker of ["incomplete", "unsupported"]) {
			query.mockResolvedValueOnce({
				results: [
					page(4, "", {
						Name: {
							id: "title",
							type: "title",
							title: [{ plain_text: "Alpha" }],
							[marker]: {},
						},
					}),
				],
				has_more: false,
			});
			await expect(run()).rejects.toThrow(/Invalid inline/);
			await expect(readFile(output)).rejects.toMatchObject({ code: "ENOENT" });
		}
		const changed = page(1, "team-alpha", { "Project Key": rich("other") });
		for (const first of [a, changed]) {
			query
				.mockResolvedValueOnce({
					results: [first],
					has_more: true,
					next_cursor: "cursor",
				})
				.mockResolvedValueOnce({ results: [other], has_more: false });
		}
		await expect(run()).rejects.toThrow(/inventory changed/);
		await expect(readFile(output)).rejects.toMatchObject({ code: "ENOENT" });
		for (const full of [
			"team-alpha",
			"team-alpha-long",
			"team-alpha resolved",
		]) {
			const parts = Array.from({ length: 25 }, (_, i) => ({
				plain_text: i === 0 ? "team-alpha" : "",
				...(full.endsWith(" resolved")
					? {
							type: "mention",
							mention: { type: "user", user: { id: "4".repeat(32) } },
						}
					: {}),
			}));
			if (full !== "team-alpha")
				parts.push({
					plain_text: full.slice(10),
					...(full.endsWith(" resolved")
						? {
								type: "mention",
								mention: { type: "user", user: { id: "4".repeat(32) } },
							}
						: {}),
				});
			hydrate.mockResolvedValueOnce(parts);
			const capped = page(4, "", {
				Name: {
					...(full === "team-alpha-long" ? { has_more: true } : {}),
					type: "title",
					id: "title",
					title: Array.from({ length: 25 }, (_, i) => ({
						plain_text: i === 0 ? "team-alpha" : "",
					})),
				},
			});
			if (full.endsWith(" resolved")) {
				Object.assign(capped.properties.Name, {
					title: Array.from({ length: 26 }, (_, i) => ({
						type: "mention",
						mention: { type: "user", user: { id: "4".repeat(32) } },
						plain_text: i === 0 ? "team-alpha" : i === 25 ? "Anonymous" : "",
					})),
				});
			}
			const current = {
				id: capped.id,
				inTrash: false,
				parentDataSourceId,
				lastEditedTime: capped.last_edited_time,
				properties: capped.properties,
			};
			if (full === "team-alpha") {
				revision.mockResolvedValueOnce({
					...current,
					inTrash: false,
					parentDataSourceId,
					lastEditedTime: "2026-01-02T00:00:00Z",
					properties: { ...current.properties, "Project Key": rich("other") },
				});
				query.mockResolvedValueOnce({
					results: [capped, other],
					has_more: false,
				});
				await expect(run()).rejects.toThrow(/changed during/);
				await expect(readFile(output)).rejects.toMatchObject({
					code: "ENOENT",
				});
				hydrate.mockResolvedValueOnce(parts);
			}
			if (full === "team-alpha-long") {
				const file = (url: string) => ({
					type: "files",
					files: [{ type: "file", name: "file", file: { url } }],
				});
				current.properties = { ...capped.properties };
				Object.assign(capped.properties, { "Local Path": file("old") });
				Object.assign(current.properties, { "Local Path": file("new") });
				const previous = await readFile(output);
				revision.mockResolvedValueOnce(structuredClone(current));
				query.mockResolvedValueOnce({
					results: [capped, other],
					has_more: false,
				});
				await expect(run()).rejects.toThrow(/changed during/);
				expect(await readFile(output)).toEqual(previous);
				hydrate.mockResolvedValueOnce(parts);
				Object.assign(current.properties, { "Local Path": file("old") });
				const count = (number: number) => ({
					id: "count",
					type: "rollup",
					rollup: { function: "count", type: "number", number },
				});
				Object.assign(capped.properties, {
					"Build Sessions": sessions(1),
					"Build Session Count": count(1),
				});
				Object.assign(current.properties, {
					"Build Sessions": sessions(1),
					"Build Session Count": count(1),
				});
				revision.mockResolvedValueOnce(current).mockResolvedValueOnce({
					...current,
					properties: {
						...current.properties,
						"Build Session Count": count(2),
					},
				});
				for (let i = 0; i < 2; i++)
					query.mockResolvedValueOnce({
						results: [capped, other],
						has_more: false,
					});
				hydrate.mockResolvedValueOnce(parts);
				await expect(run()).rejects.toThrow(/changed during title hydration/);
				expect(await readFile(output)).toEqual(previous);
				revision.mockResolvedValueOnce({
					...current,
					properties: {
						...current.properties,
						"Build Session Count": {
							id: "count",
							type: "rollup",
							rollup: { type: "incomplete" },
						},
					},
				});
				query.mockResolvedValueOnce({
					results: [capped, other],
					has_more: false,
				});
				hydrate.mockResolvedValueOnce(parts);
				await expect(run()).rejects.toThrow(/Unverified snapshot count/);
				expect(await readFile(output)).toEqual(previous);
				hydrate.mockResolvedValueOnce(parts);
			}
			revision.mockResolvedValueOnce(current).mockResolvedValueOnce(current);
			hydrate.mockResolvedValueOnce(parts);
			query.mockResolvedValueOnce({
				results: [capped, other],
				has_more: false,
			});
			query.mockResolvedValueOnce({
				results: [capped, other],
				has_more: false,
			});
			await run();
			const data = JSON.parse(await readFile(output, "utf8"));
			expect(data.project_count).toBe(2);
			if (full === "team-alpha-long")
				expect(
					data.projects.every(
						(row: { attention_authority: { state: string | null } }) =>
							row.attention_authority.state === null,
					),
				).toBe(true);
			expect(data.projects.map((r: { title: string }) => r.title)).toEqual([
				full,
				"other",
			]);
		}
		const before = await readFile(output, "utf8");
		const literal = Array.from({ length: 26 }, (_, i) => ({
			type: "text",
			plain_text: i === 25 ? "-production" : "a",
		}));
		const mismatch = page(5, "", {
			Name: { id: "title", type: "title", title: literal },
		});
		query.mockResolvedValueOnce({ results: [mismatch], has_more: false });
		revision.mockResolvedValueOnce({
			id: mismatch.id,
			properties: mismatch.properties,
			inTrash: false,
			parentDataSourceId,
			lastEditedTime: mismatch.last_edited_time,
		});
		hydrate.mockResolvedValueOnce([
			...literal.slice(0, 25),
			{ type: "text", plain_text: "-sandbox" },
		]);
		await expect(run()).rejects.toThrow(/Inconsistent project title/);
		expect(await readFile(output, "utf8")).toBe(before);
		const long = page(6, "", {
			Name: {
				type: "title",
				id: "title",
				title: [{ plain_text: "team-" }],
				has_more: true,
			},
			"Project Key": rich("team-alpha"),
		});
		query.mockResolvedValueOnce({ results: [long, other], has_more: false });
		hydrate.mockResolvedValueOnce([{ plain_text: "team-" }]);
		revision.mockResolvedValueOnce({
			id: long.id,
			inTrash: false,
			parentDataSourceId,
			lastEditedTime: long.last_edited_time,
			properties: long.properties,
		});
		await expect(run()).rejects.toThrow(/Incomplete project title/);
		expect(await readFile(output, "utf8")).toBe(before);
		for (const sibling of [
			other,
			page(2, "other", { "Project Key": rich("team-alpha") }),
		]) {
			query.mockResolvedValueOnce({
				results: [long, sibling],
				has_more: false,
			});
			hydrate.mockResolvedValueOnce([
				{ plain_text: "team-" },
				{ plain_text: "alpha" },
			]);
			revision.mockResolvedValueOnce({
				id: long.id,
				inTrash: false,
				parentDataSourceId,
				lastEditedTime: long.last_edited_time,
				properties: long.properties,
			});
		}
		await expect(run()).rejects.toThrow(/inventory changed/);
		expect(await readFile(output, "utf8")).toBe(before);
		for (const key of [
			{ ...rich(" team-"), has_more: true },
			{
				id: "key",
				type: "rollup",
				rollup: { type: "incomplete", incomplete: {} },
			},
		]) {
			const stale = page(3, "Old", { "Project Key": key });
			for (const results of [
				[a, stale, other],
				[stale, a, other],
			]) {
				query.mockResolvedValueOnce({ results, has_more: false });
				await run();
				const data = JSON.parse(await readFile(output, "utf8"));
				expect(data.project_count).toBe(3);
				expect(
					data.projects.map(
						(r: { attention_authority: { state: string | null } }) =>
							r.attention_authority.state,
					),
				).toEqual([null, null, key.type === "rollup" ? null : "parked"]);
			}
		}
		for (const revision of ["invalid", "2026-01-01T01:00:00+02:00"]) {
			query.mockResolvedValueOnce({
				results: [{ ...a, last_edited_time: revision }, other],
				has_more: false,
			});
			await run();
			const data = JSON.parse(await readFile(output, "utf8"));
			expect(data.projects[0].source_last_edited_at).toBe(
				revision === "invalid" ? null : revision,
			);
			expect(data.source.watermark).toBe(other.last_edited_time);
		}
		const earlier = { ...a, last_edited_time: "2026-01-01T00:00:00.000001Z" };
		const later = { ...other, last_edited_time: "2026-01-01T00:00:00.000002Z" };
		for (const results of [
			[earlier, later],
			[later, earlier],
		]) {
			query.mockResolvedValueOnce({ results, has_more: false });
			await run();
			expect(JSON.parse(await readFile(output, "utf8")).source.watermark).toBe(
				later.last_edited_time,
			);
		}
		const prior = await readFile(output);
		const stateRow = (name: string) => ({
			...a,
			last_edited_time: undefined,
			properties: {
				...a.properties,
				"Current State": { id: "state", type: "select", select: { name } },
			},
		});
		query
			.mockResolvedValueOnce({
				results: [stateRow("Paused")],
				has_more: true,
				next_cursor: "more",
			})
			.mockResolvedValueOnce({ results: [other], has_more: false })
			.mockResolvedValueOnce({
				results: [other, stateRow("Active")],
				has_more: false,
			});
		await expect(run()).rejects.toThrow(/changed during pagination/);
		expect(await readFile(output)).toEqual(prior);
		for (const next of [
			{ ...a, last_edited_time: "other invalid" },
			(({ last_edited_time: _, ...row }) => row)(a),
		]) {
			query
				.mockResolvedValueOnce({
					results: [{ ...a, last_edited_time: "invalid" }],
					has_more: true,
					next_cursor: "more",
				})
				.mockResolvedValueOnce({ results: [other], has_more: false })
				.mockResolvedValueOnce({ results: [other, next], has_more: false });
			await expect(run()).rejects.toThrow(/changed during pagination/);
			expect(await readFile(output)).toEqual(prior);
		}
		const counted = (rollup: unknown) => ({
			...a,
			properties: {
				...a.properties,
				"Build Sessions": sessions((rollup as { number?: number }).number ?? 0),
				"Build Session Count": { id: "count", type: "rollup", rollup },
			},
		});
		for (const rollup of [
			{ function: "sum", type: "number", number: 1 },
			{ type: "incomplete" },
			{ type: "unsupported" },
			{ type: "number", number: null },
			{ type: "number", number: -1 },
		]) {
			query
				.mockResolvedValueOnce({
					results: [counted({ function: "count", type: "number", number: 0 })],
					has_more: true,
					next_cursor: "next",
				})
				.mockResolvedValueOnce({ results: [other], has_more: false })
				.mockResolvedValueOnce({
					results: [counted(rollup), other],
					has_more: false,
				});
			await expect(run()).rejects.toThrow(/Unverified snapshot count/);
			expect(await readFile(output)).toEqual(prior);
		}
		for (const props of [
			{
				"Biggest Blocker": {
					id: "block",
					type: "rich_text",
					has_more: true,
					rich_text: [{ plain_text: "prefix" }],
				},
			},
			{
				"Build Session Count": {
					id: "changed",
					type: "rollup",
					rollup: { function: "count", type: "number", number: 0 },
				},
			},
			{ "Current State": { id: "changed", type: "select", select: null } },
			{ "Needs Review": { id: "new", type: "checkbox", checkbox: "false" } },
		]) {
			query.mockResolvedValueOnce({
				results: [page(1, "team-alpha", props)],
				has_more: false,
			});
			await expect(run()).rejects.toThrow(/Unverified snapshot/);
			expect(await readFile(output)).toEqual(prior);
		}
		query.mockResolvedValueOnce({
			results: [counted({ type: "number", number: 7, function: "count" })],
			has_more: false,
		});
		await run();
		const nonzero = await readFile(output);
		expect(JSON.parse(nonzero.toString()).projects[0].build_session_count).toBe(
			7,
		);
		const calls = query.mock.calls.length;
		schemaDrift.omit = true;
		try {
			await expect(run()).rejects.toThrow(/Missing snapshot column/);
		} finally {
			schemaDrift.omit = false;
		}
		expect(query).toHaveBeenCalledTimes(calls);
		expect(await readFile(output)).toEqual(nonzero);
		const many = counted({ type: "number", number: 25, function: "count" });
		many.properties["Build Sessions"] = sessions(25, true);
		for (let i = 0; i < 2; i++) {
			query.mockResolvedValueOnce({ results: [many], has_more: false });
			aggregate.mockResolvedValueOnce(37);
			getSessions.mockResolvedValueOnce(sessions(37).relation.map((r) => r.id));
			revision.mockResolvedValueOnce({
				id: many.id,
				parentDataSourceId,
				inTrash: false,
				lastEditedTime: many.last_edited_time,
				properties: many.properties,
			});
		}
		await run();
		expect(
			JSON.parse(await readFile(output, "utf8")).projects[0]
				.build_session_count,
		).toBe(37);
		expect(aggregate).toHaveBeenCalledWith(many.id, "count");
		const partial = counted({
			type: "incomplete",
			function: "count",
			incomplete: {},
		});
		partial.properties["Build Sessions"] = sessions(25, true);
		const { PageIdentityReader } = await vi.importActual<
			typeof import("../src/notion/direct-notion-client.js")
		>("../src/notion/direct-notion-client.js");
		function fromEndpoint(first: number, final: number | null) {
			const item = (n: number | null) => ({
				id: "count",
				type: "rollup",
				rollup:
					n === null
						? { function: "count", type: "incomplete", incomplete: {} }
						: { function: "count", type: "number", number: n },
			});
			const requestJson = vi
				.fn()
				.mockResolvedValueOnce({
					results: [],
					has_more: true,
					next_cursor: "next",
					property_item: item(first),
				})
				.mockResolvedValueOnce({
					results: [],
					has_more: false,
					property_item: item(final),
				});
			query.mockResolvedValueOnce({ results: [partial], has_more: false });
			aggregate.mockImplementationOnce(() =>
				new PageIdentityReader({ requestJson }).retrieveRollupCount(
					partial.id,
					"count",
				),
			);
		}
		for (let i = 0; i < 2; i++) {
			fromEndpoint(25, 39);
			getSessions.mockResolvedValueOnce(sessions(39).relation.map((r) => r.id));
			revision.mockResolvedValueOnce({
				id: partial.id,
				parentDataSourceId,
				inTrash: false,
				lastEditedTime: partial.last_edited_time,
				properties: partial.properties,
			});
		}
		await run();
		const previousCount = await readFile(output);
		expect(
			JSON.parse(previousCount.toString()).projects[0].build_session_count,
		).toBe(39);
		fromEndpoint(25, null);
		await expect(run()).rejects.toThrow(/Incomplete final count/);
		expect(await readFile(output)).toEqual(previousCount);
		fromEndpoint(50, 37);
		await expect(run()).rejects.toThrow(/Decreasing rollup count/);
		expect(await readFile(output)).toEqual(previousCount);
		query.mockResolvedValueOnce({ results: [many], has_more: false });
		aggregate.mockResolvedValueOnce(40);
		getSessions.mockResolvedValueOnce(sessions(26).relation.map((r) => r.id));
		await expect(run()).rejects.toThrow(/relation contradicts count/);
		expect(await readFile(output)).toEqual(previousCount);
		for (const marker of ["incomplete", "unsupported"]) {
			for (const where of ["descriptor", "member", "relation", "page"]) {
				const flag = { [marker]: {} };
				const descriptor = { id: "sessions", type: "relation" };
				const requestJson = vi.fn().mockResolvedValue({
					...(where === "page" ? flag : {}),
					has_more: false,
					property_item: {
						...descriptor,
						...(where === "descriptor" ? flag : {}),
					},
					results: sessions(37).relation.map(({ id }, i) => ({
						...descriptor,
						...(where === "member" && !i ? flag : {}),
						relation: { id, ...(where === "relation" && !i ? flag : {}) },
					})),
				});
				query.mockResolvedValueOnce({ results: [many], has_more: false });
				aggregate.mockResolvedValueOnce(37);
				getSessions.mockImplementationOnce(() =>
					new PageIdentityReader({ requestJson }).retrieveSessionIds(
						many.id,
						"sessions",
					),
				);
				await expect(run()).rejects.toThrow(/session relation/);
				expect(await readFile(output)).toEqual(previousCount);
			}
		}
		for (const key of ["incomplete", "unsupported"]) {
			const marker = { [key]: {} };
			for (const flags of [
				marker,
				{ request_status: { type: "complete", ...marker } },
			]) {
				query.mockResolvedValueOnce({ results: [], has_more: false, ...flags });
				await expect(run()).rejects.toThrow(/Incomplete project inventory/);
				expect(await readFile(output)).toEqual(previousCount);
			}
			for (const target of ["response", "descriptor", "status"]) {
				const fragments = ["prefix", "suffix"].map((plain_text) => ({
					plain_text,
					type: "text",
					text: { content: plain_text },
				}));
				const markedBlocker = page(1, "team-alpha", {
					"Biggest Blocker": {
						id: "block",
						type: "rich_text",
						has_more: true,
						rich_text: fragments.slice(0, 1),
					},
				});
				query.mockResolvedValueOnce({
					results: [markedBlocker],
					has_more: false,
				});
				const requestJson = vi.fn().mockResolvedValue({
					...(target === "response" ? marker : {}),
					has_more: false,
					request_status: {
						type: "complete",
						...(target === "status" ? marker : {}),
					},
					property_item: {
						id: "block",
						type: "rich_text",
						...(target === "descriptor" ? marker : {}),
					},
					results: fragments.map((rich_text) => ({
						id: "block",
						type: "rich_text",
						rich_text,
					})),
				});
				hydrateBlocker.mockImplementationOnce(() =>
					new PageIdentityReader({ requestJson }).retrieveRichTextIdentity(
						markedBlocker.id,
						"block",
					),
				);
				await expect(run()).rejects.toThrow(/Incomplete project/);
				expect(await readFile(output)).toEqual(previousCount);
			}
		}
		const actual = await vi.importActual<
			typeof import("../src/notion/direct-notion-client.js")
		>("../src/notion/direct-notion-client.js");
		for (const key of ["incomplete", "unsupported"]) {
			for (const nested of [false, true]) {
				schemaInput.mockImplementationOnce((schema) => {
					const prop = schema.properties["Build Session Count"];
					(nested ? prop.rollup : prop)[key] = {};
					const client = Object.create(actual.DirectNotionClient.prototype);
					Object.assign(client, {
						http: { requestJson: vi.fn().mockResolvedValue(schema) },
					});
					return client.retrieveDataSource(schema.id);
				});
				await expect(run()).rejects.toThrow(/snapshot column|count relation/);
				expect(await readFile(output)).toEqual(previousCount);
			}
			for (const prop of [
				{
					"Current State": {
						id: "state",
						type: "select",
						select: { name: "Paused", [key]: {} },
					},
				},
				{
					"Last Active": {
						id: "field-6",
						type: "date",
						date: { start: "2026-07-12", [key]: {} },
					},
				},
			]) {
				query.mockResolvedValueOnce({
					results: [page(1, "team-alpha", prop)],
					has_more: false,
				});
				await expect(run()).rejects.toThrow(/snapshot field/);
				expect(await readFile(output)).toEqual(previousCount);
			}
		}
		const short = counted({ type: "number", number: 2, function: "count" });
		short.properties["Build Sessions"] = sessions(1, true);
		query.mockResolvedValueOnce({ results: [short], has_more: false });
		const callsBeforeShort = aggregate.mock.calls.length;
		aggregate.mockResolvedValue(2);
		await expect(run()).rejects.toThrow(/count relation/);
		expect(aggregate).toHaveBeenCalledTimes(callsBeforeShort);
		expect(await readFile(output)).toEqual(previousCount);
		aggregate.mockReset();
		const overstated = counted({
			type: "number",
			number: 50,
			function: "count",
		});
		overstated.properties["Build Sessions"] = sessions(25, true);
		query.mockResolvedValueOnce({ results: [overstated], has_more: false });
		aggregate.mockResolvedValueOnce(37);
		await expect(run()).rejects.toThrow(/Contradictory snapshot count/);
		expect(await readFile(output)).toEqual(previousCount);
		schemaDrift.relation = "other";
		try {
			await expect(run()).rejects.toThrow(/count relation/);
		} finally {
			schemaDrift.relation = "sessions";
		}
		expect(await readFile(output)).toEqual(previousCount);
		for (const [relation, total] of [
			[sessions(2), 7],
			[sessions(25, true), 25],
			[sessions(25, true), 3],
		] as const) {
			const wrong = counted({
				type: "number",
				number: total,
				function: "count",
			});
			wrong.properties["Build Sessions"] = relation;
			query.mockResolvedValueOnce({ results: [wrong], has_more: false });
			aggregate.mockResolvedValueOnce(total);
			await expect(run()).rejects.toThrow(/Contradictory snapshot count/);
			expect(await readFile(output)).toEqual(previousCount);
		}
		const empty = page(1, "team-alpha", {
			"Biggest Blocker": {
				type: "rich_text",
				id: "block",
				has_more: true,
				rich_text: [],
			},
		});
		query.mockResolvedValueOnce({ results: [empty], has_more: false });
		hydrateBlocker.mockResolvedValueOnce([]);
		await expect(run()).rejects.toThrow(/blocker length/);
		expect(await readFile(output)).toEqual(previousCount);
		const mentions = Array.from({ length: 25 }, () => ({
			type: "mention",
			plain_text: "A",
			mention: { type: "page", page: { id: "1".repeat(32) } },
		}));
		const cappedBlock = page(1, "team-alpha", {
			"Biggest Blocker": {
				type: "rich_text",
				id: "block",
				rich_text: mentions,
			},
		});
		const refreshedBlock = {
			id: cappedBlock.id,
			parentDataSourceId,
			inTrash: false,
			lastEditedTime: cappedBlock.last_edited_time,
			properties: cappedBlock.properties,
		};
		for (let i = 0; i < 2; i++) {
			query.mockResolvedValueOnce({ results: [cappedBlock], has_more: false });
			hydrateBlocker.mockResolvedValueOnce(mentions);
			revision.mockResolvedValueOnce(refreshedBlock);
		}
		await run();
		const stableBlocker = await readFile(output);
		expect(
			JSON.parse(stableBlocker.toString()).projects[0].biggest_blocker,
		).toBe("A".repeat(25));
		query.mockResolvedValueOnce({ results: [cappedBlock], has_more: false });
		hydrateBlocker.mockResolvedValueOnce(mentions);
		revision.mockResolvedValueOnce({
			...refreshedBlock,
			lastEditedTime: "2026-01-02T00:00:00Z",
		});
		await expect(run()).rejects.toThrow(/changed during/);
		expect(await readFile(output)).toEqual(stableBlocker);
		const redacted = [
			...mentions,
			{ type: "mention", plain_text: "Untitled", mention: { type: "page" } },
		];
		const previewBlock = page(1, "team-alpha", {
			"Biggest Blocker": {
				type: "rich_text",
				id: "block",
				rich_text: redacted,
			},
		});
		query.mockResolvedValueOnce({ results: [previewBlock], has_more: false });
		hydrateBlocker.mockResolvedValueOnce(redacted);
		await expect(run()).rejects.toThrow(
			/Unverified snapshot blocker reference/,
		);
		expect(await readFile(output)).toEqual(stableBlocker);
		for (let i = 0; i < 2; i++) {
			query.mockResolvedValueOnce({ results: [previewBlock], has_more: false });
			hydrateBlocker.mockResolvedValueOnce([...mentions, mentions[0]]);
			revision.mockResolvedValueOnce({
				...refreshedBlock,
				properties: previewBlock.properties,
			});
		}
		await run();
		expect(
			JSON.parse(await readFile(output, "utf8")).projects[0].biggest_blocker,
		).toBe("A".repeat(26));
		const iconBlock = (id: string, url: string) =>
			page(1, "team-alpha", {
				"Biggest Blocker": {
					type: "rich_text",
					id: "block",
					rich_text: [
						{
							type: "mention",
							plain_text: "Icon",
							mention: {
								type: "custom_emoji",
								custom_emoji: { id: id.repeat(32), url },
							},
						},
					],
				},
			});
		for (const id of ["1", "2"]) {
			query
				.mockResolvedValueOnce({
					results: [iconBlock("1", "old")],
					has_more: true,
					next_cursor: "next",
				})
				.mockResolvedValueOnce({ results: [other], has_more: false })
				.mockResolvedValueOnce({
					results: [other, iconBlock(id, "new")],
					has_more: false,
				});
			if (id === "1") await run();
			else await expect(run()).rejects.toThrow(/changed during pagination/);
		}
		const auxiliary = page(
			1,
			"team-alpha",
			Object.fromEntries(
				[
					"Related Research Count",
					"Supporting Skills Count",
					"Linked Tool Count",
				].map((name, i) => [
					name,
					{
						id: "aux" + i,
						type: "rollup",
						rollup: { type: "incomplete", function: "count", incomplete: {} },
					},
				]),
			),
		);
		query.mockResolvedValueOnce({ results: [auxiliary], has_more: false });
		await run();
		expect(JSON.parse(await readFile(output, "utf8")).project_count).toBe(1);
		const changedAuxiliary = page(1, "team-alpha", {
			"Related Research Count": {
				id: "aux0",
				type: "rollup",
				rollup: { function: "count", type: "number", number: 31 },
			},
		});
		for (const changed of [
			changedAuxiliary,
			{
				...changedAuxiliary,
				properties: {
					...changedAuxiliary.properties,
					"Build Sessions": sessions(1),
					"Build Session Count": {
						id: "count",
						type: "rollup",
						rollup: { function: "count", type: "number", number: 1 },
					},
				},
			},
		]) {
			query
				.mockResolvedValueOnce({
					results: [auxiliary],
					has_more: true,
					next_cursor: "again",
				})
				.mockResolvedValueOnce({ results: [other], has_more: false })
				.mockResolvedValueOnce({ results: [changed, other], has_more: false });
			if (changed === changedAuxiliary) await run();
			else {
				const bytes = await readFile(output);
				await expect(run()).rejects.toThrow(/changed during pagination/);
				expect(await readFile(output)).toEqual(bytes);
			}
		}
		const zoned = (time_zone: string) =>
			page(1, "team-alpha", {
				"Last Active": {
					id: "field-6",
					type: "date",
					date: { start: "2026-07-12T23:30:00", end: null, time_zone },
				},
			});
		query.mockResolvedValueOnce({
			results: [zoned("America/Los_Angeles")],
			has_more: false,
		});
		await run();
		const dated = await readFile(output);
		expect(JSON.parse(dated.toString()).projects[0].last_active).toBe(
			"2026-07-12",
		);
		query.mockResolvedValueOnce({
			results: [zoned("No/Such_Zone")],
			has_more: false,
		});
		await expect(run()).rejects.toThrow(/snapshot field/);
		expect(await readFile(output)).toEqual(dated);
		const undated = { ...a, last_edited_time: undefined };
		for (const results of [[undated], [undated, other]]) {
			query.mockResolvedValueOnce({ results, has_more: false });
			await run();
			const data = JSON.parse(await readFile(output, "utf8"));
			expect(data.project_count).toBe(results.length);
			expect(data.projects[0].source_last_edited_at).toBeNull();
			expect(data.source.watermark).toBe(
				results.length === 1 ? null : other.last_edited_time,
			);
		}
		const { fetchProjectInventory } =
			await import("../src/notion/local-portfolio-control-tower-live.js");
		const { loadLocalPortfolioControlTowerConfig } =
			await import("../src/notion/local-portfolio-control-tower.js");
		const config = await loadLocalPortfolioControlTowerConfig(
			"./config/local-portfolio-control-tower.json",
		);
		const { DirectNotionClient } =
			await import("../src/notion/direct-notion-client.js");
		const client = new DirectNotionClient("fixture");
		const schema = await client.retrieveDataSource(parentDataSourceId);
		for (const results of [[], [a]]) {
			query.mockResolvedValueOnce({ results, has_more: false });
			const pages = await fetchProjectInventory(
				client,
				parentDataSourceId,
				"Name",
				schema,
				true,
				"snapshot",
			);
			const build = (dataSourceId: string, generatedAt?: string) =>
				buildProjectSnapshot({
					generatedAt,
					pages,
					dataSourceId,
					today: "2026-01-01",
					config,
				});
			const first = build(parentDataSourceId);
			const again = build(parentDataSourceId, "2099-01-01T00:00:00Z");
			expect(again.generated_at).not.toBe(first.generated_at);
			expect(again.live_read_receipt.observed_at).toBe(
				first.live_read_receipt.observed_at,
			);
			expect(build(parentDataSourceId).project_count).toBe(results.length);
			expect(() => build("9".repeat(32))).toThrow(/requested source/);
			if (pages.length) {
				pages.pop();
				expect(() => build(parentDataSourceId)).toThrow(/unchanged inventory/);
			}
		}
		const left = page(5, "Twin", { "Local Path": rich("left", "path") });
		const right = page(6, "Twin", { "Local Path": rich("right", "path") });
		const missing = { ...a, id: undefined };
		query.mockResolvedValueOnce({ results: [missing], has_more: false });
		await expect(
			fetchProjectInventory(client, parentDataSourceId, "Name", schema, true),
		).rejects.toThrow(/Missing project page id/);
		for (const results of [
			[missing, left, right],
			[right, left, missing],
		]) {
			query.mockResolvedValueOnce({ results, has_more: false });
			await run();
			const data = JSON.parse(await readFile(output, "utf8"));
			expect(
				data.projects.map(
					(p: {
						page_id: string | null;
						attention_authority: { state: string | null };
					}) => [
						p.page_id?.replaceAll("-", "") ?? null,
						p.attention_authority.state,
					],
				),
			).toEqual(
				results.map((p) => [
					p.id ?? null,
					p === missing ? null : p === left ? "parked" : "active-product",
				]),
			);
		}
		query.mockResolvedValueOnce({
			results: [missing, a, other],
			has_more: false,
		});
		await run();
		const disputed = JSON.parse(await readFile(output, "utf8"));
		expect(
			disputed.projects.map(
				(p: { attention_authority: { state: string | null } }) =>
					p.attention_authority.state,
			),
		).toEqual([null, null, "parked"]);
		const fragments = Array.from({ length: 26 }, (_, i) => ({
			type: "mention",
			mention:
				i === 25
					? { type: "user" }
					: { type: "user", user: { id: "4".repeat(32) } },
			plain_text: i === 0 ? "team-" : i === 25 ? "Anonymous" : "",
		}));
		for (const variation of [
			{ id: undefined },
			{ last_edited_time: undefined },
			{ id: undefined, last_edited_time: undefined },
		]) {
			const capped = {
				...page(7, "", {
					Name: {
						type: "title",
						id: "title",
						title: fragments,
						has_more: true,
					},
				}),
				...variation,
			};
			query.mockResolvedValueOnce({
				results: [capped, a, other],
				has_more: false,
			});
			await run();
			const snapshot = JSON.parse(await readFile(output, "utf8"));
			expect(snapshot.source.watermark).toBe(other.last_edited_time);
			expect(snapshot.projects[0].source_last_edited_at).toBe(
				capped.last_edited_time ?? null,
			);
			expect(
				snapshot.projects.map(
					(p: { attention_authority: { state: string | null } }) =>
						p.attention_authority.state,
				),
			).toEqual([null, null, "parked"]);
		}
		const preview = {
			...page(8, "", {
				Name: {
					type: "title",
					id: "title",
					has_more: true,
					title: [{ plain_text: "team-alpha" }],
				},
			}),
			last_edited_time: undefined,
		};
		query.mockResolvedValueOnce({
			results: [preview, a, other],
			has_more: false,
		});
		await run();
		const previewData = JSON.parse(await readFile(output, "utf8"));
		expect(previewData.projects[0]).toMatchObject({
			title: "team-alpha",
			page_id: null,
			title_complete: false,
		});
		expect(previewData.projects[1]).toMatchObject({
			title: "team-alpha",
			title_complete: true,
		});
		expect(previewData.projects[1].page_id.replaceAll("-", "")).toBe(a.id);
		const moved = { ...other, id: undefined };
		for (const [index, second] of [
			[other, moved, missing, missing],
			[other, moved, moved, missing],
			[other, moved, missing],
		].entries()) {
			query
				.mockResolvedValueOnce({
					results: [missing, moved],
					has_more: true,
					next_cursor: "second",
				})
				.mockResolvedValueOnce({ results: [missing, other], has_more: false })
				.mockResolvedValueOnce({ results: second, has_more: false });
			if (index === 0) {
				await run();
				expect(JSON.parse(await readFile(output, "utf8")).project_count).toBe(
					4,
				);
			} else await expect(run()).rejects.toThrow(/changed during pagination/);
		}
		const anonymous = (name: string) => ({
			...page(1, "Same", {
				"Current State": { id: "state", type: "select", select: { name } },
			}),
			id: undefined,
			last_edited_time: undefined,
		});
		const paused = anonymous("Paused"),
			active = anonymous("Active Build");
		for (const end of [paused, active]) {
			query
				.mockResolvedValueOnce({
					results: [paused],
					has_more: true,
					next_cursor: "second",
				})
				.mockResolvedValueOnce({ results: [active], has_more: false })
				.mockResolvedValueOnce({
					results: [active],
					has_more: true,
					next_cursor: "second",
				})
				.mockResolvedValueOnce({ results: [end], has_more: false });
			if (end === paused) {
				await run();
				const data = JSON.parse(await readFile(output, "utf8"));
				expect(
					data.projects.map((p: { current_state: string }) => p.current_state),
				).toEqual(["Active Build", "Paused"]);
			} else {
				const before = await readFile(output);
				await expect(run()).rejects.toThrow(/changed during pagination/);
				expect(await readFile(output)).toEqual(before);
			}
		}
	} finally {
		log.mockRestore();
		vi.unstubAllEnvs();
		await rm(root, { recursive: true, force: true });
	}
});
