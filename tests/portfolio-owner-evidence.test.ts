import { test, expect } from "vitest";
import {
	ambiguousInventoryId,
	fetchProjectInventory,
} from "../src/notion/local-portfolio-control-tower-live.js";
export async function inventory(mode: string) {
	const source = "5".repeat(32);
	const schema = {
		id: source,
		properties: {
			Name: { type: "title", id: "title" },
			"Project Key": { type: "rich_text", id: "key" },
			"Last Active": { type: "date", id: "date" },
		},
	};
	let scan = 0;
	const request = async ({ body }: { body: { start_cursor?: string } }) => {
		if (body.start_cursor)
			return { results: [], has_more: false, next_cursor: null };
		const first = ++scan === 1;
		const icon = {
			plain_text: "Icon",
			type: "mention",
			mention: {
				type: "custom_emoji",
				custom_emoji: {
					id: (first || mode !== "changed" ? "1" : "2").repeat(32),
					url: "https://example.invalid/" + scan,
				},
			},
		};
		const properties = {
			Name: { ...schema.properties.Name, title: [{ plain_text: "Alpha" }] },
			"Project Key": { ...schema.properties["Project Key"], rich_text: [icon] },
			"Last Active": {
				type: "date",
				id: first && mode === "id" ? "old" : "date",
				date:
					first && mode === "value" ? { start: "2025-01-01", end: null } : null,
			},
			...(first && mode === "alias"
				? { Other: { id: "%64ate", type: "number", number: null } }
				: {}),
		};
		return {
			results: [
				{
					id: "1".repeat(32),
					parent: { data_source_id: source },
					archived: false,
					last_edited_time: "2026-01-02T00:00:00Z",
					properties,
				},
			],
			has_more: true,
			next_cursor: "two",
		};
	};
	const [row] = await fetchProjectInventory(
		{ request } as never,
		source,
		"Name",
		schema,
		true,
	);
	return { row: row!, source, schema };
}
test("only original rows with stable field evidence can confirm date ownership", async () => {
	for (const mode of ["id", "value", "alias", "stable"]) {
		const { row, source } = await inventory(mode);
		expect(
			ambiguousInventoryId(row, "date", source, "Last Active", "date"),
		).toBe(mode !== "stable");
		expect(
			ambiguousInventoryId({ ...row }, "date", source, "Last Active", "date"),
		).toBe(true);
		expect(
			ambiguousInventoryId(row, "key", source, "Project Key", "rich_text"),
		).toBe(false);
	}
	await expect(inventory("changed")).rejects.toThrow(/inventory changed/);
});
test("a rotating selector asset remains eligible through confirmation", async () => {
	const { confirmPage, DestinationConflict } =
		await import("../src/notion/portfolio-date-evidence.js");
	const { row, source, schema } = await inventory("stable");
	for (const changed of [false, true]) {
		const properties = {
			...row.properties,
			"Project Key": {
				...schema.properties["Project Key"],
				rich_text: [
					{
						plain_text: "Icon",
						type: "mention",
						mention: {
							type: "custom_emoji",
							custom_emoji: {
								id: (changed ? "2" : "1").repeat(32),
								url: "https://example.invalid/final",
							},
						},
					},
				],
			},
		};
		const api = {
			retrievePageState: async () => ({
				...row,
				properties,
				archived: false,
				parentType: "data_source_id",
				parentDataSourceId: source,
			}),
		};
		const result = confirmPage(
			api as never,
			row,
			source,
			["Last Active"],
			schema.properties,
		);
		if (changed) await expect(result).rejects.toThrow(DestinationConflict);
		else await expect(result).resolves.toBeUndefined();
	}
});
