import { test, expect } from "vitest";
import {
	pageIdentity,
	recordHydratedTitle,
} from "../src/portfolio-audit/portfolio-truth.js";
function fixture() {
	const cell = {
		type: "title",
		id: "title",
		has_more: false,
		title: Array.from({ length: 25 }, () => ({ plain_text: "a" })),
	};
	const page = {
		id: "a".repeat(32),
		url: "",
		title: "a".repeat(25),
		properties: { Name: cell },
	};
	return { cell, page };
}
test("hydration stays bound to the same page and property", () => {
	const { cell, page } = fixture();
	expect(pageIdentity(page)).toBeUndefined();
	recordHydratedTitle(page, cell);
	expect(
		pageIdentity({ ...page, id: "AAAAAAAA-AAAA-AAAA-AAAA-AAAAAAAAAAAA" })
			?.title,
	).toBe(page.title);
	expect(pageIdentity({ ...page, id: "b".repeat(32) })).toBeUndefined();
	expect(
		pageIdentity({ ...page, properties: { Other: cell } }),
	).toBeUndefined();
	expect(
		pageIdentity({
			...page,
			properties: { Name: cell, Other: { type: "rich_text", id: "title" } },
		}),
	).toBeUndefined();
	expect(() =>
		recordHydratedTitle({ ...page, id: "b".repeat(32) }, cell),
	).toThrow();
	page.id = "b".repeat(32);
	expect(pageIdentity(page)).toBeUndefined();
	page.id = "a".repeat(32);
	cell.title.pop();
	page.title = page.title.slice(1);
	expect(pageIdentity(page)).toBeUndefined();
	expect(() => recordHydratedTitle(page, cell)).toThrow();
});
test("incomplete and disputed titles cannot be recorded", () => {
	const { cell, page } = fixture();
	cell.has_more = true;
	expect(() => recordHydratedTitle(page, cell)).toThrow();
	cell.has_more = false;
	page.title = "other";
	expect(() => recordHydratedTitle(page, cell)).toThrow();
});
