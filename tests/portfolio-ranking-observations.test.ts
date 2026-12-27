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
