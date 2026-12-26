import { expect, test } from "vitest";
import { singleTitle } from "../src/notion/project-title-schema.js";
test("the configured column must be the sole title", () => {
	const Name = { id: "title", type: "title" };
	const Alias = { id: "other", type: "title" };
	expect(singleTitle({ Name, Key: { type: "rich_text" } }, "Name")).toBe(true);
	for (const properties of [
		undefined,
		{},
		{ Alias },
		{ Name, Alias },
		{ Alias, Name },
		{ Name: null },
		Object.create({ Name }),
	]) {
		expect(singleTitle(properties, "Name")).toBe(false);
	}
});
