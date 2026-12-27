import { test, expect, vi } from "vitest";
import {
	readBuildSources,
	completeRanking,
} from "../src/notion/build-source-reader.js";
const source = "11111111-1111-4111-8111-111111111111",
	project = "22222222-2222-4222-8222-222222222222",
	other = "33333333-3333-4333-8333-333333333333",
	at = "2026-02-01T12:00:00Z";
const row = {
	object: "page",
	id: "44444444-4444-4444-8444-444444444444",
	parent: { type: "data_source_id", data_source_id: source },
	last_edited_time: at,
	properties: {
		"Local Project": {
			type: "relation",
			relation: [{ id: project }],
			has_more: false,
		},
		"Session Date": { type: "date", date: { start: "2026-01-02", end: null } },
	},
};
const read = (...responses: unknown[]) =>
	readBuildSources(
		{ request: vi.fn(async () => responses.shift()) } as never,
		source,
	);
const page = (result: unknown) => ({
	object: "list",
	results: [result],
	has_more: false,
	next_cursor: null,
});
test("complete source inventory requires a terminal cursor and consistent lifecycle", async () => {
	const first = {
		object: "list",
		has_more: true,
		next_cursor: "a",
		results: [],
	};
	for (const flags of [
		{ archived: false },
		{ in_trash: false },
		{ archived: false, in_trash: false },
	]) {
		const pages = await read(first, page({ ...row, ...flags }));
		expect(pages).toHaveLength(1);
		expect(completeRanking(project, pages, [], at)).toBe(true);
	}
	for (const bad of [
		{},
		{ in_trash: true },
		{ archived: true, in_trash: false },
		{ archived: 0 },
		{ archived: false, parent: { ...row.parent, data_source_id: other } },
		{ in_trash: false, last_edited_time: "" },
	])
		await expect(read(page({ ...row, ...bad }))).rejects.toThrow();
	for (const broken of [
		{ ...first, next_cursor: null },
		first,
		{ ...first, has_more: false },

		{ object: "list", has_more: false },
	])
		await expect(read(first, broken)).rejects.toThrow();
	await expect(
		read(first, {
			object: "list",
			results: [],
			has_more: false,
			next_cursor: null,
			request_status: { type: "incomplete" },
		}),
	).rejects.toThrow(/Incomplete build inventory/);
	const valid = { ...row, archived: false };
	await expect(
		read({ ...first, results: [valid] }, page(valid)),
	).rejects.toThrow(/Duplicate/);
});
test("incomplete linked workflows veto only affected projects unless membership itself is partial", async () => {
	const builds = await read(page({ ...row, in_trash: false }));
	const properties = {
		...row.properties,
		"Signal Type": { type: "select", select: { name: "Workflow Run" } },
		"Occurred At": { type: "date", date: { start: "2026-01-15", end: null } },
	};
	for (const name of ["Occurred At", "Signal Type"] as const) {
		const events = await read(
			page({
				...row,
				archived: false,
				properties: {
					...properties,
					[name]: { ...properties[name], incomplete: true },
				},
			}),
		);
		expect(completeRanking(project, builds, events, at)).toBe(false);
		expect(completeRanking(other, builds, events, at)).toBe(true);
	}
	const hidden = await read(
		page({
			...row,
			archived: false,
			properties: {
				...properties,
				"Local Project": { ...properties["Local Project"], has_more: true },
			},
		}),
	);
	expect(completeRanking(other, builds, hidden, at)).toBe(false);
});
test("requires the terminal cursor and passes each request cursor to the same source", async () => {
	const first = {
		object: "list",
		has_more: true,
		results: [],
		next_cursor: "a",
	};
	await expect(
		read(first, { object: "list", has_more: false, results: [] }),
	).rejects.toThrow(/cursor/);
	const request = vi.fn().mockResolvedValueOnce(first).mockResolvedValueOnce({
		object: "list",
		has_more: false,
		results: [],
		next_cursor: null,
	});
	expect(await readBuildSources({ request } as never, source)).toEqual([]);
	const query = {
		path: "data_sources/" + source + "/query",
		method: "post",
		body: { page_size: 100 },
	};
	expect(request.mock.calls).toEqual([
		[query],
		[{ ...query, body: { page_size: 100, start_cursor: "a" } }],
	]);
});

