import { test, expect } from "vitest";
import { rankingObservations } from "../src/notion/ranking-observations.js";
const a = "1".repeat(32),
	b = "2".repeat(32);
const row = (id: string, project: string, day: string) => ({
	id,
	title: "",
	url: "",
	lastEditedTime: "2024-01-10T12:00:00Z",
	properties: {
		"Local Project": {
			type: "relation",
			id: "related",
			relation: [{ id: project }],
			has_more: false,
		},
		"Occurred At": {
			type: "date",
			id: "date",
			date: { start: day, end: null },
		},
		"Session Date": {
			type: "date",
			id: "session",
			date: { start: day, end: null },
		},
	},
});
for (const kind of ["session", "event"] as const)
	test(
		kind + " disputes survive stale readback and stay local to affected owners",
		() => {
			const first = row("3".repeat(32), a, "2024-01-01"),
				second = row("4".repeat(32), b, "2024-01-02"),
				newer = row("5".repeat(32), b, "2024-01-05");
			const initial = [first, second];
			for (const fresh of [
				[...initial, newer],
				[first],
				[first, { ...newer, id: second.id }],
			]) {
				const history = rankingObservations(initial, kind);
				history.observe([second, first]);
				expect(history.conflicts(b)).toBe(false);
				history.observe(fresh);
				history.observe(initial);
				expect(history.conflicts(a)).toBe(false);
				expect(history.conflicts(b)).toBe(true);
			}
			const history = rankingObservations(initial, kind);
			history.observe([
				first,
				{
					...second,
					properties: {
						...second.properties,
						"Local Project": first.properties["Local Project"],
					},
				},
			]);
			expect(history.conflicts(a)).toBe(true);
			expect(history.conflicts(b)).toBe(true);
			const duplicate = rankingObservations(initial, kind);
			duplicate.observe([...initial, second]);
			expect(duplicate.conflicts(a)).toBe(true);
		},
	);
test("each ranking field independently vetoes only its source and owner", () => {
	const initial = row("3".repeat(32), a, "2024-01-01"),
		other = row("4".repeat(32), b, "2024-01-01");
	const updated = row(initial.id, a, "2024-01-05");
	for (const [field, value, kind] of [
		["Session Date", updated.properties["Session Date"], "session"],
		["Occurred At", updated.properties["Occurred At"], "event"],
		[
			"Signal Type",
			{ type: "select", select: { id: "option", name: "Run" } },
			"event",
		],
		["createdTime", "2024-01-01T09:00:00Z", "session"],
	] as const) {
		for (const source of ["session", "event"] as const) {
			const tracker = rankingObservations([initial, other], source);
			tracker.observe([
				field === "createdTime"
					? { ...initial, createdTime: value }
					: {
							...initial,
							properties: { ...initial.properties, [field]: value },
						},
				other,
			]);
			expect(tracker.conflicts(a)).toBe(source === kind);
			expect(tracker.conflicts(b)).toBe(false);
		}
	}
	for (const malformed of [
		{ ...initial, id: "bad" },
		{
			...initial,
			properties: {
				...initial.properties,
				"Local Project": {
					...initial.properties["Local Project"],
					relation: [{ id: "bad" }],
				},
			},
		},
	]) {
		const tracker = rankingObservations([initial, other], "event");
		tracker.observe([malformed, other]);
		tracker.observe([initial, other]);
		expect(tracker.conflicts(b)).toBe(true);
	}
});
