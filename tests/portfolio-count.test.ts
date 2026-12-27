import { DirectNotionClient } from "../src/notion/direct-notion-client.js";
import { expect, test, vi } from "vitest";
test("count aggregates follow cursors and reject unfinished or mismatched responses", async () => {
	const requestJson = vi.fn();
	const client = Object.create(
		DirectNotionClient.prototype,
	) as DirectNotionClient;
	Object.assign(client, { http: { requestJson } });
	const read = () => client.retrieveRollupCount("page", "count");
	const base = { type: "rollup", id: "count" };
	const more = {
		results: [],
		has_more: true,
		next_cursor: "step",
		property_item: {
			...base,
			rollup: { function: "count", type: "incomplete", incomplete: {} },
		},
	};
	const done = {
		results: [],
		has_more: false,
		property_item: {
			...base,
			rollup: { function: "count", type: "number", number: 37 },
		},
	};
	requestJson.mockResolvedValueOnce(more).mockResolvedValueOnce(done);
	expect(await read()).toBe(37);
	expect(requestJson.mock.calls[1]![0]).toContain(
		"/pages/page/properties/count?page_size=100&start_cursor=step",
	);
	requestJson
		.mockReset()
		.mockResolvedValueOnce({
			...more,
			property_item: {
				...base,
				rollup: { function: "count", type: "number", number: 25 },
			},
		})
		.mockResolvedValueOnce(done);
	expect(await read()).toBe(37);
	expect(requestJson).toHaveBeenCalledTimes(2);
	requestJson.mockReset().mockResolvedValue(more);
	await expect(read()).rejects.toThrow(/pagination/);
	expect(requestJson).toHaveBeenCalledTimes(2);
	for (const bad of [
		{
			...done,
			property_item: {
				...done.property_item,
				rollup: {
					...done.property_item.rollup,
					request_status: { type: "incomplete" },
				},
			},
		},
		{ ...done, property_item: { ...done.property_item, id: "other" } },
		{ ...done, property_item: more.property_item },
		{
			...done,
			property_item: {
				...base,
				rollup: { ...done.property_item.rollup, function: "sum" },
			},
		},
		{ ...done, next_cursor: "stale" },
		{
			...more,
			property_item: {
				...more.property_item,
				next_url: "https://example.invalid/?start_cursor=different",
			},
		},
	]) {
		requestJson.mockReset().mockResolvedValue(bad);
		await expect(read()).rejects.toThrow(/count|rollup/);
		expect(requestJson).toHaveBeenCalledTimes(1);
	}
});

test("schema preserves count ownership and pagination never discards a higher total", async () => {
	const requestJson = vi.fn();
	const client = Object.create(
		DirectNotionClient.prototype,
	) as DirectNotionClient;
	Object.assign(client, { http: { requestJson } });
	const rollup = { relation_property_id: "sessions", function: "count" };
	const id = "2".repeat(32);
	requestJson.mockResolvedValueOnce({
		id,
		properties: {
			Name: { type: "title", id: "title" },
			Count: { type: "rollup", id: "count", rollup },
		},
	});
	expect(
		(await client.retrieveDataSource(id)).properties["Count"]?.rollup,
	).toEqual(rollup);
	function response(number: number, next: string | null) {
		return {
			results: [],
			has_more: !!next,
			next_cursor: next,
			property_item: {
				id: "count",
				type: "rollup",
				rollup: { function: "count", type: "number", number },
			},
		};
	}
	for (const next of [null, "another"]) {
		requestJson
			.mockReset()
			.mockResolvedValueOnce(response(50, "more"))
			.mockResolvedValueOnce(response(37, next));
		await expect(client.retrieveRollupCount(id, "count")).rejects.toThrow(
			/Decreasing rollup count/,
		);
		expect(requestJson).toHaveBeenCalledTimes(2);
	}
});

