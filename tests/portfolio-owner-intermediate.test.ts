import { test, expect } from "vitest";
import { DirectNotionClient } from "../src/notion/direct-notion-client.js";
import {
	ambiguousInventoryId,
	fetchProjectInventory,
} from "../src/notion/local-portfolio-control-tower-live.js";
test("evidence survives a hydration-only conflict and partial path normalization", async () => {
	const source = "5".repeat(32),
		id = "1".repeat(32),
		revision = "2026-01-02T00:00:00Z";
	const schema = {
		id: source,
		properties: {
			Name: { type: "title", id: "title" },
			"Local Path": { type: "rich_text", id: "path" },
			"Last Active": { type: "date", id: "date" },
			Other: { type: "date", id: "other" },
		},
	};
	for (const mode of ["stable", "hydration", "partial"]) {
		const properties = {
			Name: {
				...schema.properties.Name,
				has_more: mode !== "partial",
				title: [{ plain_text: "Alpha" }],
			},
			"Local Path": {
				type: "rich_text",
				id: mode === "partial" ? "%64ate" : "path",
				rich_text: [],
			},
			"Last Active": { ...schema.properties["Last Active"], date: null },
			Other: { ...schema.properties.Other, date: null },
		};
		const client = Object.create(
			DirectNotionClient.prototype,
		) as DirectNotionClient;
		let reads = 0;
		Object.assign(client, {
			queryDataSourcePages: async () => ({
				results: [
					{
						id,
						parent: { data_source_id: source },
						archived: false,
						last_edited_time: revision,
						properties,
					},
				],
				has_more: false,
				next_cursor: null,
			}),
			retrieveFullTitle: async () => [
				...properties.Name.title,
				{ plain_text: " beta" },
			],
			retrievePageState: async () => ({
				id,
				parentDataSourceId: source,
				archived: false,
				lastEditedTime: revision,
				properties: {
					...properties,
					"Last Active": {
						...properties["Last Active"],
						date:
							++reads === 1 && mode === "hydration"
								? { start: "2025-01-01", end: null }
								: null,
					},
				},
			}),
		});
		const [row] = await fetchProjectInventory(
			client,
			source,
			"Name",
			schema,
			true,
		);
		expect(reads).toBe(mode === "partial" ? 0 : 2);
		if (mode === "partial")
			expect(row!.properties["Local Path"]).toEqual({ type: "missing" });
		expect(row!.properties["Last Active"]?.date).toBeNull();
		expect(
			ambiguousInventoryId(row!, "date", source, "Last Active", "date"),
		).toBe(mode !== "stable");
		expect(ambiguousInventoryId(row!, "other", source, "Other", "date")).toBe(
			false,
		);
	}
});
