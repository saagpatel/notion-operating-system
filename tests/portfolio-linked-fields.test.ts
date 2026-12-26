import { expect, test } from "vitest";
import {
	buildDateProperties,
	healthProperties,
} from "../src/internal/notion-maintenance/fill-empty-local-project-fields.js";
test("build dates require real linked evidence", () => {
	const missing = { buildSessions: [], workflowRuns: [] };
	expect(buildDateProperties("", "2025-01-01", missing)).toEqual({});
	const linked = {
		...missing,
		buildSessions: [
			{ sessionDate: "2024-12-30" },
			{ sessionDate: "2025-01-02" },
		],
	};
	expect(buildDateProperties("", "2025-01-01", linked)).toEqual({
		"Last Build Session Date": { date: { start: "2024-12-30" } },
	});
	expect(buildDateProperties("2024-12-01", "2025-01-01", linked)).toEqual({});
});
test("health payload preserves complete Unicode text and bounds extreme input", () => {
	const prefix = "[security: 1 open secrets] ";
	for (const n of [3000, 210000]) {
		const text = prefix.padEnd(1999, "a") + "🧭" + "x".repeat(n) + ".";
		const result = healthProperties(
			"",
			{ projectHealthNotes: text },
			"generic",
		);
		const { rich_text } = result["Project Health Notes"] as {
			rich_text: { text: { content: string } }[];
		};
		expect(rich_text.length).toBeLessThanOrEqual(100);
		expect(
			rich_text.every(
				(item) =>
					item.text.content.length <= 2000 &&
					Buffer.from(item.text.content).toString() === item.text.content,
			),
		).toBe(true);
		const payload = rich_text.map((item) => item.text.content).join("");
		if (n === 3000) expect(payload).toBe(text);
		else {
			expect(payload.startsWith(prefix)).toBe(true);
			expect(payload.endsWith("…")).toBe(true);
		}
	}
	expect(healthProperties("existing", undefined, "generic")).toEqual({});
});