test("session pages enforce membership and complete pagination", async () => {
	const requestJson = vi.fn();
	const client = Object.create(
		DirectNotionClient.prototype,
	) as DirectNotionClient;
	Object.assign(client, { http: { requestJson } });
	const read = () => client.retrieveSessionIds("page", "sessions");
	const prop = { type: "relation", id: "sessions" };
	for (const bad of [
		{
			property_item: { ...prop, relation: { id: "1".repeat(32) } },
			results: [],
		},
		{
			property_item: prop,
			results: [
				{
					...prop,
					next_url:
						"https://api.notion.com/v1/pages/page/properties/sessions?start_cursor=x",
					relation: { id: "1".repeat(32) },
				},
			],
		},
	]) {
		requestJson.mockReset().mockResolvedValueOnce({ ...bad, has_more: false });
		await expect(read()).rejects.toThrow(/session/);
		expect(requestJson).toHaveBeenCalledTimes(1);
	}
	requestJson.mockReset();
	const page = (n: string, next: string | null) => ({
		property_item: prop,
		results: [{ ...prop, relation: { id: n.repeat(32) } }],
		has_more: !!next,
		next_cursor: next,
	});
	requestJson
		.mockResolvedValueOnce(page("2", "more"))
		.mockResolvedValueOnce(page("1", null));
	expect(await read()).toEqual(["1".repeat(32), "2".repeat(32)]);
	requestJson
		.mockReset()
		.mockResolvedValueOnce({ ...page("1", "more+&"), results: [] })
		.mockResolvedValueOnce(page("2", null));
	expect(await read()).toEqual(["2".repeat(32)]);
	expect(requestJson.mock.calls[1]![0]).toBe(
		"/pages/page/properties/sessions?page_size=100&start_cursor=more%2B%26",
	);
	for (const origin of [
		"https://example.invalid",
		"https://api.notion.com:8443",
	]) {
		requestJson.mockReset().mockResolvedValueOnce({
			...page("1", "more"),
			property_item: {
				...prop,
				next_url:
					origin + "/v1/pages/page/properties/sessions?start_cursor=more",
			},
		});
		await expect(read()).rejects.toThrow(/session continuation/);
		expect(requestJson).toHaveBeenCalledTimes(1);
	}
	for (const path of [
		"page/properties/other",
		"other/properties/sessions",
		"page/properties/sessions",
	]) {
		requestJson
			.mockReset()
			.mockResolvedValueOnce({
				...page("1", "more"),
				property_item: {
					...prop,
					next_url:
						"https://api.notion.com/v1/pages/" + path + "?start_cursor=more",
				},
			})
			.mockResolvedValueOnce(page("2", null));
		if (path === "page/properties/sessions")
			expect(await read()).toHaveLength(2);
		else {
			await expect(read()).rejects.toThrow(/session continuation/);
			expect(requestJson).toHaveBeenCalledTimes(1);
		}
	}
	for (const bad of [
		{
			...page("2", null),
			results: [{ ...prop, id: "other", relation: { id: "2".repeat(32) } }],
		},
		page("1", null),
		page("2", "more"),
		{ ...page("2", null), next_cursor: "bad" },
		{ ...page("2", null), property_item: { ...prop, id: "foreign" } },
	]) {
		requestJson
			.mockReset()
			.mockResolvedValueOnce(page("1", "more"))
			.mockResolvedValueOnce(bad);
		await expect(read()).rejects.toThrow(/session/);
	}
});

test("schema projection preserves nested warnings on required descriptors", async () => {
	const requestJson = vi.fn();
	const client = Object.create(
		DirectNotionClient.prototype,
	) as DirectNotionClient;
	Object.assign(client, { http: { requestJson } });
	const id = "3".repeat(32);
	for (const warning of [
		{ type: "incomplete" },
		{ type: "unsupported" },
		{ unsupported: {} },
		{ incomplete: {} },
		{ request_status: { type: "incomplete" } },
	]) {
		requestJson.mockResolvedValueOnce({
			id,
			properties: {
				Name: { type: "title", id: "title" },
				Sessions: { id: "sessions", type: "relation", relation: warning },
			},
		});
		expect(
			(await client.retrieveDataSource(id)).properties["Sessions"],
		).toMatchObject({ unsupported: true });
	}
});

