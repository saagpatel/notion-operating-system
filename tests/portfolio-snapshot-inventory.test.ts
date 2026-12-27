import { DirectNotionClient } from "../src/notion/direct-notion-client.js";
import { expect, test, vi } from "vitest";
const baseFields = {
	"Build Sessions": {
		id: "sessions",
		type: "relation",
		relation: [],
		has_more: false,
	},
	"Build Session Count": {
		type: "rollup",
		id: "A%3AC",
		rollup: { type: "number", number: 0, function: "count" },
	},
	"Needs Review": { type: "checkbox", id: "field-1", checkbox: false },
	"Current State": { type: "select", id: "state", select: null },
	"Portfolio Call": { type: "select", id: "field-3", select: null },
	Category: { type: "select", id: "field-4", select: null },
	"Ship Readiness": { type: "select", id: "field-5", select: null },
	"Runs Locally": { type: "select", id: "field-6", select: null },
	"Setup Friction": { type: "select", id: "field-7", select: null },
	"Last Active": { type: "date", id: "field-8", date: null },
	"Last Build Session Date": { type: "date", id: "field-9", date: null },
	"Biggest Blocker": { type: "rich_text", id: "field-10", rich_text: [] },
};
const buildLogId = "6".repeat(32);
const projectSchema = {
	id: "55555555555545558555555555555555",
	properties: {
		...baseFields,
		...Object.fromEntries(
			Object.entries(baseFields)
				.filter(([, v]) => v.type === "select")
				.map(([k, v]) => [k, { ...v, selectionOptions: [] }]),
		),
		"Current State": {
			...baseFields["Current State"],
			selectionOptions: [
				{ id: "1", name: "Paused" },
				{ id: "2", name: "Active" },
			],
		},
		"Build Sessions": {
			type: "relation",
			id: "sessions",
			relation: { data_source_id: buildLogId },
		},
		"Build Session Count": {
			id: "A%3AC",
			type: "rollup",
			rollup: {
				relation_property_id: "sessions",
				rollup_property_id: "title",
				function: "count",
			},
		},
		Name: { id: "title", type: "title" },
	},
};
function rawOptions() {
	return Object.fromEntries(
		Object.entries(projectSchema.properties)
			.filter(([, column]) => column.type === "select")
			.map(([name, column]) => [name, { ...column, select: { options: [] } }]),
	);
}
function direct(queryDataSourcePages: unknown, schema: unknown) {
	return Object.assign(Object.create(DirectNotionClient.prototype), {
		queryDataSourcePages,
		retrieveDataSource: async () => schema,
	}) as DirectNotionClient;
}
function withColumns(...names: string[]) {
	return {
		...projectSchema,
		properties: {
			...projectSchema.properties,
			...Object.fromEntries(
				names.map((name) => [name, { type: "rich_text", id: name }]),
			),
		},
	};
}
test("only snapshot inventories preserve anonymous rows and compare all properties across reads", async () => {
	const { fetchProjectInventory, snapshotPages } =
		await import("../src/notion/local-portfolio-control-tower-live.js");
	const request = vi.fn();
	const read = (mode?: "snapshot") =>
		fetchProjectInventory(
			direct(request, projectSchema),
			projectSchema.id,
			"Name",
			projectSchema,
			true,
			mode,
			buildLogId,
		);
	const make = (name: string) => ({
		parent: { data_source_id: projectSchema.id },
		in_trash: false,
		url: "",
		properties: {
			...baseFields,
			Name: { type: "title", id: "title", title: [{ plain_text: "Same" }] },
			"Current State": {
				id: "state",
				type: "select",
				select: { id: name === "Paused" ? "1" : "2", name },
			},
		},
	});
	const a = make("Paused"),
		b = make("Active");
	request.mockResolvedValueOnce({ results: [a], has_more: false });
	await expect(read()).rejects.toThrow(/Missing project page id/);
	request.mockResolvedValueOnce({ results: [], has_more: false });
	const empty = await read("snapshot");
	expect(snapshotPages(empty, projectSchema.id, buildLogId).pages).toEqual([]);
	expect(() => snapshotPages(empty, "1".repeat(32), buildLogId)).toThrow(
		/requested source/,
	);
	expect(() => snapshotPages([], projectSchema.id, buildLogId)).toThrow(
		/requested source/,
	);
	for (const id of [123, false]) {
		request.mockResolvedValueOnce({ results: [{ ...a, id }], has_more: false });
		await expect(read("snapshot")).rejects.toThrow(/Invalid project page id/);
	}
	for (const last of [a, b]) {
		request
			.mockResolvedValueOnce({
				results: [a, a],
				has_more: true,
				next_cursor: "second",
			})
			.mockResolvedValueOnce({ results: [b], has_more: false })
			.mockResolvedValueOnce({ results: [b, a, last], has_more: false });
		if (last === a) await expect(read("snapshot")).resolves.toHaveLength(3);
		else
			await expect(read("snapshot")).rejects.toThrow(
				/changed during pagination/,
			);
	}
	for (const end of [a, b]) {
		request
			.mockResolvedValueOnce({
				results: [a],
				has_more: true,
				next_cursor: "second",
			})
			.mockResolvedValueOnce({ results: [b], has_more: false })
			.mockResolvedValueOnce({ results: [b, end], has_more: false });
		if (end === b) {
			await expect(read("snapshot")).rejects.toThrow(
				/changed during pagination/,
			);
			continue;
		}
		const issued = await read("snapshot");
		expect(
			snapshotPages(issued, projectSchema.id, buildLogId).pages,
		).toHaveLength(2);
		expect(() => snapshotPages(issued, "1".repeat(32), buildLogId)).toThrow(
			/requested source/,
		);
		const original = issued[0]!;
		const state = original.properties["Current State"] as unknown as {
			select: { name: string };
		};
		expect(Object.isFrozen(original)).toBe(true);
		expect(Object.isFrozen(state.select)).toBe(true);
		expect(Reflect.set(state.select, "name", "Changed")).toBe(false);
		expect(
			snapshotPages(issued, projectSchema.id, buildLogId).pages[0]?.properties[
				"Current State"
			],
		).toMatchObject({ select: { name: "Active" } });

		issued[0] = structuredClone(original);
		expect(() => snapshotPages(issued, projectSchema.id, buildLogId)).toThrow(
			/unchanged/,
		);
		issued[0] = original;
		issued.pop();
		expect(() => snapshotPages(issued, projectSchema.id, buildLogId)).toThrow(
			/unchanged/,
		);
	}
});

