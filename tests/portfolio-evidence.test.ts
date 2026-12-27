import { validReference } from "../src/notion/identity-fragment.js";
import { test, expect } from "vitest";
test("workspace paths and database views must identify the asserted target", () => {
	const id = "0123456789ab4def8123456789abcdef";
	const other = "2".repeat(32);
	const page = (href: string, target = id) =>
		validReference({
			plain_text: "Roadmap",
			type: "mention",
			href,
			mention: { type: "page", page: { id: target } },
		});
	for (const href of [
		"https://www.notion.so/acme/Roadmap-" + id,
		"https://acme.notion.site/Roadmap-" + id,
		"/" + id,
		"https://www.notion.so/" + other + "?p=" + id,
	]) {
		expect(page(href)).toBe(true);
		expect(page(href, other)).toBe(false);
	}
	for (const href of [
		"https://api.notion.com/v1/users/" + id,
		"https://www.notion.so/api/" + id,
		"https://www.notion.so/pricing",
		"ftp://www.notion.so/" + id,
		"https://www.notion.so/" + other + "?p=a-" + id,
	])
		expect(page(href)).toBe(false);
});
test("equations and non-link mentions cannot supply unrelated links", () => {
	const href = "https://example.invalid/";
	const equation = {
		type: "equation",
		plain_text: "Alpha",
		equation: { expression: "Alpha" },
	};
	expect(validReference(equation)).toBe(true);
	expect(validReference({ ...equation, href })).toBe(false);
	expect(validReference({ ...equation, plain_text: "Beta" })).toBe(false);
	expect(
		validReference({
			type: "mention",
			plain_text: "Today",
			mention: { type: "date", date: { start: "2026-01-01" } },
			href,
		}),
	).toBe(false);
});
test("only complete dates and consistent web links supply evidence", () => {
	for (const start of [
		"2026-03-08T02:30:00",
		"2026-02-29T12:00:00",
		"not-a-date",
		"2026-03-08T03:30:00",
	]) {
		expect(
			validReference({
				type: "mention",
				plain_text: "date",
				mention: {
					type: "date",
					date: { start, time_zone: "America/Los_Angeles" },
				},
			}),
		).toBe(start === "2026-03-08T03:30:00");
	}
	for (const url of [
		"https://example.invalid/",
		"data:,",
		"javascript:void(0)",
	]) {
		const fragment = {
			type: "mention",
			plain_text: "site",
			mention: { type: "link_preview", link_preview: { url } },
		};
		expect(validReference(fragment)).toBe(url.startsWith("https:"));
		expect(
			validReference({ ...fragment, href: "https://example.invalid/b" }),
		).toBe(false);
	}
});
test("only path traversal changes the target and view links cannot identify two resources", () => {
	const id = "1".repeat(32),
		view = "2".repeat(32),
		page = "3".repeat(32);
	const database = (href: string) =>
		validReference({
			type: "mention",
			plain_text: "Alpha",
			mention: { type: "database", database: { id } },
			href,
		});
	const url = "https://www.notion.so/" + id + "?v=" + view;
	expect(database(url)).toBe(true);
	expect(database(url + "&p=" + page)).toBe(false);
	expect(database(url + "&utm_content=docs/../roadmap")).toBe(true);
	expect(database("https://www.notion.so/docs/../" + id)).toBe(false);
});

test("selectors with conflicting payloads or incomplete status are opaque", async () => {
	const { inlineSelector } =
		await import("../src/portfolio-audit/portfolio-truth.js");
	for (const name of ["Project Key", "Local Path"] as const) {
		expect(inlineSelector({ properties: {} }, name)).toEqual({
			complete: true,
			text: "",
		});
		expect(
			inlineSelector(
				{
					properties: {
						[name]: {
							type: "rich_text",
							id: "field",
							rich_text: [{ plain_text: "valid" }],
						},
					},
				},
				name,
			),
		).toEqual({ complete: true, text: "valid" });
		const read = (extra: Record<string, unknown>) =>
			inlineSelector(
				{
					properties: {
						[name]: { type: "rich_text", id: "field", rich_text: [], ...extra },
					},
				},
				name,
			);
		expect(read({ request_status: { type: "complete" } })).toEqual({
			complete: true,
			text: "",
		});
		for (const extra of [
			{ select: { name: "another" } },
			{ number: null },
			{ request_status: { type: "incomplete" } },
			{
				rich_text: [
					{ plain_text: "claim", request_status: { type: "incomplete" } },
				],
			},
		]) {
			expect(read(extra)).toEqual({ complete: false, text: "" });
		}
	}
});

