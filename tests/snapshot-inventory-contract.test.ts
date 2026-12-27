import { expect, test, vi } from "vitest";
import { fetchProjectInventory } from "../src/notion/local-portfolio-control-tower-live.js";

const schema = {
	id: "5".repeat(32),
	properties: { Name: { id: "title", type: "title" } },
};
function project(id: string, title: string, column = "%74itle") {
	return {
		id,
		parent: { data_source_id: schema.id },
		in_trash: false,
		url: "",
		properties: {
			Name: { id: column, type: "title", title: [{ plain_text: title }] },
		},
	};
}
const a = project("a".repeat(32), "A");
const b = project("b".repeat(32), "B");
async function inventory(...rows: (typeof a)[][]) {
	const request = vi.fn();
	for (const [i, results] of rows.entries())
		request.mockResolvedValueOnce({
			results,
			has_more: i % 2 === 0,
			next_cursor: i % 2 === 0 ? "more" : null,
		});
	const pages = await fetchProjectInventory(
		{ request } as unknown as Parameters<typeof fetchProjectInventory>[0],
		schema.id,
		"Name",
		schema,
	);
	expect(request).toHaveBeenCalledTimes(rows.length);
	return pages;
}
test("canonical property identity survives order changes but rejects replacement and duplicate IDs", async () => {
	expect(
		(await inventory([a], [b], [b], [a])).map((page) => page.title),
	).toEqual(["B", "A"]);
	await expect(inventory([project(a.id, "A", "other")], [b])).rejects.toThrow(
		/schema mismatch/,
	);
	// Counting the expected ID alone cannot prove it belongs to Name.
	const replacement = project(a.id, "A", "other");
	const displaced = {
		...replacement,
		properties: {
			...replacement.properties,
			Other: { id: "title", type: "number", number: 1 },
		},
	};
	await expect(inventory([displaced], [b])).rejects.toThrow(/schema mismatch/);
	const duplicate = {
		...a,
		properties: {
			...a.properties,
			Other: { id: "title", type: "number", number: 1 },
		},
	};
	await expect(inventory([duplicate], [b])).rejects.toThrow(/schema mismatch/);
});
test("project inventory rejects changed membership, identity and anonymous pages", async () => {
	for (const last of [
		[],
		[project("c".repeat(32), "B")],
		[project(b.id, "Changed")],
		[b, project("c".repeat(32), "C")],
	])
		await expect(inventory([a], [b], [a], last)).rejects.toThrow(
			/inventory changed/,
		);
	await expect(inventory([a], [b], [a], [project("", "B")])).rejects.toThrow(
		/Missing project page id/,
	);
	await expect(inventory([a], [b], [a], [a])).rejects.toThrow(
		/repeated project page id/,
	);
});