test("snapshot pagination compares original selector cells even when both cells become missing", async () => {
	const { fetchProjectInventory } =
		await import("../src/notion/local-portfolio-control-tower-live.js");
	const anonymous = (id: string) => ({
		parent: { data_source_id: projectSchema.id },
		in_trash: false,
		properties: {
			...baseFields,
			Name: { id: "title", type: "title", title: [] },
			"Project Key": {
				type: "rich_text",
				id,
				rich_text: [{ plain_text: "alpha" }],
			},
		},
	});
	const selected = (name: string) => ({
		...anonymous("B"),
		properties: {
			...baseFields,
			...anonymous("B").properties,
			"Project Key": { type: "select", id: "Project Key", select: { name } },
		},
	});
	for (const [first, second] of [
		[anonymous("B"), anonymous("C")],
		[selected("alpha"), selected("beta")],
		[
			{ ...selected("alpha"), id: "a".repeat(32) },
			{ ...selected("beta"), id: "a".repeat(32) },
		],
	]) {
		const request = vi
			.fn()
			.mockResolvedValueOnce({
				results: [first],
				has_more: true,
				next_cursor: "next",
			})
			.mockResolvedValueOnce({ results: [], has_more: false })
			.mockResolvedValueOnce({ results: [second], has_more: false });
		await expect(
			fetchProjectInventory(
				direct(request, withColumns("Project Key")),
				projectSchema.id,
				"Name",
				withColumns("Project Key"),
				true,
				"snapshot",
				buildLogId,
			),
		).rejects.toThrow(/changed during pagination/);
	}
});
test("unversioned title previews can reserve but cannot identify a project", async () => {
	const { fetchProjectInventory } =
		await import("../src/notion/local-portfolio-control-tower-live.js");
	const { snapshotRecord } =
		await import("../src/notion/local-portfolio-control-tower-live.js");
	const { pageIdentity, joinProjectPages, indexTruthProjects } =
		await import("../src/portfolio-audit/portfolio-truth.js");
	for (const [id, last_edited_time] of [
		[undefined, undefined],
		["a".repeat(32), undefined],
		["a".repeat(32), "   "],
		["a".repeat(32), "invalid"],
		["a".repeat(32), "2026-02-30T01:01:01Z"],
	] as const) {
		const page = {
			id,
			last_edited_time,
			parent: { data_source_id: projectSchema.id },
			in_trash: false,
			properties: {
				...baseFields,
				Name: {
					id: "title",
					type: "title",
					has_more: !id,
					title: Array.from({ length: id ? 25 : 1 }, (_, i) => ({
						plain_text: i ? "" : "Alpha",
					})),
				},
			},
		};
		const other = (char: string, title: string) => ({
			...page,
			id: char.repeat(32),
			properties: {
				...baseFields,
				Name: { type: "title", id: "title", title: [{ plain_text: title }] },
			},
		});
		const request = vi.fn().mockResolvedValueOnce({
			results: [page, other("b", "Alpha"), other("c", "Beta")],
			has_more: false,
		});
		const read = (mode?: "snapshot") =>
			fetchProjectInventory(
				direct(request, projectSchema),
				projectSchema.id,
				"Name",
				projectSchema,
				true,
				mode,
				buildLogId,
			);
		const pages = await read("snapshot");
		const [preview] = pages;
		expect(request).toHaveBeenCalledTimes(1);
		expect(preview).toMatchObject({ title: "Alpha", titlePartial: true });
		expect(pageIdentity(preview!)).toBeUndefined();
		expect(snapshotRecord(preview!)).toMatchObject({
			title: "Alpha",
			titleComplete: false,
		});
		const index = indexTruthProjects({
			projects: ["Alpha", "Beta"].map((name) => ({
				identity: { path: name, display_name: name, project_key: name },
			})),
		});
		expect(joinProjectPages(pages, index.lookup).map((m) => m.state)).toEqual([
			"unknown",
			"ambiguous",
			"matched",
		]);
		if (!id) {
			const anonymous = { ...other("a", "Alpha"), id: undefined };
			request.mockResolvedValueOnce({
				results: [anonymous, other("c", "Beta")],
				has_more: false,
			});
			const issued = await read("snapshot");
			expect(issued[0]?.titlePartial).toBeUndefined();
			expect(pageIdentity(issued[0]!)).toEqual({ title: "Alpha" });
			expect(
				joinProjectPages(issued, index.lookup).map((m) => m.state),
			).toEqual(["ambiguous", "matched"]);
			request.mockResolvedValueOnce({ results: [page], has_more: false });
			await expect(read()).rejects.toThrow(/Missing project page id/);
		} else {
			const client = Object.create(
				DirectNotionClient.prototype,
			) as DirectNotionClient;
			const revision = vi.fn().mockResolvedValue({
				id,
				parentDataSourceId: projectSchema.id,
				inTrash: false,
				properties: page.properties,
			});
			const hydrate = vi.fn().mockResolvedValue(page.properties.Name.title);
			Object.assign(client, {
				queryDataSourcePages: async () => ({
					results: [page],
					has_more: false,
				}),
				retrieveFullTitle: hydrate,
				retrievePageState: revision,
			});
			await expect(
				fetchProjectInventory(
					client,
					projectSchema.id,
					"Name",
					projectSchema,
					true,
				),
			).rejects.toThrow(/Project changed during title hydration/);
			expect(hydrate).toHaveBeenCalledTimes(1);
			expect(revision).toHaveBeenCalledTimes(1);
		}
	}
});

