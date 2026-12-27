import { test, expect, vi } from "vitest";
import { DirectNotionClient } from "../src/notion/direct-notion-client.js";
import { fetchProjectInventory } from "../src/notion/local-portfolio-control-tower-live.js";
test("canonical IDs agree across schema, pagination and hydrated readback", async () => {
	const client = Object.create(
		DirectNotionClient.prototype,
	) as DirectNotionClient;
	const id = "1".repeat(32),
		source = "5".repeat(32),
		revision = "2026-01-01T00:00:00Z";
	const properties = (encoded: boolean) => ({
		Name: {
			id: encoded ? "%74itle" : "title",
			type: "title",
			title: [{ plain_text: "Alpha" }],
			has_more: true,
		},
		"Project Key": {
			id: encoded ? "A%3AB" : "A:B",
			type: "rich_text",
			rich_text: [],
		},
	});
	let scan = 0;
	const query = vi.fn(async () => ({
		results: [
			{
				id,
				parent: { data_source_id: source },
				archived: false,
				last_edited_time: revision,
				properties: properties(++scan === 1),
			},
		],
		has_more: false,
		next_cursor: null,
	}));
	Object.assign(client, {
		queryDataSourcePages: query,
		retrieveFullTitle: async () => [
			{ plain_text: "Alpha" },
			{ plain_text: " beta" },
		],
		retrievePageState: async () => ({
			id,
			archived: false,
			parentDataSourceId: source,
			lastEditedTime: revision,
			properties: properties(scan !== 1),
		}),
	});
	const read = (title: string) =>
		fetchProjectInventory(
			client,
			source,
			"Name",
			{
				id: source,
				properties: {
					Name: { type: "title", id: title },
					"Project Key": { type: "rich_text", id: "A:B" },
				},
			},
			true,
		);
	for (const bad of ["%20", "%20title", "title%20", "title%09"])
		await expect(read(bad)).rejects.toThrow(/schema/);
	expect(query).not.toHaveBeenCalled();
	expect((await read("title"))[0]?.title).toBe("Alpha beta");
	expect(query).toHaveBeenCalledTimes(2);
});
