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
	type: "page_or_data_source",
	page_or_data_source: {},
	results: [result],
	has_more: false,
	next_cursor: null,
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

test("conflicting relations veto all membership", async () => {
	const valid = { ...row, archived: false };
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
				created_time: valid,
				properties: {
					...row.properties,
					"Session Date": { type: "date", date },
				},
			}),
		);
		// Check the ranking boundary independently of transport validation.
		const candidates = builds.map((build) => ({
			...build,
			createdTime: created_time,
		}));
		expect(completeRanking(project, candidates, [], at)).toBe(expected);
		expect(completeRanking(other, candidates, [], at)).toBe(true);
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
test("named zones cannot override an explicit source instant", async () => {
	for (const time_zone of [null, "America/Los_Angeles", "UTC", "", false]) {
		const date = { start: "2026-02-01T08:00:00Z", end: null, time_zone };
		const rows = await read(
			page({
				...row,
				archived: false,
				properties: {
					...row.properties,
					"Session Date": { type: "date", date },
					"Signal Type": { type: "select", select: { name: "Workflow Run" } },
					"Occurred At": { type: "date", date },
				},
			}),
		);
		for (const [builds, events] of [
			[rows, []],
			[[], rows],
		] as const) {
			expect(completeRanking(project, [...builds], [...events], at)).toBe(
				time_zone === null,
			);
			expect(completeRanking(other, [...builds], [...events], at)).toBe(true);
		}
	}
});