test("property endpoint binds encoded identifiers and rejects conflicting aggregates", async () => {
	const { PageIdentityReader } =
		await import("../src/notion/direct-notion-client.js");
	const requestJson = vi.fn();
	const reader = new PageIdentityReader({ requestJson });
	const fragment = {
		type: "text",
		text: { content: "Session" },
		plain_text: "Session",
	};
	for (const result of [
		{ type: "rich_text", rich_text: fragment },
		{ type: "title", title: [] },
		{ type: "title", title: [fragment, fragment] },
		{ type: "title", title: fragment },
	]) {
		const item = { id: "count", type: "rollup" };
		requestJson
			.mockReset()
			.mockResolvedValueOnce({
				results: [{ id: "title", ...result }],
				has_more: true,
				next_cursor: "more",
				property_item: {
					...item,
					rollup: { function: "count", type: "incomplete", incomplete: {} },
				},
			})
			.mockResolvedValueOnce({
				results: [],
				has_more: false,
				property_item: {
					...item,
					rollup: { function: "count", type: "number", number: 26 },
				},
			});
		const read = reader.retrieveRollupCount("page", "count");
		if (result.title === fragment) await expect(read).resolves.toBe(26);
		else {
			await expect(read).rejects.toThrow(/rollup/);
			expect(requestJson).toHaveBeenCalledTimes(1);
		}
	}
	requestJson.mockReset();
	requestJson
		.mockResolvedValueOnce({
			results: [],
			has_more: true,
			next_cursor: "second",
			property_item: {
				id: "count",
				type: "rollup",
				rollup: { function: "count", type: "incomplete" },
			},
		})
		.mockResolvedValueOnce({
			results: [],
			has_more: false,
			property_item: {
				id: "count",
				type: "rollup",
				rollup: { function: "count", type: "number", number: 26 },
			},
		});
	await expect(reader.retrieveRollupCount("page", "count")).rejects.toThrow(
		/rollup/,
	);
	expect(requestJson).toHaveBeenCalledTimes(1);
	requestJson.mockReset();
	for (const [object, formula, ok] of [
		["property_item", { type: "number", number: 3 }, true],
		["list", { type: "number", number: 3 }, false],
		["property_item", { type: "number", number: 3, string: "three" }, false],
		["property_item", { type: "number", number: "three" }, false],
	] as const) {
		requestJson.mockResolvedValueOnce({
			results: [{ id: "amount", type: "formula", formula }],
			has_more: false,
			property_item: {
				object,
				id: "count",
				type: "rollup",
				rollup: { function: "count", type: "number", number: 26 },
			},
		});
		const result = reader.retrieveRollupCount("page", "count");
		if (ok) await expect(result).resolves.toBe(26);
		else await expect(result).rejects.toThrow(/rollup/);
	}
	for (const number of [3, null]) {
		requestJson.mockResolvedValueOnce({
			results: [{ id: "amount", type: "number", number }],
			has_more: false,
			property_item: {
				id: "count",
				type: "rollup",
				rollup: { function: "count", type: "number", number: 26 },
			},
		});
		await expect(reader.retrieveRollupCount("page", "count")).resolves.toBe(26);
	}
	requestJson
		.mockReset()
		.mockResolvedValueOnce({
			results: [],
			has_more: true,
			next_cursor: "next",
			property_item: {
				id: "count",
				type: "rollup",
				rollup: {
					function: "count",
					type: "incomplete",
					incomplete: { number: 3 },
				},
			},
		})
		.mockResolvedValueOnce({
			results: [],
			has_more: false,
			property_item: {
				id: "count",
				type: "rollup",
				rollup: { function: "count", type: "number", number: 26 },
			},
		});
	await expect(reader.retrieveRollupCount("page", "count")).rejects.toThrow(
		/rollup/,
	);
	expect(requestJson).toHaveBeenCalledTimes(1);
	requestJson.mockReset();
	for (const result of [
		{ type: "formula", formula: [] },
		{
			type: "formula",
			formula: [
				{ type: "number", number: 3 },
				{ type: "string", string: "x" },
			],
		},
		{ type: "number", number: { number: 3, string: "three" } },
		{ type: "number", number: [3] },
		{ type: "number", number: "3" },

		{
			type: "title",
			title: { type: "text", text: { content: "entry" }, plain_text: "entry" },
			rollup: { function: "count", type: "number", number: 3 },
		},
		{ type: "title" },
		{ type: "number", number: 3, title: null },
		{ type: "id", id: "a" },
		null,
	]) {
		requestJson.mockResolvedValueOnce({
			results: [result],
			has_more: false,
			property_item: {
				id: "count",
				type: "rollup",
				rollup: { function: "count", type: "number", number: 26 },
			},
		});
		await expect(reader.retrieveRollupCount("page", "count")).rejects.toThrow(
			/rollup/,
		);
	}
	for (const extra of [
		{ rollup: { type: "number", function: "count", number: 3 } },
		{ number: 3 },
		{},
	]) {
		requestJson.mockResolvedValueOnce({
			object: "list",
			type: "property_item",
			request_id: "request",
			next_cursor: null,
			results: [
				{
					object: "property_item",
					id: "title",
					type: "title",
					title: {
						type: "text",
						text: { content: "entry" },
						plain_text: "entry",
					},
				},
			],
			has_more: false,
			property_item: {
				id: "A%3AB",
				type: "rollup",
				rollup: { function: "count", type: "number", number: 26 },
			},
			...extra,
		});
		const read = reader.retrieveRollupCount("page", "A:B");
		if (Object.keys(extra).length) await expect(read).rejects.toThrow(/rollup/);
		else await expect(read).resolves.toBe(26);
	}
	for (const extra of [{ number: 3 }, { array: [] }, { relation: null }]) {
		requestJson.mockResolvedValueOnce({
			results: [],
			has_more: false,
			property_item: {
				id: "A%3AB",
				type: "rollup",
				rollup: { function: "count", type: "number", number: 26 },
				...extra,
			},
		});
		await expect(reader.retrieveRollupCount("page", "A:B")).rejects.toThrow(
			/rollup/,
		);
	}
	for (const extra of [{ array: [] }, { date: null }, { incomplete: {} }, {}]) {
		requestJson.mockResolvedValueOnce({
			results: [],
			has_more: false,
			property_item: {
				id: "A%3AB",
				type: "rollup",
				rollup: { function: "count", type: "number", number: 26, ...extra },
			},
		});
		const result = reader.retrieveRollupCount("page", "A:B");
		if (Object.keys(extra).length)
			await expect(result).rejects.toThrow(/rollup/);
		else await expect(result).resolves.toBe(26);
	}
});
test("canonical paths and target properties survive destination parsing", async () => {
	const requestJson = vi.fn().mockResolvedValueOnce({
		results: [],
		has_more: false,
		property_item: {
			id: "A%3AB",
			type: "rollup",
			rollup: { type: "number", function: "count", number: 26 },
		},
	});
	const client = Object.create(
		DirectNotionClient.prototype,
	) as DirectNotionClient;
	Object.assign(client, { http: { requestJson } });
	expect(await client.retrieveRollupCount("page", "A:B")).toBe(26);
	requestJson.mockResolvedValueOnce({
		results: [],
		has_more: false,
		property_item: {
			id: "A:B",
			type: "rollup",
			rollup: { type: "number", function: "count", number: 26 },
		},
	});
	expect(await client.retrieveRollupCount("page", "A%3AB")).toBe(26);
	for (const [path] of requestJson.mock.calls)
		expect(path).toBe("/pages/page/properties/A%3AB?page_size=100");
	for (const type of ["title", "rich_text"]) {
		const read = () =>
			type === "title"
				? client.retrieveFullTitle("page", "A%3AB")
				: client.retrieveRichTextIdentity("page", "A%3AB");
		for (const id of ["A%3AB", "A:B", "other"]) {
			requestJson.mockReset().mockResolvedValue({
				property_item: { id: "A:B", type },
				results: [
					{
						id,
						type,
						[type]: {
							type: "text",
							text: { content: "value" },
							plain_text: "value",
						},
					},
				],
				has_more: false,
			});
			if (id === "other") await expect(read()).rejects.toThrow(/fragment/);
			else await expect(read()).resolves.toHaveLength(1);
			expect(requestJson.mock.calls[0]![0]).toBe(
				"/pages/page/properties/A%3AB?page_size=100",
			);
		}
	}
	requestJson.mockReset();
	const id = "1".repeat(32);
	requestJson.mockResolvedValueOnce({
		id,
		properties: {
			Name: { id: "title", type: "title" },
			Sessions: { id: "a", type: "relation", relation: { data_source_id: id } },
			Count: {
				id: "b",
				type: "rollup",
				rollup: {
					relation_property_id: "a",
					rollup_property_id: "title",
					function: "count",
				},
			},
		},
	});
	const schemaSnapshot = await client.retrieveDataSource(id);
	const { DestinationSchema } = await import("../src/types.js");
	const destination = {
		alias: "fixture",
		sourceUrl: "https://example.invalid/",
		destinationType: "data_source",
		mode: "create_new_page",
	};
	const { properties } = DestinationSchema.parse({
		...destination,
		schemaSnapshot: JSON.parse(JSON.stringify(schemaSnapshot)),
	}).schemaSnapshot!;
	expect(properties["Count"]?.rollup?.relation_property_id).toBe("a");
	expect(properties["Sessions"]?.id).toBe("a");
	const { markedPayload } = await import("../src/notion/property-evidence.js");
	for (const warning of [
		{ incomplete: true },
		{ unsupported: {} },
		{ request_status: { type: "incomplete" } },
	]) {
		const count = schemaSnapshot.properties["Count"]!;
		const parsed = DestinationSchema.parse({
			...destination,
			schemaSnapshot: {
				...schemaSnapshot,
				properties: {
					Count: { ...count, rollup: { ...count.rollup, ...warning } },
				},
			},
		});
		expect(markedPayload(parsed.schemaSnapshot?.properties["Count"])).toBe(
			true,
		);
	}
	const old = { name: "Name", type: "title", writable: true };
	const { DestinationRegistrySchema } = await import("../src/types.js");
	for (const metadata of [
		{ incomplete: {} },
		{ unsupported: {} },
		{ id: null },
		{ relation: null },
		{ rollup: { rollup_property_id: 3 } },
	]) {
		const parsed = DestinationRegistrySchema.parse({
			version: 1,
			destinations: [
				{
					...destination,
					schemaSnapshot: {
						...schemaSnapshot,
						properties: { Name: { ...old, ...metadata } },
					},
				},
			],
		});
		const property =
			parsed.destinations[0]!.schemaSnapshot!.properties["Name"]!;
		expect(markedPayload(property)).toBe(true);
		if ("incomplete" in metadata) expect(property.incomplete).toBe(true);
	}
	expect(
		DestinationSchema.parse({
			...destination,
			schemaSnapshot: { ...schemaSnapshot, properties: { Name: old } },
		}).schemaSnapshot?.properties["Name"],
	).toEqual(old);
	expect(properties["Sessions"]?.relation?.data_source_id).toBe(id);
	expect(properties["Count"]?.rollup?.rollup_property_id).toBe("title");
});