const mismatchedEmoji = (url: string) => ({
	type: "rich_text",
	id: "wrong",
	rich_text: [
		{
			type: "mention",
			plain_text: "Icon",
			mention: {
				type: "custom_emoji",
				custom_emoji: { id: "1".repeat(32), url },
			},
		},
	],
});
function supportedEmoji(url: string, change = false) {
	const cell = mismatchedEmoji(url);
	cell.id = "Project Key";
	if (change) cell.rich_text[0]!.mention.custom_emoji.id = "2".repeat(32);
	return cell;
}
test("only snapshot reads issue receipts and refresh must agree on raw selectors", async () => {
	const { fetchProjectInventory, snapshotPages } =
		await import("../src/notion/local-portfolio-control-tower-live.js");
	const client = Object.create(
		DirectNotionClient.prototype,
	) as DirectNotionClient;
	const id = "a".repeat(32);
	let supported = false,
		change = false;
	let emojiMismatch = false;
	const properties = (name: string) => ({
		...baseFields,
		Name: {
			type: "title",
			id: "title",
			title: Array.from({ length: 25 }, () => ({ plain_text: "a" })),
		},
		"Project Key": supported
			? supportedEmoji(name, change && name === "beta")
			: emojiMismatch
				? mismatchedEmoji(name)
				: { type: "select", id: "Project Key", select: { name } },
	});
	let revision = "   ",
		value = "alpha";
	const refresh = vi.fn(async () => ({
		id,
		parentDataSourceId: projectSchema.id,
		inTrash: false,
		lastEditedTime: revision,
		properties: properties(value),
	}));
	Object.assign(client, {
		queryDataSourcePages: async () => ({
			results: [
				{
					id,
					in_trash: false,
					parent: { data_source_id: projectSchema.id },
					properties: properties("alpha"),
					last_edited_time: revision,
				},
			],
			has_more: false,
		}),
		retrieveFullTitle: async () => properties("alpha").Name.title,
		retrieveDataSource: async () => withColumns("Project Key"),
		retrievePageState: refresh,
	});
	const read = (mode?: "snapshot") =>
		fetchProjectInventory(
			client,
			projectSchema.id,
			"Name",
			withColumns("Project Key"),
			true,
			mode,
			buildLogId,
		);
	const maintenance = await read();
	expect(() =>
		snapshotPages(maintenance, projectSchema.id, buildLogId),
	).toThrow(/requested source/);
	expect(refresh).toHaveBeenCalledTimes(2);
	revision = "2026-03-01T01:01:01Z";
	expect(
		snapshotPages(await read("snapshot"), projectSchema.id, buildLogId).pages,
	).toHaveLength(1);
	value = "beta";
	await expect(read("snapshot")).rejects.toThrow(
		/changed during title hydration/,
	);
	emojiMismatch = true;
	await expect(read("snapshot")).rejects.toThrow(
		/changed during title hydration/,
	);
	supported = true;
	await expect(read("snapshot")).resolves.toHaveLength(1);
	change = true;
	await expect(read("snapshot")).rejects.toThrow(
		/changed during title hydration/,
	);
});

