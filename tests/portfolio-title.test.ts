import {
	DirectNotionClient,
	TitleHydrationConflict,
} from "../src/notion/direct-notion-client.js";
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
		TitleHydrationConflict,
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
test("property items reject missing destinations and invalid date ranges", async () => {
	const requestJson = vi.fn();
	const client = Object.create(
		DirectNotionClient.prototype,
	) as DirectNotionClient;
	Object.assign(client, { http: { requestJson } });
	const read = () => client.retrieveFullTitle("page", "title");
	const wrap = (fragment: unknown) => ({
		property_item: { type: "title", id: "title" },
		results: [{ id: "title", type: "title", title: fragment }],
		has_more: false,
	});
	const date = (start: string, end?: string, time_zone?: string) => ({
		type: "mention",
		plain_text: "day",
		mention: { type: "date", date: { start, end, time_zone } },
	});
	for (const fragment of [
		date("not-a-date"),
		{
			type: "equation",
			plain_text: "Alpha",
			equation: { expression: "Alpha" },
			href: "https://example.invalid/",
		},
		{
			type: "mention",
			plain_text: "A",
			mention: { type: "page", page: { id: "2".repeat(32) } },
			href: "https://www.notion.so/acme/Roadmap-" + "1".repeat(32),
		},
		date("2026-01-01T12:00:00", undefined, "+05:30"),
		date("2026-03-08T02:30:00", undefined, "America/Los_Angeles"),
		date("2026-11-01T01:30:00", undefined, "America/Los_Angeles"),
		date("2026-01-01T00:00:00.000002Z", "2026-01-01T00:00:00.000001Z"),
		...[
			"ftp://www.notion.so/" + "1".repeat(32),
			"https://api.notion.com/v1/users/" + "1".repeat(32),
			"https://api.notion.com/" + "1".repeat(32),
			"https://www.notion.so/v1/users/" + "1".repeat(32),
			"https://www.notion.so/api/" + "1".repeat(32),
			"https://www.notion.so/%2f-" + "1".repeat(32),
			"https://www.notion.so/" + "2".repeat(32) + "?p=a-" + "1".repeat(32),
			"notion://example.invalid/" + "1".repeat(32),
		].map((href) => ({
			type: "mention",
			plain_text: "A",
			href,
			mention: { type: "page", page: { id: "1".repeat(32) } },
		})),
		date("2026-02-29"),
		date("2026-01-01", "bad"),
		date("2026-01-01", "2025-12-31"),
		date("2026-01-01T25:00:00Z"),
		{
			type: "mention",
			plain_text: "A",
			href: "https://www.notion.com/pricing",
			mention: { type: "page", page: { id: "1".repeat(32) } },
		},
	]) {
		requestJson.mockReset().mockResolvedValue(wrap(fragment));
		await expect(read()).rejects.toThrow(/Unsupported project title fragment/);
		expect(requestJson).toHaveBeenCalledTimes(1);
	}
	for (const fragment of [
		date("2024-02-29"),
		{
			type: "mention",
			plain_text: "A",
			mention: { type: "page", page: { id: "1".repeat(32) } },
			href: "https://www.notion.so/acme/Roadmap-" + "1".repeat(32),
		},
		{
			type: "mention",
			plain_text: "A",
			href: "https://www.notion.so/" + "2".repeat(32) + "?p=" + "1".repeat(32),
			mention: { type: "page", page: { id: "1".repeat(32) } },
		},
		date("2026-01-01T12:30:00.000-08:00", "2026-01-01T21:00:00Z"),
		date("2026-01-01T12:00:00", undefined, "America/Los_Angeles"),
		{ type: "equation", plain_text: "a", equation: { expression: "a" } },
		{
			type: "mention",
			plain_text: "a",
			mention: { type: "custom_emoji", custom_emoji: { id: "1".repeat(32) } },
		},
	]) {
		requestJson.mockResolvedValue(wrap(fragment));
		expect(await read()).toEqual([fragment]);
	}
	const emoji = (id: string) => ({
		type: "mention",
		plain_text: "same",
		mention: { type: "custom_emoji", custom_emoji: { id } },
	});
	const compact = "0123456789ab4def8123456789abcdef";
	requestJson
		.mockResolvedValueOnce(wrap(emoji("01234567-89AB-4DEF-8123-456789ABCDEF")))
		.mockResolvedValue(wrap(emoji(compact)));
	const [item] = await read();
	const href: string | undefined = item?.href;
	expect(href).toBeUndefined();
	expect(item).toEqual(emoji(compact));
	requestJson.mockResolvedValueOnce(wrap(emoji("1".repeat(32))));
	await expect(read()).rejects.toThrow(/changed during/);
});
test("preview and rich link mentions require a web destination", async () => {
	const client = Object.create(
		DirectNotionClient.prototype,
	) as DirectNotionClient;
	const requestJson = vi.fn();
	Object.assign(client, { http: { requestJson } });
	for (const type of ["link_preview", "link_mention"]) {
		for (const href of [
			"javascript:void(0)",
			"data:,",
			"https://example.invalid/path",
		]) {
			const fragment = {
				type: "mention",
				plain_text: "roadmap",
				mention: {
					type,
					[type]: type === "link_preview" ? { url: href } : { href },
				},
			};
			requestJson.mockReset().mockResolvedValue({
				property_item: { type: "title", id: "title" },
				results: [{ id: "title", type: "title", title: fragment }],
				has_more: false,
			});
			const read = client.retrieveFullTitle("page", "title");
			if (href.startsWith("https:")) expect(await read).toEqual([fragment]);
			else {
				await expect(read).rejects.toThrow(
					/Unsupported project title fragment/,
				);
				expect(requestJson).toHaveBeenCalledTimes(1);
			}
		}
	}
});
test("all ID-bearing title variants validate before normalization", async () => {
	const client = Object.create(
		DirectNotionClient.prototype,
	) as DirectNotionClient;
	const requestJson = vi.fn();
	Object.assign(client, { http: { requestJson } });
	for (const type of ["user", "page", "database", "custom_emoji"]) {
		const reply = (id: string) => ({
			property_item: { type: "title", id: "title" },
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
			has_more: false,
		});
		for (const id of ["not-an-id", "1".repeat(31), "1-".repeat(32)]) {
			requestJson.mockReset().mockResolvedValue(reply(id));
			await expect(client.retrieveFullTitle("page", "title")).rejects.toThrow(
				/target/,
			);
			expect(requestJson).toHaveBeenCalledTimes(1);
		}
		const compact = "0123456789ab4def8123456789abcdef";
		requestJson
			.mockResolvedValueOnce(reply("01234567-89AB-4DEF-8123-456789ABCDEF"))
			.mockResolvedValue(reply(compact));
		expect(await client.retrieveFullTitle("page", "title")).toEqual([
			reply(compact).results[0]!.title,
		]);
	}
});
test("open dates compare equally across omitted and null fields but preserve end changes", async () => {
	const requestJson = vi.fn();
	const client = Object.create(
		DirectNotionClient.prototype,
	) as DirectNotionClient;
	Object.assign(client, { http: { requestJson } });
	const reply = (optional: object) => ({
		property_item: { type: "title", id: "title" },
		results: [
			{
				id: "title",
				type: "title",
				title: {
					type: "mention",
					plain_text: "today",
					mention: { type: "date", date: { start: "2026-01-01", ...optional } },
				},
			},
		],
		has_more: false,
	});
	requestJson
		.mockResolvedValueOnce(reply({}))
		.mockResolvedValue(reply({ end: null, time_zone: null }));
	expect(
		(await client.retrieveFullTitle("page", "title"))[0]?.mention?.date?.start,
	).toBe("2026-01-01");
	requestJson.mockResolvedValueOnce(reply({ end: "2026-01-02" }));
	await expect(client.retrieveFullTitle("page", "title")).rejects.toThrow(
		/changed during/,
	);
});