test("count results retain one source property across pages", async () => {
	const client = Object.create(
		DirectNotionClient.prototype,
	) as DirectNotionClient;
	const requestJson = vi.fn();
	Object.assign(client, { http: { requestJson } });
	const number = (id: string) => ({ id, type: "number", number: 5 });
	const response = (results: unknown[], next_cursor: string | null) => ({
		results,
		next_cursor,
		has_more: !!next_cursor,
		property_item: {
			type: "rollup",
			id: "count",
			rollup: {
				type: "number",
				function: "count",
				number: next_cursor ? 1 : 2,
			},
		},
	});
	requestJson
		.mockReset()
		.mockResolvedValueOnce(response([number("cost")], "next"));
	await expect(
		client.retrieveRollupCount("page", "count", "hours"),
	).rejects.toThrow(/Conflicting rollup source/);
	expect(requestJson).toHaveBeenCalledTimes(1);
	for (const first of [true, false]) {
		requestJson.mockReset();
		if (!first)
			requestJson.mockResolvedValueOnce(response([number("hours")], "next"));
		requestJson.mockResolvedValueOnce(
			response([{ type: "number", number: 5 }], first ? "next" : null),
		);
		await expect(
			client.retrieveRollupCount("page", "count", "hours"),
		).rejects.toThrow(/rollup source/);
		expect(requestJson).toHaveBeenCalledTimes(first ? 1 : 2);
	}
	for (const row of [
		number("cost"),
		number("title"),
		{ type: "title", title: { plain_text: "entry" } },
		{
			id: "title",
			type: "title",
			title: { type: "text", plain_text: "entry" },
		},
	]) {
		requestJson
			.mockReset()
			.mockResolvedValueOnce(response([row], "next"))
			.mockResolvedValueOnce(response([row], null));
		await expect(
			client.retrieveRollupCount("page", "count", "title"),
		).rejects.toThrow(/rollup/);
		expect(requestJson).toHaveBeenCalledTimes(1);
	}
	for (const id of ["0123456789abcdef0123456789abcdef", "bad"]) {
		requestJson
			.mockReset()
			.mockResolvedValueOnce(
				response(
					[{ type: "relation", id: "link%3Aid", relation: { id } }],
					null,
				),
			);
		const actual = client.retrieveRollupCount("page", "count", "link:id");
		if (id === "bad") await expect(actual).rejects.toThrow(/rollup/);
		else await expect(actual).resolves.toBe(2);
	}
	for (const next of [
		number("cost"),
		number("hours%3Aworked"),
		{
			id: "hours:worked",
			type: "formula",
			formula: { type: "number", number: 5 },
		},
	]) {
		requestJson
			.mockReset()
			.mockResolvedValueOnce(response([number("hours:worked")], "next"))
			.mockResolvedValueOnce(response([next], null));
		const read = client.retrieveRollupCount("page", "count");
		if (next.id === "hours%3Aworked") await expect(read).resolves.toBe(2);
		else await expect(read).rejects.toThrow(/Conflicting rollup source/);
	}
	requestJson
		.mockReset()
		.mockResolvedValueOnce(response([number("hours"), number("cost")], null));
	await expect(client.retrieveRollupCount("page", "count")).rejects.toThrow(
		/Conflicting rollup source/,
	);
});