test("snapshot ignores artwork but compares even unsupported database cells exactly", async () => {
	const { fetchProjectInventory } =
		await import("../src/notion/local-portfolio-control-tower-live.js");
	const file = (path: string, sig: string) => ({
		type: "files",
		files: [
			{
				type: "file",
				name: "same",
				file: { url: "https://example.invalid/" + path + "?revision=" + sig },
			},
		],
	});
	const link = (target: string) => ({
		type: "rich_text",
		rich_text: [
			{
				type: "text",
				plain_text: "same",
				href: "https://example.invalid/",
				text: {
					content: "same",
					link: { url: "https://example.invalid/" + target },
				},
			},
		],
	});
	for (const id of [undefined, "a".repeat(32)]) {
		const page = (cell: unknown) => ({
			id,
			parent: { data_source_id: projectSchema.id },
			in_trash: false,
			properties: {
				...baseFields,
				Name: { id: "title", type: "title", title: [] },
				"Project Key": cell,
			},
		});
		const read = (a: unknown, b: unknown, field?: string) => {
			const wrap = (v: unknown) =>
				field === "Attachment"
					? {
							...page(undefined),
							properties: { ...page(undefined).properties, Attachment: v },
						}
					: field
						? { ...page(undefined), [field]: v }
						: page(v);

			const request = vi
				.fn()
				.mockResolvedValueOnce({
					results: [wrap(a)],
					has_more: true,
					next_cursor: "next",
				})
				.mockResolvedValueOnce({ results: [], has_more: false })
				.mockResolvedValueOnce({ results: [wrap(b)], has_more: false });
			return fetchProjectInventory(
				direct(request, withColumns("Project Key")),
				projectSchema.id,
				"Name",
				withColumns("Project Key"),
				true,
				"snapshot",
				buildLogId,
			);
		};
		if (!id)
			for (const field of ["cover", "icon"]) {
				const attachment = (path: string, sig: string) => ({
					...file(path, sig).files[0],
				});
				await expect(
					read(attachment("one", "old"), attachment("one", "new"), field),
				).resolves.toHaveLength(1);
				await expect(
					read(attachment("one", "old"), attachment("two", "new"), field),
				).resolves.toHaveLength(1);
			}
		if (!id) {
			const emoji = (id: string, url: string) => ({
				type: "custom_emoji",
				custom_emoji: { id: id.repeat(32), url },
			});
			await expect(
				read(emoji("1", "old"), emoji("1", "new"), "icon"),
			).resolves.toHaveLength(1);
			await expect(
				read(emoji("1", "old"), emoji("2", "new"), "icon"),
			).resolves.toHaveLength(1);
		}
		await expect(
			read(file("folder/../report.pdf", "old"), file("report.pdf", "new")),
		).rejects.toThrow(/changed during pagination/);
		const rotated = read(supportedEmoji("a"), supportedEmoji("b"));
		if (id) await expect(rotated).resolves.toHaveLength(1);
		else await expect(rotated).rejects.toThrow(/changed during pagination/);
		await expect(
			read(supportedEmoji("a"), supportedEmoji("b", true)),
		).rejects.toThrow(/changed during pagination/);
		if (!id) {
			await expect(
				read(file("one", "a"), file("one", "a"), "Attachment"),
			).resolves.toHaveLength(1);
			await expect(
				read(file("one", "a"), file("one", "b"), "Attachment"),
			).rejects.toThrow(/changed during pagination/);
		}
		const policy = (v: string) => ({
			type: "files",
			files: [
				{ file: { url: "https://example.invalid/download?policy=" + v } },
			],
		});
		await expect(
			read(mismatchedEmoji("a"), mismatchedEmoji("b")),
		).rejects.toThrow(/changed during pagination/);
		await expect(read(policy("alpha"), policy("beta"))).rejects.toThrow(
			/changed during pagination/,
		);
		await expect(read(file("one", "old"), file("one", "new"))).rejects.toThrow(
			/changed during pagination/,
		);
		await expect(read(file("one", "old"), file("two", "new"))).rejects.toThrow(
			/changed during pagination/,
		);
		await expect(read(link("one"), link("two"))).rejects.toThrow(
			/changed during pagination/,
		);
	}
});