test("user column names are not envelope markers and cell-level continuation prevents ranking", async () => {
	const properties = {
		...row.properties,
		incomplete: { type: "checkbox", checkbox: true },
		unsupported: { type: "checkbox", checkbox: false },
		"Signal Type": { type: "select", select: { name: "Workflow Run" } },
		"Occurred At": { type: "date", date: { start: "2026-01-21", end: null } },
	};
	const rows = await read(page({ ...row, archived: false, properties }));
	expect(completeRanking(project, rows, [], at)).toBe(true);
	expect(completeRanking(project, [], rows, at)).toBe(true);
	for (const name of ["Session Date", "Occurred At", "Signal Type"] as const)
		for (const has_more of [true, null, "false"]) {
			const affected = await read(
				page({
					...row,
					archived: false,
					properties: {
						...properties,
						[name]: { ...properties[name], has_more },
					},
				}),
			);
			const complete = (owner: string) =>
				name === "Session Date"
					? completeRanking(owner, affected, [], at)
					: completeRanking(owner, [], affected, at);
			expect(complete(project)).toBe(false);
			expect(complete(other)).toBe(true);
		}
});

test("requires page and list kinds and rejects conflicting relation evidence", async () => {
	const valid = { ...row, archived: false };
	for (const object of [undefined, "block"]) {
		await expect(read({ ...page(valid), object })).rejects.toThrow(/inventory/);
		await expect(read(page({ ...valid, object }))).rejects.toThrow(/row/);
	}
	const broken = await read(
		page({
			...valid,
			properties: {
				...row.properties,
				"Local Project": {
					...row.properties["Local Project"],
					relation: [],
					select: null,
				},
			},
		}),
	);
	for (const owner of [project, other])
		expect(completeRanking(owner, broken, [], at)).toBe(false);
});
test("checks supplied session dates before considering creation-time evidence", async () => {
	const valid = "2026-01-31T22:00:00-08:00",
		future = "2026-02-01T12:00:00.0001Z";
	const dated = (start: string) => ({ start, end: null });
	for (const [date, created_time, expected] of [
		[dated("invalid"), valid, false],
		[dated("2026-02-30"), valid, false],
		[dated(future), valid, false],
		[dated(valid), undefined, true],
		[null, valid, true],
		[null, undefined, false],
		[null, "invalid", false],
		[null, "2026-01-01", false],
		[null, future, false],
	] as const) {
		const builds = await read(
			page({
				...row,
				archived: false,
				created_time,
				properties: {
					...row.properties,
					"Session Date": { type: "date", date },
				},
			}),
		);
		expect(completeRanking(project, builds, [], at)).toBe(expected);
		expect(completeRanking(other, builds, [], at)).toBe(true);
	}
});

test("nested markers override plausible signal names, dates and relation IDs", async () => {
	const check = async (
		properties: Record<string, unknown>,
		linked: boolean,
		otherAllowed = true,
	) => {
		const events = await read(page({ ...row, archived: false, properties }));
		expect(completeRanking(project, [], events, at)).toBe(linked);
		expect(completeRanking(other, [], events, at)).toBe(otherAllowed);
	};
	const signal = (name: string) => ({
		...row.properties,
		"Signal Type": { type: "select", select: { name } },
	});
	await check(signal("Other"), true);
	await check(
		{
			...row.properties,
			"Signal Type": {
				type: "select",
				select: { name: "Other", incomplete: true },
			},
		},
		false,
	);
	for (const marker of [
		{ incomplete: true },
		{ unsupported: true },
		{ request_status: { type: "incomplete" } },
	]) {
		await check(
			{
				...signal("Workflow Run"),
				"Occurred At": {
					type: "date",
					date: { start: "2026-01-31", end: null, ...marker },
				},
			},
			false,
		);
		await check(
			{
				...signal("Other"),
				"Local Project": {
					type: "relation",
					has_more: false,
					relation: [{ id: project, ...marker }],
				},
			},
			false,
			false,
		);
	}
});

test("membership is observed before filtering and creation cannot follow the edit", async () => {
	const late = await read(
		page({
			...row,
			archived: false,
			last_edited_time: "2026-02-01T12:00:00.000001Z",
			properties: {
				...row.properties,
				"Local Project": { ...row.properties["Local Project"], relation: [] },
			},
		}),
	);
	expect(completeRanking(project, late, [], at)).toBe(false);
	expect(completeRanking(project, [], late, at)).toBe(false);
	for (const [created_time, expected] of [
		["2026-01-05T01:00:00-08:00", true],
		["2026-01-05T09:00:00.0001Z", false],
	] as const) {
		const builds = await read(
			page({
				...row,
				archived: false,
				last_edited_time: "2026-01-05T09:00:00Z",
				created_time,
				properties: {
					...row.properties,
					"Session Date": { type: "date", date: null },
				},
			}),
		);
		expect(completeRanking(project, builds, [], at)).toBe(expected);
		expect(completeRanking(other, builds, [], at)).toBe(true);
	}
});