import { RollupSource } from "../src/notion/rollup-source.js";
test("bind every session result to a stable property and representation", () => {
	for (const expected of [undefined, "hours:worked"]) {
		const source = new RollupSource(expected);
		for (const id of [undefined, null, "", " ", 5])
			expect(() => source.check({ id, type: "number" })).toThrow();
		if (expected)
			expect(() => source.check({ id: "cost", type: "number" })).toThrow();
		source.check({ id: "hours%3Aworked", type: "number" });
		source.check({ id: "hours:worked", type: "number" });
		expect(() => source.check({ type: "number" })).toThrow();
		expect(() =>
			source.check({ id: "hours:worked", type: "formula" }),
		).toThrow();
		expect(() => source.check({ id: "cost", type: "number" })).toThrow();
	}
	expect(() =>
		new RollupSource().check({ id: "item", type: "unknown" }),
	).toThrow();
	const title = new RollupSource("title");
	for (const type of ["number", "formula", "relation", "unknown", undefined])
		expect(() => title.check({ id: "title", type })).toThrow();
	title.check({ id: "title", type: "title" });
	for (const id of ["", " ", "%20", "%09", " %20%09", "%E3%80%80"]) {
		expect(() => new RollupSource(id)).toThrow();
		expect(() => new RollupSource().check({ id, type: "number" })).toThrow();
	}
	new RollupSource("%74itle").check({ id: "title", type: "title" });
	expect(() =>
		new RollupSource().check({ id: "cost", type: "title" }),
	).toThrow();
	for (const type of ["formula", "relation"])
		new RollupSource("item").check({ id: "item", type });
});

test("live descriptors cannot rename a column or mix selection evidence into a rollup", async () => {
	const { DirectNotionClient } =
		await import("../src/notion/direct-notion-client.js");
	const { DestinationSchema } = await import("../src/types.js");
	const id = "5".repeat(32);
	for (const type of ["select", "status"]) {
		const choices = { options: [{ id: "one", name: "Active" }] };
		const response = {
			id,
			properties: {
				BadTitle: { id: "bad", type: "title", name: "Name" },
				Mixed: {
					id: "mixed",
					name: "Mixed",
					type,
					[type]: choices,
					rollup: { function: "count" },
				},
				Name: { id: "title", type: "title" },
				State: { id: "state", name: 3, type, [type]: choices },
				Other: { id: "other", name: "State", type, [type]: choices },
				Count: {
					id: "count",
					type: "rollup",
					rollup: { function: "count" },
					[type]: choices,
				},
				Valid: { id: "ok", name: "Valid", type: "checkbox" },
			},
		};
		const client = Object.assign(Object.create(DirectNotionClient.prototype), {
			http: { requestJson: async () => response },
		}) as InstanceType<typeof DirectNotionClient>;
		const live = await client.retrieveDataSource(id);
		const stored = DestinationSchema.parse({
			alias: "fixture",
			sourceUrl: "https://example.invalid/",
			destinationType: "data_source",
			mode: "create_new_page",
			schemaSnapshot: JSON.parse(JSON.stringify(live)),
		}).schemaSnapshot!;
		expect(stored.titlePropertyName).toBe("Name");
		expect(live.titlePropertyName).toBe("Name");
		Reflect.deleteProperty(response.properties, "Name");
		await expect(client.retrieveDataSource(id)).rejects.toThrow(
			/title property/,
		);
		for (const { properties } of [live, stored]) {
			for (const name of ["State", "Other", "Count", "BadTitle", "Mixed"]) {
				expect(properties[name]).toMatchObject({
					name,
					unsupported: true,
					writable: false,
				});
				expect(properties[name]).not.toHaveProperty("selectionOptions");
			}
			expect(properties["Valid"]).toEqual({
				id: "ok",
				name: "Valid",
				type: "checkbox",
				writable: true,
			});
		}
	}
});