test("unread selector status cannot authorize a match or hide a changed payload", async () => {
	const { fetchProjectInventory } =
		await import("../src/notion/local-portfolio-control-tower-live.js");
	const { pageIdentity } =
		await import("../src/portfolio-audit/portfolio-truth.js");
	const request = vi.fn();
	const schema = withColumns("Project Key");
	const read = () =>
		fetchProjectInventory(
			direct(request, schema),
			schema.id,
			"Name",
			schema,
			true,
			"snapshot",
			buildLogId,
		);
	const row = (reason: string) => ({
		id: "a".repeat(32),
		parent: { data_source_id: schema.id },
		in_trash: false,
		properties: {
			...baseFields,
			Name: { type: "title", id: "title", title: [{ plain_text: "Unique" }] },
			"Project Key": {
				id: "Project Key",
				type: "rich_text",
				rich_text: [],
				request_status: { type: "incomplete", incomplete_reason: reason },
			},
		},
	});
	const mixed = (name: string) => {
		const item = row("unused");
		return {
			...item,
			properties: {
				...item.properties,
				"Project Key": {
					id: "Project Key",
					type: "rich_text",
					rich_text: [],
					select: { name },
				},
			},
		};
	};
	for (const next of ["first", "second"]) {
		request
			.mockResolvedValueOnce({
				results: [mixed("first")],
				has_more: true,
				next_cursor: "more",
			})
			.mockResolvedValueOnce({ results: [], has_more: false })
			.mockResolvedValueOnce({ results: [mixed(next)], has_more: false });
		if (next === "first")
			expect(pageIdentity((await read())[0]!)).toBeUndefined();
		else await expect(read()).rejects.toThrow(/changed during pagination/);
	}
	const selected = (id: string, name: string) => {
		const page = row("same");
		return {
			...page,
			properties: {
				...page.properties,
				"Current State": { id: "state", type: "select", select: { id, name } },
			},
		};
	};
	for (const second of [selected("2", "Paused"), selected("1", "Paused ")]) {
		request
			.mockResolvedValueOnce({
				results: [selected("1", "Paused")],
				has_more: true,
				next_cursor: "more",
			})
			.mockResolvedValueOnce({ results: [], has_more: false })
			.mockResolvedValueOnce({ results: [second], has_more: false });
		await expect(read()).rejects.toThrow(/snapshot field/);
	}
	for (const [start, ok] of [
		["2026-03-08T02:30:00", false],
		["2026-03-08T03:00:00", true],
		["2026-11-01T01:30:00", false],
	] as const) {
		const page = row("same");
		const properties = {
			...page.properties,
			"Last Active": {
				...baseFields["Last Active"],
				date: { start, time_zone: "America/Los_Angeles" },
			},
		};
		request.mockResolvedValueOnce({
			results: [{ ...page, properties }],
			has_more: false,
		});
		if (ok) await expect(read()).resolves.toHaveLength(1);
		else await expect(read()).rejects.toThrow(/snapshot field/);
	}
	const dated = (end: string) => {
		const page = row("same");
		return {
			...page,
			properties: {
				...page.properties,
				"Last Active": {
					...baseFields["Last Active"],
					date: { start: "2026-02-03", end },
				},
			},
		};
	};
	request.mockResolvedValueOnce({
		results: [dated("2026-02-02")],
		has_more: false,
	});
	await expect(read()).rejects.toThrow(/snapshot field/);
	request.mockResolvedValueOnce({
		results: [dated("2026-02-03")],
		has_more: false,
	});
	await expect(read()).resolves.toHaveLength(1);
	request
		.mockResolvedValueOnce({
			results: [dated("2026-02-04")],
			has_more: true,
			next_cursor: "more",
		})
		.mockResolvedValueOnce({ results: [], has_more: false })
		.mockResolvedValueOnce({ results: [dated("2026-02-05")], has_more: false });
	await expect(read()).rejects.toThrow(/changed during pagination/);
	for (const next of ["same", "different"]) {
		request
			.mockResolvedValueOnce({
				results: [row("same")],
				has_more: true,
				next_cursor: "more",
			})
			.mockResolvedValueOnce({ results: [], has_more: false })
			.mockResolvedValueOnce({ results: [row(next)], has_more: false });
		if (next === "same")
			expect(pageIdentity((await read())[0]!)).toBeUndefined();
		else await expect(read()).rejects.toThrow(/changed during pagination/);
	}
});

test("matching session totals cannot override incomplete property status", async () => {
	const { fetchProjectInventory } =
		await import("../src/notion/local-portfolio-control-tower-live.js");
	const request = vi.fn();
	const warning = { request_status: { type: "incomplete" } };
	const sessions = baseFields["Build Sessions"],
		count = baseFields["Build Session Count"];
	for (const fields of [
		{
			"Build Session Count": {
				...count,
				rollup: { ...count.rollup, array: [] },
			},
		},
		{ "Build Sessions": { ...sessions, ...warning } },
		{ "Build Session Count": { ...count, ...warning } },
		{
			"Build Session Count": {
				...count,
				rollup: { ...count.rollup, ...warning },
			},
		},
		{
			"Build Sessions": {
				...sessions,
				relation: [{ id: "a".repeat(32), ...warning }],
			},
			"Build Session Count": {
				...count,
				rollup: { ...count.rollup, number: 1 },
			},
		},
	]) {
		request.mockResolvedValueOnce({
			results: [
				{
					id: "a".repeat(32),
					parent: { data_source_id: projectSchema.id },
					in_trash: false,
					properties: {
						...baseFields,
						...fields,
						Name: {
							type: "title",
							id: "title",
							title: [{ plain_text: "Unique" }],
						},
					},
				},
			],
			has_more: false,
		});
		await expect(
			fetchProjectInventory(
				direct(request, projectSchema),
				projectSchema.id,
				"Name",
				projectSchema,
				true,
				"snapshot",
				buildLogId,
			),
		).rejects.toThrow(/snapshot count/);
	}
});

