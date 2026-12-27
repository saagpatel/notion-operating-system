import { test, expect, vi } from "vitest";
import { readBuildSources } from "../src/notion/build-source-list.js";
const source = "11111111-1111-4111-8111-111111111111",
	project = "22222222-2222-4222-8222-222222222222",
	other = "33333333-3333-4333-8333-333333333333",
	at = "2026-02-01T12:00:00Z";
const row = {
	object: "page",
	id: "44444444-4444-4444-8444-444444444444",
	parent: { type: "data_source_id", data_source_id: source },
	last_edited_time: at,
	properties: {
		"Local Project": {
			type: "relation",
			relation: [{ id: project }],
			has_more: false,
		},
		"Session Date": { type: "date", date: { start: "2026-01-02", end: null } },
	},
};
const read = (...responses: unknown[]) =>
	readBuildSources(
		{ request: vi.fn(async () => responses.shift()) } as never,
		source,
	);
const page = (result: unknown) => ({
	object: "list",
	type: "page_or_data_source",
	page_or_data_source: {},
	results: [result],
	has_more: false,
	next_cursor: null,
});
test("complete source inventory requires a terminal cursor and consistent lifecycle", async () => {
	const first = {
		object: "list",
		type: "page_or_data_source",
		page_or_data_source: {},
		has_more: true,
		next_cursor: "a",
		results: [],
	};
	for (const flags of [
		{ archived: false },
		{ in_trash: false },
		{ archived: false, in_trash: false },
	]) {
		const pages = await read(first, page({ ...row, ...flags }));
		expect(pages).toHaveLength(1);
	}
	for (const bad of [
		{},
		{ in_trash: true },
		{ archived: true, in_trash: false },
		{ archived: 0 },
		{ archived: false, url: 42 },
		{ archived: false, url: null },
		{ archived: false, created_time: {} },
		{ archived: false, created_time: "2026-02-30T10:00:00Z" },
		{ archived: false, parent: { ...row.parent, database_id: "bad" } },
		{ archived: false, parent: { ...row.parent, data_source_id: other } },
		{ in_trash: false, last_edited_time: "" },
	])
		await expect(read(page({ ...row, ...bad }))).rejects.toThrow();
	for (const broken of [
		{ ...first, next_cursor: null },
		first,
		{ ...first, has_more: false },

		{
			object: "list",
			type: "page_or_data_source",
			page_or_data_source: {},
			has_more: false,
		},
	])
		await expect(read(first, broken)).rejects.toThrow();
	await expect(
		read(first, {
			object: "list",
			type: "page_or_data_source",
			page_or_data_source: {},
			results: [],
			has_more: false,
			next_cursor: null,
			request_status: { type: "incomplete" },
		}),
	).rejects.toThrow(/Incomplete build inventory/);
	const valid = { ...row, archived: false };
	await expect(
		read({ ...first, results: [valid] }, page(valid)),
	).rejects.toThrow(/Duplicate/);
});
test("requires the terminal cursor and passes each request cursor to the same source", async () => {
	const first = {
		object: "list",
		type: "page_or_data_source",
		page_or_data_source: {},
		has_more: true,
		results: [],
		next_cursor: "a",
	};
	await expect(
		read(first, {
			object: "list",
			type: "page_or_data_source",
			page_or_data_source: {},
			has_more: false,
			results: [],
		}),
	).rejects.toThrow(/cursor/);
	const request = vi.fn().mockResolvedValueOnce(first).mockResolvedValueOnce({
		object: "list",
		type: "page_or_data_source",
		page_or_data_source: {},
		has_more: false,
		results: [],
		next_cursor: null,
	});
	expect(await readBuildSources({ request } as never, source)).toEqual([]);
	const query = {
		path: "data_sources/" + source + "/query",
		method: "post",
		body: { page_size: 100, result_type: "page" },
	};
	expect(request.mock.calls).toEqual([
		[query],
		[
			{
				...query,
				body: { page_size: 100, result_type: "page", start_cursor: "a" },
			},
		],
	]);
});

test("requires page and list kinds", async () => {
	const valid = { ...row, archived: false };
	for (const object of [undefined, "block"]) {
		await expect(read({ ...page(valid), object })).rejects.toThrow(/inventory/);
		await expect(read(page({ ...valid, object }))).rejects.toThrow(/row/);
	}
});
test("requires a typed empty data source result", async () => {
	const valid = {
		object: "list",
		type: "page_or_data_source",
		page_or_data_source: {},
		results: [],
		next_cursor: null,
		has_more: false,
	};
	await expect(read(valid)).resolves.toEqual([]);
	for (const change of [
		{ type: "block" },
		{ type: undefined },
		{ page_or_data_source: undefined },
		{ page_or_data_source: [] },
		{ page_or_data_source: { unsupported: true } },
	])
		await expect(read({ ...valid, ...change })).rejects.toThrow(/inventory/);
});

test("halts at a repeated cursor without a third request", async () => {
	const result = {
		object: "list",
		type: "page_or_data_source",
		page_or_data_source: {},
		has_more: true,
		next_cursor: "repeat",
		results: [],
	};
	const request = vi
		.fn()
		.mockResolvedValueOnce(result)
		.mockResolvedValueOnce(result);
	await expect(readBuildSources({ request } as never, source)).rejects.toThrow(
		"Incomplete build pagination",
	);
	expect(request).toHaveBeenCalledTimes(2);
});
test("retains typed metadata and defaults absent fields", async () => {
	const input = {
		...row,
		archived: false,
		url: "https://example.org/",
		created_time: at,
	};
	const result = await read(page(input));
	expect(result[0]).toMatchObject({
		url: input.url,
		createdTime: at,
		lastEditedTime: at,
	});
	expect((await read(page({ ...row, archived: false })))[0]).toMatchObject({
		url: "",
		createdTime: undefined,
	});
});
