import { DirectNotionClient } from "../src/notion/direct-notion-client.js";
import { expect, test, vi } from "vitest";
test("reads every title fragment and rejects stalled property pagination", async () => {
	const requestJson = vi.fn();
	const client = Object.create(
		DirectNotionClient.prototype,
	) as DirectNotionClient;
	Object.assign(client, { http: { requestJson } });
	const part = (plain_text: string) => ({
		id: "title",
		type: "title",
		title: {
			type: "text",
			plain_text,
			text: { content: plain_text, link: null },
		},
	});
	const first = {
		property_item: { id: "title", type: "title" },
		results: [part("team-")],
		has_more: true,
		next_cursor: "cursor",
	};
	for (let i = 0; i < 2; i++)
		requestJson.mockResolvedValueOnce(first).mockResolvedValueOnce({
			property_item: { id: "title", type: "title" },
			results: [part("alpha")],
			has_more: false,
			next_cursor: null,
		});
	expect(await client.retrieveFullTitle("page", "title")).toEqual([
		{ type: "text", plain_text: "team-" },
		{ type: "text", plain_text: "alpha" },
	]);
	expect(requestJson.mock.calls[1]![0]).toContain("start_cursor=cursor");
	for (const suffix of ["alpha", "beta"])
		requestJson.mockResolvedValueOnce(first).mockResolvedValueOnce({
			property_item: { id: "title", type: "title" },
			results: [part(suffix)],
			has_more: false,
		});
	await expect(client.retrieveFullTitle("page", "title")).rejects.toThrow(
		/changed during/,
	);
	requestJson.mockResolvedValueOnce({
		property_item: { id: "title", type: "title" },
		results: [part("alpha")],
		has_more: false,
		request_status: { type: "complete", incomplete_reason: "limit" },
	});
	await expect(client.retrieveFullTitle("page", "title")).rejects.toThrow(
		/Incomplete/,
	);
	requestJson.mockResolvedValue(first);
	await expect(client.retrieveFullTitle("page", "title")).rejects.toThrow(
		/pagination/,
	);
});
test("hydrated references require stable targets even when their labels agree", async () => {
	const requestJson = vi.fn();
	const client = Object.assign(
		Object.create(DirectNotionClient.prototype) as DirectNotionClient,
		{},
	);
	Object.assign(client, { http: { requestJson } });
	const response = (id?: string) => ({
		has_more: false,
		property_item: { id: "title", type: "title" },
		results: Array.from({ length: 26 }, (_, i) => ({
			id: "title",
			type: "title",
			title: {
				type: "mention",
				plain_text: "Untitled",
				mention: { type: "page", page: { id: i < 25 ? "1".repeat(32) : id } },
			},
		})),
	});
	requestJson.mockResolvedValueOnce(response());
	await expect(client.retrieveFullTitle("page", "title")).rejects.toThrow(
		/target/,
	);
	requestJson
		.mockResolvedValueOnce(response("2".repeat(32)))
		.mockResolvedValue(response("3".repeat(32)));
	await expect(client.retrieveFullTitle("page", "title")).rejects.toThrow(
		/changed during/,
	);
	expect(await client.retrieveFullTitle("page", "title")).toHaveLength(26);
});
test("checks property metadata, unsupported mentions and database identity", async () => {
	const requestJson = vi.fn();
	const client = Object.create(
		DirectNotionClient.prototype,
	) as DirectNotionClient;
	Object.assign(client, { http: { requestJson } });
	const read = () => client.retrieveFullTitle("page", "title");
	const empty = {
		property_item: { type: "title", id: "title" },
		results: [],
		has_more: false,
	};
	for (const property_item of [
		undefined,
		{ type: "relation", id: "title" },
		{ type: "title", id: "wrong" },
	]) {
		requestJson.mockResolvedValueOnce({ ...empty, property_item });
		await expect(read()).rejects.toThrow(/Incomplete/);
	}
	requestJson.mockResolvedValue(empty);
	expect(await read()).toEqual([]);
	const ref = (type: string, id: string) => ({
		...empty,
		results: [
			{
				id: "title",
				type: "title",
				title: {
					type: "mention",
					plain_text: "same",
					mention: { type, [type]: { id } },
				},
			},
		],
	});
	requestJson.mockResolvedValueOnce(ref("other", "1".repeat(32)));
	await expect(read()).rejects.toThrow(/Unsupported/);
	requestJson
		.mockResolvedValueOnce(ref("database", "1".repeat(32)))
		.mockResolvedValueOnce(ref("database", "2".repeat(32)));
	await expect(read()).rejects.toThrow(/changed during/);
});
test("checks continuation consistency and normalizes equivalent reference spellings", async () => {
	const requestJson = vi.fn();
	const client = Object.create(
		DirectNotionClient.prototype,
	) as DirectNotionClient;
	Object.assign(client, { http: { requestJson } });
	const read = () => client.retrieveFullTitle("page", "title");
	const property_item = {
		id: "title",
		type: "title",
		next_url: "https://example.invalid/?start_cursor=next",
	};
	for (const next_cursor of [null, "wrong"]) {
		requestJson.mockResolvedValueOnce({
			property_item,
			has_more: next_cursor !== null,
			next_cursor,
			results: [],
		});
		await expect(read()).rejects.toThrow(/pagination/);
	}
	for (const id of ["1".repeat(32), "11111111-1111-1111-1111-111111111111"]) {
		requestJson.mockResolvedValueOnce({
			property_item: { ...property_item, next_url: null },
			has_more: false,
			results: [
				{
					id: "title",
					type: "title",
					title: {
						plain_text: "same",
						type: "mention",
						mention: { type: "page", page: { id } },
					},
				},
			],
		});
	}
	expect((await read())[0]?.mention?.page?.id).toBe("1".repeat(32));
});
test("checks each item identity and linked text destination", async () => {
	const requestJson = vi.fn();
	const client = Object.create(
		DirectNotionClient.prototype,
	) as DirectNotionClient;
	Object.assign(client, { http: { requestJson } });
	const read = () => client.retrieveFullTitle("page", "title");
	const response = (href: string, id = "title") => ({
		property_item: { type: "title", id: "title" },
		results: [
			{
				id,
				type: "title",
				title: {
					type: "text",
					plain_text: "Roadmap",
					href,
					text: { content: "Roadmap", link: { url: href } },
				},
			},
		],
		has_more: false,
	});
	requestJson.mockResolvedValueOnce(
		response("https://example.invalid/a", "other"),
	);
	await expect(read()).rejects.toThrow(/Invalid/);
	requestJson
		.mockResolvedValueOnce(response("https://example.invalid/a"))
		.mockResolvedValue(response("https://example.invalid/b"));
	await expect(read()).rejects.toThrow(/changed during/);
	expect((await read())[0]?.href).toBe("https://example.invalid/b");
});