test("receipt binds the build log and verifies the full session set and blocker", async () => {
	const { fetchProjectInventory, snapshotPages, snapshotRecord } =
		await import("../src/notion/local-portfolio-control-tower-live.js");
	const id = "a".repeat(32),
		revision = "2026-01-01T00:00:00Z";
	const members = Array.from({ length: 26 }, (_, i) =>
		(i + 1).toString(16).padStart(32, "0"),
	);
	const text = (plain_text: string) => ({
		plain_text,
		type: "text",
		text: { content: plain_text },
	});
	const properties = {
		...baseFields,
		"Related Research Count": {
			type: "rollup",
			rollup: { type: "number", number: 7 },
		},
		Name: { type: "title", id: "title", title: [text("Project")] },
		"Build Sessions": {
			id: "sessions",
			type: "relation",
			has_more: true,
			relation: members.slice(0, 25).map((id) => ({ id })),
		},
		"Build Session Count": {
			...baseFields["Build Session Count"],
			rollup: { type: "number", function: "count", number: 25 },
		},
		"Biggest Blocker": {
			...baseFields["Biggest Blocker"],
			has_more: true,
			rich_text: [text("before")],
		},
	};
	const queryDataSourcePages = vi
		.fn()
		.mockResolvedValue({ results: [], has_more: false });
	const retrieveDataSource = vi.fn().mockResolvedValue(projectSchema);
	let url = "";
	const retrieveSessionIds = vi.fn();
	const client = Object.create(
		DirectNotionClient.prototype,
	) as DirectNotionClient;
	Object.assign(client, {
		retrieveDataSource,
		queryDataSourcePages,
		retrieveSessionIds,
		retrieveRollupCount: async () => 26,
		retrieveRichTextIdentity: async () => [text("before"), text("after")],
		retrievePageState: async () => ({
			url,
			id,
			inTrash: false,
			parentDataSourceId: projectSchema.id,
			lastEditedTime: revision,
			properties,
		}),
	});
	const read = (expected = buildLogId) =>
		fetchProjectInventory(
			client,
			projectSchema.id,
			"Name",
			projectSchema,
			true,
			"snapshot",
			expected,
		);
	const wrong = "7".repeat(32);
	const mapped = Object.create(
		DirectNotionClient.prototype,
	) as DirectNotionClient;
	const requestJson = vi.fn();
	Object.assign(mapped, { http: { requestJson } });
	for (const rollup_property_id of ["title", "other"]) {
		const schema = structuredClone(projectSchema);
		Object.assign(schema.properties["Build Session Count"].rollup, {
			rollup_property_id,
		});
		requestJson.mockResolvedValueOnce({
			...schema,
			properties: { ...schema.properties, ...rawOptions() },
		});
	}
	const first = await mapped.retrieveDataSource(projectSchema.id);
	retrieveDataSource
		.mockResolvedValueOnce(first)
		.mockResolvedValueOnce(await mapped.retrieveDataSource(projectSchema.id));
	await expect(
		fetchProjectInventory(
			client,
			projectSchema.id,
			"Name",
			first,
			true,
			"snapshot",
			buildLogId,
		),
	).rejects.toThrow(/schema changed/);
	expect(queryDataSourcePages).toHaveBeenCalledTimes(1);
	queryDataSourcePages.mockClear();
	await expect(read(wrong)).rejects.toThrow(/build log target/);
	expect(queryDataSourcePages).not.toHaveBeenCalled();
	const redirected = structuredClone(projectSchema);
	redirected.properties["Build Sessions"].relation.data_source_id = wrong;
	retrieveDataSource.mockResolvedValueOnce(redirected);
	await expect(read()).rejects.toThrow(/schema changed/);
	expect(queryDataSourcePages).not.toHaveBeenCalled();
	retrieveDataSource
		.mockResolvedValueOnce(projectSchema)
		.mockResolvedValueOnce(redirected);
	await expect(read()).rejects.toThrow(/schema changed/);
	const live = {
		...projectSchema,
		title: "Projects",
		titlePropertyName: "Name",
		properties: Object.fromEntries(
			Object.entries(projectSchema.properties).map(([name, col]) => [
				name,
				{ ...col, name, writable: col.type !== "rollup" },
			]),
		),
	};
	retrieveDataSource.mockResolvedValue(live);
	const empty = await read();
	expect(() => snapshotPages(empty, projectSchema.id, wrong)).toThrow(
		/requested source/,
	);
	queryDataSourcePages.mockResolvedValue({
		results: [
			{
				id,
				in_trash: false,
				last_edited_time: revision,
				parent: { data_source_id: projectSchema.id },
				properties,
			},
		],
		has_more: false,
	});
	const countProbe = vi.fn().mockResolvedValue(26);
	Object.assign(client, { retrieveRollupCount: countProbe });
	retrieveSessionIds.mockResolvedValue(members);
	properties["Build Session Count"].rollup.number = 0;
	await expect(read()).rejects.toThrow(/Contradictory snapshot count/);
	expect(countProbe).not.toHaveBeenCalled();
	expect(retrieveSessionIds).not.toHaveBeenCalled();
	properties["Build Session Count"].rollup.number = 27;
	countProbe.mockResolvedValue(28);
	retrieveSessionIds.mockResolvedValue([
		...members,
		"a".repeat(32),
		"b".repeat(32),
	]);
	await expect(read()).rejects.toThrow(/Contradictory snapshot count/);
	expect(retrieveSessionIds).not.toHaveBeenCalled();
	properties["Build Session Count"].rollup.number = 28;
	await expect(read()).resolves.toHaveLength(1);
	countProbe.mockResolvedValue(26);
	properties["Build Session Count"].rollup.number = 25;
	retrieveSessionIds.mockReset();
	const mixed = {
		...properties,
		"Needs Review": {
			...baseFields["Needs Review"],
			status: { name: "Other" },
		},
	};
	queryDataSourcePages.mockResolvedValueOnce({
		results: [
			{
				id,
				in_trash: false,
				last_edited_time: revision,
				parent: { data_source_id: projectSchema.id },
				properties: mixed,
			},
		],
		has_more: false,
	});
	await expect(read()).rejects.toThrow(/snapshot field/);
	const mismatch = {
		...properties,
		"Build Sessions": {
			...baseFields["Build Sessions"],
			relation: [{ id: members[0] }],
		},
		"Build Session Count": baseFields["Build Session Count"],
	};
	const retrieveRollupCount = vi.fn().mockResolvedValueOnce(1);
	const refresh = vi.fn().mockResolvedValue({
		...(await client.retrievePageState(id)),
		properties: mismatch,
	});
	const original = client.retrievePageState;
	Object.assign(client, { retrieveRollupCount, retrievePageState: refresh });
	queryDataSourcePages.mockResolvedValueOnce({
		results: [
			{
				id,
				in_trash: false,
				last_edited_time: revision,
				parent: { data_source_id: projectSchema.id },
				properties: mismatch,
			},
		],
		has_more: false,
	});
	await expect(read()).rejects.toThrow(/Contradictory snapshot count/);
	expect(retrieveRollupCount).not.toHaveBeenCalled();
	expect(refresh).not.toHaveBeenCalled();
	Object.assign(client, {
		retrieveRollupCount: async () => 26,
		retrievePageState: original,
	});
	retrieveSessionIds.mockResolvedValue(members);
	Object.assign(client, {
		retrievePageState: async () => ({
			...(await original(id)),
			properties: mixed,
		}),
	});
	await expect(read()).rejects.toThrow(/snapshot field/);
	for (const spelling of ["A:C", "other"]) {
		Object.assign(client, {
			retrievePageState: async () => ({
				...(await original(id)),
				properties: {
					...properties,
					"Build Session Count": {
						...properties["Build Session Count"],
						id: spelling,
					},
				},
			}),
		});
		if (spelling === "A:C") await expect(read()).resolves.toHaveLength(1);
		else await expect(read()).rejects.toThrow(/snapshot count/);
	}
	Object.assign(client, { retrievePageState: original });
	const ref = (plain_text: string, id?: string) => ({
		plain_text,
		type: "mention",
		mention: { type: "page", page: { id } },
	});
	const prefix = Array.from({ length: 25 }, () => ref("A", id));
	const blocker = properties["Biggest Blocker"];
	const previous = client.retrieveRichTextIdentity;
	const saved = blocker.rich_text;
	Object.assign(client, {
		retrieveRichTextIdentity: async () => [
			...prefix,
			ref("different", id),
			text("tail"),
		],
	});
	for (const target of [id, undefined]) {
		Object.assign(blocker, { rich_text: [...prefix, ref("Untitled", target)] });
		if (target)
			await expect(read()).rejects.toThrow(
				/blocker preview|Inconsistent project title/,
			);
		else await expect(read()).resolves.toHaveLength(1);
	}
	blocker.rich_text = saved;
	Object.assign(client, { retrieveRichTextIdentity: previous });
	url = "https://example.invalid/other";
	await expect(read()).rejects.toThrow(/changed during title hydration/);
	url = "";
	const withPreview = (preview: string[], url?: unknown) => ({
		results: [
			{
				id,
				url,
				in_trash: false,
				last_edited_time: revision,
				parent: { data_source_id: projectSchema.id },
				properties: {
					...properties,
					"Build Sessions": {
						...properties["Build Sessions"],
						relation: preview.map((id) => ({ id })),
					},
				},
			},
		],
		has_more: false,
	});
	queryDataSourcePages.mockResolvedValueOnce(withPreview(members.slice(1), {}));
	await expect(read()).rejects.toThrow(/page URL/);
	queryDataSourcePages.mockResolvedValueOnce(
		withPreview(members.slice(1).reverse()),
	);
	const row = snapshotPages(await read(), projectSchema.id, buildLogId)
		.pages[0]!;
	expect(snapshotRecord(row)).not.toHaveProperty("relatedResearchCount");
	expect(() =>
		snapshotRecord({
			...row,
			properties: {
				...row.properties,
				Name: { type: "title", has_more: true, title: [text("Part")] },
			},
		}),
	).toThrow(/Unverified snapshot page/);
	expect(JSON.parse(JSON.stringify(snapshotRecord(row))).url).toBe("");
	expect(snapshotRecord(row)).toMatchObject({
		buildSessionCount: 26,
		biggestBlocker: "beforeafter",
	});
	retrieveSessionIds
		.mockResolvedValueOnce(members)
		.mockResolvedValueOnce([...members.slice(0, 25), "b".repeat(32)]);
	await expect(read()).rejects.toThrow(/changed during pagination/);
});