test("live selection schemas retain exact option identities and reject gaps and conflicts", async () => {
	const requestJson = vi.fn();
	const client = Object.assign(Object.create(DirectNotionClient.prototype), {
		http: { requestJson },
	}) as DirectNotionClient;
	const good = [
		{ id: "one", name: "Active" },
		{ id: "two", name: "Active " },
	];
	for (const properties of [
		null,
		42,
		"schema",
		[
			{ id: "title", type: "title" },
			{ id: "state", type: "select", select: { options: good } },
		],
	]) {
		requestJson.mockResolvedValueOnce({ id: "5".repeat(32), properties });
		await expect(client.retrieveDataSource("5".repeat(32))).rejects.toThrow(
			"Invalid schema properties",
		);
	}
	let nested: unknown = null;
	for (let i = 0; i < 20000; i++) nested = { child: nested };
	for (const [left, right] of [
		["state:priority", "state:priority"],
		["state:priority", "state%3Apriority"],
		[
			"AABBCCDD-ABCD-4ABC-8123-ABCDEF123456",
			"aabbccddabcd4abc8123abcdef123456",
		],
		[
			"%41ABBCCDD-ABCD-4ABC-8123-ABCDEF123456",
			"aabbccddabcd4abc8123abcdef123456",
		],
	] as const) {
		const option = (id: string, type: string, name: string) => ({
			id,
			type,
			[type]: { options: [{ id: "one", name }] },
		});
		requestJson.mockResolvedValueOnce({
			id: "5".repeat(32),
			properties: {
				Name: { id: "title", type: "title" },
				State: option(left, "select", "Active"),
				Priority: option(right, "status", "High"),
				Other: option("other", "select", "Other"),
				Different: option("OTHER", "select", "Different"),
				Missing: null,
				Deep: { ...option("deep", "multi_select", "Test"), unknown: nested },
				Hidden: {
					...option("hidden", "select", "Test"),
					request_status: { type: "complete", extra: nested },
				},
				Comma: option("comma", "multi_select", "Sales, West"),
				Bad: option("\ud800", "status", "Bad"),
			},
		});
		const { properties } = await client.retrieveDataSource("5".repeat(32));
		for (const key of [
			"State",
			"Priority",
			"Bad",
			"Missing",
			"Deep",
			"Hidden",
			"Comma",
		]) {
			expect(properties[key]).toMatchObject({
				unsupported: true,
				writable: false,
			});
			expect(properties[key]?.selectionOptions).toBeUndefined();
		}
		expect(properties["State"]?.id).toBe(left);
		expect(properties["Priority"]?.id).toBe(right);
		expect(properties["Different"]?.writable).toBe(true);
		expect(properties["Other"]?.writable).toBe(true);
		const { DestinationRegistry } =
			await import("../src/config/destination-registry.js");
		const { DestinationRegistrySchema } = await import("../src/types.js");
		const { mkdtemp, rm, readFile } = await import("node:fs/promises");
		const { tmpdir } = await import("node:os");
		const { join } = await import("node:path");
		const dir = await mkdtemp(join(tmpdir(), "registry-"));
		try {
			const file = join(dir, "registry.json");
			const registry = new DestinationRegistry(
				file,
				DestinationRegistrySchema.parse({
					version: 1,
					destinations: [
						{
							alias: "fixture",
							sourceUrl: "https://example.invalid/",
							destinationType: "data_source",
							mode: "create_new_page",
						},
					],
				}),
			);
			await registry.patchDestination("fixture", {
				schemaSnapshot: {
					title: "Fixture",
					titlePropertyName: "Name",
					properties,
				},
			});
			const expected = {
				name: "Other",
				type: "select",
				id: "other",
				writable: true,
			};
			expect(
				JSON.parse(await readFile(file, "utf8")).destinations[0].schemaSnapshot
					.properties.Other,
			).toEqual(expected);
			expect(
				(await DestinationRegistry.load(file)).getDestination("fixture")
					.schemaSnapshot?.properties["Other"],
			).toEqual(expected);
			const existing = new DestinationRegistry(file, {
				version: 1,
				destinations: [
					{
						...registry.getDestination("fixture"),
						schemaSnapshot: {
							title: "Fixture",
							titlePropertyName: "Name",
							properties,
						},
					},
				],
			});
			await existing.saveResolvedId("fixture", "5".repeat(32));
			const saved = JSON.parse(await readFile(file, "utf8")).destinations[0];
			expect(saved.resolvedId).toBe("5".repeat(32));
			expect(saved.schemaSnapshot.properties.Other).toEqual(expected);
		} finally {
			await rm(dir, { recursive: true, force: true });
		}
		expect(properties["Other"]?.selectionOptions).toEqual([
			{ id: "one", name: "Other" },
		]);
	}
	for (const type of ["select", "status", "multi_select"]) {
		const read = async (extra: object) => {
			requestJson.mockResolvedValueOnce({
				id: "5".repeat(32),
				properties: {
					Name: { id: "title", type: "title" },
					State: { id: "state", type, ...extra },
				},
			});
			return (await client.retrieveDataSource("5".repeat(32))).properties[
				"State"
			];
		};
		for (const options of [[], good])
			expect(
				(
					await read({
						object: "property",
						description: null,
						name: "State",
						[type]: {
							options: options.map((option) => ({ ...option, color: "green" })),
						},
					})
				)?.selectionOptions,
			).toEqual(options);
		if (type === "status") {
			const group = (...option_ids: string[]) => ({ option_ids });
			const uuid = "AABBCCDD-ABCD-4ABC-8123-ABCDEF123456";
			const exact = [
				{ id: uuid, name: "One" },
				{ id: "a", name: "Two" },
				{ id: "A", name: "Three" },
			];
			expect(
				(
					await read({
						status: {
							options: exact,
							groups: [group(uuid.toLowerCase(), "A", "a")],
						},
					})
				)?.selectionOptions,
			).toEqual(exact);
			for (const alternative of [
				uuid.toLowerCase(),
				uuid.replaceAll("-", ""),
			]) {
				const duplicate = await read({
					status: { options: [exact[0], { id: alternative, name: "Other" }] },
				});
				expect(duplicate).toMatchObject({ unsupported: true, writable: false });
				expect(duplicate?.selectionOptions).toBeUndefined();
			}
			const conflict = await read({
				status: {
					options: [good[0]],
					groups: [
						{ option_ids: ["one"], options: [{ id: "two", name: "Other" }] },
					],
				},
			});
			expect(conflict).toMatchObject({ unsupported: true, writable: false });
			expect(conflict?.selectionOptions).toBeUndefined();
			const one = group("one"),
				two = group("two");
			expect(
				(
					await read({
						status: {
							options: good,
							groups: [
								{ ...one, name: "In progress", color: "green", id: "g1" },
								two,
							],
						},
					})
				)?.selectionOptions,
			).toEqual(good);
			for (const groups of [
				null,
				[],
				[{}],
				[one],
				[one, two, one],
				[one, two, group("missing")],
				[
					{ id: "same", ...one },
					{ id: "same", ...two },
				],
			]) {
				const result = await read({ status: { options: good, groups } });
				expect(result).toMatchObject({ unsupported: true, writable: false });
				expect(result?.selectionOptions).toBeUndefined();
			}
			expect(
				await read({ status: { options: [], groups: [one] } }),
			).toMatchObject({ unsupported: true, writable: false });
		}
		for (const invalid of [
			{ name: "Priority", [type]: { options: good } },
			{ object: "page", [type]: { options: good } },
			{ description: 42, [type]: { options: good } },
			{ [type]: { options: [good[0], { id: "two", name: "ACTIVE" }] } },
			{ id: "%20", [type]: { options: good } },
			{},
			{ select: { options: good }, status: { options: good } },
			...["multi_select", "formula", "relation", "rollup", "number", "title"]
				.filter((key) => key !== type)
				.map((key) => ({
					[type]: { options: good },
					[key]: { options: [{ id: "other", name: "Other" }] },
				})),
			{ [type]: { options: good }, unsupported: true },
			...[
				null,
				{},
				{ options: null },
				{ options: [null] },
				{ options: [{}] },
				{ options: [{ id: "group", name: "Group", option_ids: ["one"] }] },
				{ options: [good[0], { id: "one", name: "other" }] },
				{ options: [good[0], { id: "three", name: "Active" }] },
				{ options: [{ id: "", name: "X" }] },
				{ options: [{ id: "X", name: " " }] },
			].map((value) => ({ [type]: value })),
		]) {
			const state = await read(invalid);
			expect(state).toMatchObject({ unsupported: true, writable: false });
			expect(state?.selectionOptions).toBeUndefined();
		}
	}
});
