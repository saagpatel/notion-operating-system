import { test, expect } from "vitest";
import { sourceCell } from "../src/notion/source-cell-evidence.js";
test("source identity requires a usable, unambiguous property ID", () => {
	const value = (id: unknown) =>
		sourceCell({ Date: { id, type: "date", date: null } }, "Date");
	for (const id of [null, undefined, 123, "", "%20", "%09a", "x ", "%00"])
		expect(value(id)).toBeUndefined();
	expect(value("x:y")).toBeDefined();
	expect(value("x:y")).toEqual(value("x%3ay"));
	expect(value("x:y")).not.toEqual(value("other"));
	expect(
		sourceCell({ Date: { id: "date" }, Other: { id: "%64ate" } }, "Date"),
	).toBeUndefined();
});
test("classification retains the property, option and literal name", () => {
	const read = (id: unknown, color = "green", name = "Workflow Run") =>
		sourceCell(
			{
				"Signal Type": {
					id: "signal",
					type: "select",
					select: { name, id, color },
				},
			},
			"Signal Type",
		);
	expect(read("option")).toEqual(read("option", "blue"));
	expect(read("option")).not.toEqual(read("new"));
	expect(read("option")).not.toEqual(read("option", "green", "Other"));
	for (const id of [undefined, "", " "]) expect(read(id)).toBeUndefined();
});
test("unpaired surrogates cannot throw or suppress unrelated evidence", () => {
	for (const id of ["\uD800", "\uDFFF"]) {
		const valid = { type: "date", id: "date", date: null };
		expect(sourceCell({ Date: { ...valid, id } }, "Date")).toBeUndefined();
		expect(sourceCell({ Date: valid, Other: { id } }, "Date")).toEqual(valid);
		expect(
			sourceCell(
				{
					"Signal Type": {
						id: "signal",
						type: "select",
						select: { id, name: "Workflow Run" },
					},
				},
				"Signal Type",
			),
		).toBeUndefined();
	}
});