test("schema bindings and duplicate detection use the property endpoint spelling", async () => {
	const { fetchProjectInventory } =
		await import("../src/notion/local-portfolio-control-tower-live.js");
	const schema = structuredClone(projectSchema);
	schema.properties["Build Sessions"].id = "A%3AB";
	schema.properties["Build Session Count"].rollup.relation_property_id = "A:B";
	const query = vi.fn();
	const read = () =>
		fetchProjectInventory(
			direct(query, schema),
			schema.id,
			"Name",
			schema,
			true,
			"snapshot",
			buildLogId,
		);
	const page = {
		id: "a".repeat(32),
		parent: { data_source_id: schema.id },
		in_trash: false,
		properties: {
			...baseFields,
			Name: { type: "title", id: "title", title: [{ plain_text: "Unique" }] },
			"Build Sessions": { ...baseFields["Build Sessions"], id: "A:B" },
		},
	};
	query.mockResolvedValueOnce({ results: [page], has_more: false });
	await expect(read()).resolves.toHaveLength(1);
	query.mockResolvedValueOnce({
		results: [
			{
				...page,
				properties: {
					...page.properties,
					Duplicate: { id: "A%3AB", type: "checkbox", checkbox: false },
				},
			},
		],
		has_more: false,
	});
	await expect(read()).rejects.toThrow(/count relation/);
	schema.properties["Needs Review"].id = "A:B";
	await expect(read()).rejects.toThrow(/duplicate project schema/);
});

