import { test, expect, vi } from "vitest";
import { fetchAllPages } from "../src/notion/local-portfolio-control-tower-live.js";
import {
	joinProjectPages,
	pageIdentity,
	selectorText,
	indexIdentities,
} from "../src/portfolio-audit/portfolio-truth.js";

test("only intact issued pages can establish a selector", async () => {
	const id = "5".repeat(32),
		Name = { type: "title", id: "title", title: [{ plain_text: "Alpha" }] };
	const row = {
		id: "1".repeat(32),
		parent: { data_source_id: id },
		in_trash: false,
		url: "",
		properties: { Name },
	};
	const request = vi
		.fn()
		.mockResolvedValue({ results: [row], has_more: false });
	const [page] = await fetchAllPages(
		{ request } as unknown as Parameters<typeof fetchAllPages>[0],
		id,
		"Name",
		{ exactProjectIdentity: true, projectSchema: { id, properties: { Name } } },
	);
	const { lookup } = indexIdentities(
		[{ title: "Alpha", key: "foreign", path: "demo" }],
		(x) => x,
	);
	expect(pageIdentity(page!)?.title).toBe("Alpha");
	expect(joinProjectPages([page!], lookup)[0]?.state).toBe("matched");
	const bag = structuredClone(page!.properties);
	bag.Name = structuredClone(Name);
	bag["Project Key"] = {
		type: "rich_text",
		rich_text: [{ plain_text: "foreign" }],
	};
	expect(selectorText({ properties: bag }, "Project Key").complete).toBe(false);
	for (const copy of [
		{ ...page! },
		structuredClone(page!),
		{ ...page!, properties: bag },
		Object.freeze({ ...page!, properties: bag }),
	]) {
		expect(pageIdentity(copy)).toBeUndefined();
		expect(selectorText(copy, "Project Key").complete).toBe(false);
		const joined = joinProjectPages([copy], lookup);
		expect(joined).toHaveLength(1);
		expect(joined[0]?.state).not.toBe("matched");
	}
	Object.assign(page!.properties, bag);
	expect(pageIdentity(page!)).toBeUndefined();
});
