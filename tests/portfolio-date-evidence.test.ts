import { expect, test } from "vitest";
import {
	sourceDay,
	destinationDate,
} from "../src/notion/portfolio-date-evidence.js";
const data = { sourceId: "33333333-3333-4333-8333-333333333333" };
test("distinguishes empty dates from invalid observations", () => {
	const column = { id: "x", type: "date" };
	const at = "2026-03-03T18:00:00Z";
	const current = { ...column, date: null };
	expect(destinationDate({ D: column }, "D", current, at)).toBeNull();
	for (const cell of [
		undefined,
		{ ...current, id: "y" },
		{ ...current, unsupported: true },
		{ ...column, date: { start: "2026-03-03T19:00:00Z" } },
		{ ...column, date: { start: "2026-02-02", end: "2026-02-03" } },
	])
		expect(destinationDate({ D: column }, "D", cell, at)).toBeUndefined();
	expect(
		sourceDay({ ...column, date: { start: "2026-03-03T02:00:00Z" } }, at),
	).toBe("2026-03-02");
});
test("an intervening operator correction vetoes the whole identity repair even in the same revision", async () => {
	const { confirmPage } =
		await import("../src/notion/portfolio-date-evidence.js");
	const id = "11111111-1111-4111-8111-111111111111";
	const path = (name: string) => ({
		type: "rich_text",
		rich_text: [{ plain_text: name }],
	});
	const page = {
		id,
		url: "",
		title: "Alpha",
		lastEditedTime: "2024-02-03T01:00:00Z",
		properties: { "Local Path": path("alpha.") },
	};
	const api = {
		retrievePageState: async () => ({
			...page,
			archived: false,
			inTrash: false,
			parentType: "data_source_id",
			parentDataSourceId: data.sourceId,
			properties: { "Local Path": path("beta") },
		}),
	};
	await expect(
		confirmPage(
			api as unknown as Parameters<typeof confirmPage>[0],
			page,
			data.sourceId,
			["Project Key", "Local Path"],
		),
	).rejects.toThrow(/changed/);
});

test("confirmation rechecks the date behind a description in the same revision", async () => {
	const { confirmPage } =
		await import("../src/notion/portfolio-date-evidence.js");
	const id = "11111111-1111-4111-8111-111111111111";
	const date = (start: string) => ({ type: "date", date: { start } });
	const page = {
		id,
		url: "",
		title: "Alpha",
		lastEditedTime: "2024-02-03T01:00:00Z",
		properties: { "Last Active": date("2024-01-01") },
	};
	const api = {
		retrievePageState: async () => ({
			...page,
			archived: false,
			inTrash: false,
			parentType: "data_source_id",
			parentDataSourceId: data.sourceId,
			properties: { "Last Active": date("2024-02-02") },
		}),
	};
	await expect(
		confirmPage(
			api as unknown as Parameters<typeof confirmPage>[0],
			page,
			data.sourceId,
			["Last Meaningful Work"],
		),
	).rejects.toThrow(/changed/);
});