test("unsupported selector schema remains opaque even if a row looks empty", async () => {
	const { fetchProjectInventory } =
		await import("../src/notion/local-portfolio-control-tower-live.js");
	const { pageIdentity } =
		await import("../src/portfolio-audit/portfolio-truth.js");
	const schema = {
		...projectSchema,
		properties: {
			...projectSchema.properties,
			"Project Key": { id: "key", type: "unsupported" },
		},
	};
	const query = vi.fn().mockResolvedValue({
		has_more: false,
		results: [
			{
				id: "a".repeat(32),
				parent: { data_source_id: schema.id },
				in_trash: false,
				properties: {
					...baseFields,
					Name: {
						type: "title",
						id: "title",
						title: [{ plain_text: "Unique" }],
					},
					"Project Key": { id: "key", type: "rich_text", rich_text: [] },
				},
			},
		],
	});
	const client = direct(query, schema);
	const read = () =>
		fetchProjectInventory(
			client,
			schema.id,
			"Name",
			schema,
			true,
			"snapshot",
			buildLogId,
		);
	expect(pageIdentity((await read())[0]!)).toBeUndefined();
	Object.assign(client, {
		retrieveDataSource: vi
			.fn()
			.mockResolvedValueOnce(schema)
			.mockResolvedValueOnce(withColumns("Project Key")),
	});
	await expect(read()).rejects.toThrow(/schema changed/);
});

test("single-page receipt compares live option IDs and labels after enumeration", async () => {
	const { fetchProjectInventory } =
		await import("../src/notion/local-portfolio-control-tower-live.js");
	for (const type of ["select", "status"]) {
		const schema = (name: string) => ({
			...projectSchema,
			properties: {
				...projectSchema.properties,
				...rawOptions(),
				"Current State": {
					id: "state",
					type,
					[type]: { options: [{ id: "state-id", name }] },
				},
			},
		});
		const client = Object.create(
			DirectNotionClient.prototype,
		) as DirectNotionClient;
		const requestJson = vi
			.fn()
			.mockResolvedValueOnce(schema("Active"))
			.mockResolvedValueOnce(schema("Active"))
			.mockResolvedValueOnce(schema("Paused"));
		const queryDataSourcePages = vi.fn().mockResolvedValue({
			results: [
				{
					id: "1".repeat(32),
					parent: { data_source_id: projectSchema.id },
					in_trash: false,
					properties: {
						...baseFields,
						Name: {
							type: "title",
							id: "title",
							title: [{ plain_text: "Same" }],
						},
						"Current State": {
							id: "state",
							type,
							[type]: { id: "state-id", name: "Active" },
						},
					},
				},
			],
			has_more: false,
		});
		Object.assign(client, { http: { requestJson }, queryDataSourcePages });
		const first = await client.retrieveDataSource(projectSchema.id);
		expect(first.properties["Current State"]?.selectionOptions).toEqual([
			{ id: "state-id", name: "Active" },
		]);
		await expect(
			fetchProjectInventory(
				client,
				projectSchema.id,
				"Name",
				first,
				true,
				"snapshot",
				buildLogId,
			),
		).rejects.toThrow(/schema changed/);
		expect(queryDataSourcePages).toHaveBeenCalledTimes(1);
		const absent = schema("Active");
		Reflect.deleteProperty(absent.properties["Current State"], type);
		requestJson.mockResolvedValue(absent);
		const missing = await client.retrieveDataSource(projectSchema.id);
		expect(missing.properties["Current State"]).toMatchObject({
			unsupported: true,
		});
		queryDataSourcePages.mockClear();
		await expect(
			fetchProjectInventory(
				client,
				projectSchema.id,
				"Name",
				missing,
				true,
				"snapshot",
				buildLogId,
			),
		).rejects.toThrow(/Missing snapshot column/);
		expect(queryDataSourcePages).not.toHaveBeenCalled();
	}
});
