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
	expect(
		sourceDay({ ...column, date: { start: "2026-03-03T19:00:00Z" } }, at),
	).toBe("");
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

test("checks target presence, ownership, revision and description dependencies separately", async () => {
	const { confirmPage } =
		await import("../src/notion/portfolio-date-evidence.js");
	const id = "11111111-1111-4111-8111-111111111111";
	const text = { type: "rich_text", rich_text: [] };
	const title = {
		id: "title",
		type: "title",
		title: [{ plain_text: "Alpha" }],
	};
	const props = {
		"Build Sessions": {
			id: "sessions",
			type: "relation",
			relation: [],
			has_more: false,
		},
		"Local Path": { ...text, id: "path" },
		"Project Key": { ...text, id: "key" },
		"Last Active": {
			id: "active",
			type: "date",
			date: { start: "2024-01-01", end: null },
		},
		"Last Meaningful Work": { ...text, id: "work" },
	};
	const page = {
		id,
		url: "",
		title: "Alpha",
		lastEditedTime: "2024-02-03T01:00:00Z",
		properties: { ...props, Name: title },
	};
	const now = {
		...page,
		archived: false,
		inTrash: false,
		parentType: "data_source_id",
		parentDataSourceId: data.sourceId,
	};
	const fields = ["Last Meaningful Work"];
	async function check(
		before: Parameters<typeof confirmPage>[1],
		after:
			| typeof now
			| (Omit<typeof now, "properties"> & {
					properties: Record<string, unknown>;
			  }),
		targets = fields,
	) {
		const api = { retrievePageState: async () => after };
		const { fetchProjectInventory } =
			await import("../src/notion/local-portfolio-control-tower-live.js");
		if (before.properties.Name === title) {
			const raw = {
				...before,
				archived: false,
				last_edited_time: before.lastEditedTime,
				parent: { data_source_id: data.sourceId },
			};
			const [issued] = await fetchProjectInventory(
				{
					request: async () => ({
						results: [raw],
						has_more: false,
						next_cursor: null,
					}),
				} as never,
				data.sourceId,
				"Name",
				{ id: data.sourceId, properties: page.properties },
				true,
			);
			before = issued!;
		}
		return confirmPage(
			api as unknown as Parameters<typeof confirmPage>[0],
			before,
			data.sourceId,
			targets,
			page.properties,
		);
	}
	await expect(check(page, now)).resolves.toBeUndefined();
	for (const key of ["archived", "inTrash"]) {
		const single = { ...now };
		Reflect.deleteProperty(single, key);
		await expect(check(page, single)).resolves.toBeUndefined();
		Reflect.deleteProperty(single, key === "archived" ? "inTrash" : "archived");
		await expect(check(page, single)).rejects.toThrow(/changed/);
	}
	await expect(
		check(page, {
			...now,
			properties: { ...page.properties, Name: { ...title, rich_text: [] } },
		}),
	).rejects.toThrow(/changed/);
	const noEnd = {
		...page.properties,
		"Last Active": { ...props["Last Active"], date: { start: "2024-01-01" } },
	};
	await expect(
		check({ ...page, properties: noEnd }, { ...now, properties: noEnd }),
	).rejects.toThrow(/changed/);
	for (const delta of [
		{ "Last Active": { ...text, id: "active" } },
		{ "Project Key": { ...props["Project Key"], unsupported: true } },
		{ "Local Path": { ...props["Local Path"], has_more: true } },
	]) {
		const properties = { ...page.properties, ...delta };
		await expect(
			check({ ...page, properties }, { ...now, properties }),
		).rejects.toThrow(/changed/);
	}
	const { "Local Path": _omitted, ...partial } = page.properties;
	await expect(
		check({ ...page, properties: partial }, now, ["Build Sessions"]),
	).resolves.toBeUndefined();

	await expect(
		check({ ...page, properties: partial }, { ...now, properties: partial }),
	).rejects.toThrow(/changed/);
	await expect(
		check({ ...page, properties: props }, { ...now, properties: props }),
	).rejects.toThrow(/changed/);
	for (const delta of [
		{ parentDataSourceId: id },
		{ parentType: "page_id" },
		{ inTrash: true },
		{ archived: true },
		{ title: "Beta" },
	])
		await expect(check(page, { ...now, ...delta })).rejects.toThrow(/changed/);
	for (const bad of [
		{ ...title, title: [] },
		{ ...title, has_more: true },
		{ ...title, unsupported: true },
		{ ...title, title: [{ plain_text: "Other" }] },
	]) {
		const properties = { ...props, Name: bad };
		await expect(
			check({ ...page, properties }, { ...now, properties }),
		).rejects.toThrow(/changed/);
	}

	await expect(
		check(page, { ...now, lastEditedTime: "2024-02-03T01:00:01Z" }),
	).rejects.toThrow(/changed/);
	await expect(check({ ...page, properties: props }, now)).rejects.toThrow(
		/changed/,
	);
	await expect(check(page, now, ["Missing"])).rejects.toThrow(/changed/);
	await expect(
		check(page, {
			...now,
			properties: {
				...page.properties,
				"Last Active": {
					id: "active",
					type: "date",
					date: { start: "2024-02-02", end: null },
				},
			},
		}),
	).rejects.toThrow(/changed/);
	await expect(
		check(
			page,
			{
				...now,
				properties: {
					...page.properties,
					"Local Path": {
						type: "rich_text",
						rich_text: [{ plain_text: "Beta" }],
					},
				},
			},
			["Project Key", "Local Path"],
		),
	).rejects.toThrow(/changed/);
});