test("rich text reads verify the property, every cursor and the complete second pass", async () => {
	const requestJson = vi.fn();
	const client = Object.create(
		DirectNotionClient.prototype,
	) as DirectNotionClient;
	Object.assign(client, { http: { requestJson } });
	const item = (text: string) => ({
		type: "rich_text",
		id: "block",
		rich_text: {
			type: "text",
			text: { content: text, link: null },
			plain_text: text,
		},
	});
	const response = (text: string, more = false) => ({
		property_item: { id: "block", type: "rich_text" },
		results: [item(text)],
		has_more: more,
		next_cursor: more ? "next" : null,
	});
	const read = () => client.retrieveRichTextIdentity("page", "block");
	for (let i = 0; i < 2; i++)
		requestJson
			.mockResolvedValueOnce(response("a", true))
			.mockResolvedValueOnce(response("b"));
	expect((await read()).map((x) => x.plain_text)).toEqual(["a", "b"]);
	expect(requestJson.mock.calls[1]![0]).toContain("start_cursor=next");
	requestJson
		.mockResolvedValueOnce(response("a"))
		.mockResolvedValueOnce(response("b"));
	await expect(read()).rejects.toThrow(/changed/);
	for (const bad of [
		{ ...response("a"), property_item: { type: "title", id: "block" } },
		{ ...response("a"), results: [{ ...item("a"), id: "other" }] },
		{ ...response("a"), results: [{ ...item("a"), title: {} }] },
	]) {
		requestJson.mockReset().mockResolvedValue(bad);
		await expect(read()).rejects.toThrow(
			bad.property_item.type === "title"
				? /Incomplete project title response/
				: /Invalid project title fragment/,
		);
		expect(requestJson).toHaveBeenCalledTimes(1);
	}
});
test("readback preserves creation evidence and propagates transport failures", async () => {
	const requestJson = vi.fn();
	const client = Object.create(
		DirectNotionClient.prototype,
	) as DirectNotionClient;
	Object.assign(client, { http: { requestJson } });
	for (const stamp of ["2026-01-02T00:00:00Z", undefined]) {
		requestJson.mockResolvedValueOnce({
			id: "11111111-1111-4111-8111-111111111111",
			properties: {},
			created_time: stamp,
		});
		expect(
			(await client.retrievePageState("11111111-1111-4111-8111-111111111111"))
				.createdTime,
		).toBe(stamp);
	}
	const error = new Error("transport");
	requestJson.mockRejectedValueOnce(error);
	await expect(
		client.retrieveFullTitle("11111111-1111-4111-8111-111111111111", "title"),
	).rejects.toBe(error);
});
