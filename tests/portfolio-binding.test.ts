import { test, expect } from "vitest";
import { bindingReader } from "../src/notion/build-column-binding.js";
const project = "1".repeat(32),
	build = "2".repeat(32),
	events = "3".repeat(32),
	a = "4".repeat(32),
	b = "5".repeat(32);
test("an intermediate option rename affects later dependent owners only", async () => {
	const option = { id: "workflow", name: "Workflow Run" };
	const properties = {
		"Local Project": {
			id: "related",
			type: "relation",
			relation: { data_source_id: project },
		},
		"Signal Type": {
			id: "kind",
			type: "select",
			select: { options: [option] },
		},
		"Occurred At": { id: "date", type: "date" },
	};
	const row = {
		id: "6".repeat(32),
		title: "",
		url: "",
		lastEditedTime: "2024-01-10T12:00:00Z",
		properties: {
			"Local Project": {
				type: "relation",
				id: "related",
				relation: [{ id: b }],
				has_more: false,
			},
			"Signal Type": { id: "kind", type: "select", select: { ...option } },
			"Occurred At": {
				id: "date",
				type: "date",
				date: { start: "2024-01-03", end: null },
			},
		},
	};
	const sdk = {
		request: async ({ path }: { path: string }) => ({
			id: path.split("/")[1],
			properties,
		}),
	} as unknown as Parameters<typeof bindingReader>[0];
	const read = bindingReader(sdk, project, build, events, false, []);
	const initial = await read();
	expect(initial.dates(b, [], [row])).toBe(true);
	option.name = "Deployment";
	expect((await read()).dates(a, [], [row])).toBe(true);
	option.name = "Workflow Run";
	expect((await read()).dates(b, [], [row])).toBe(false);
	expect(initial.dates(b, [], [row])).toBe(false);
	expect(
		(await bindingReader(sdk, project, build, events, false, [])()).dates(
			b,
			[],
			[row],
		),
	).toBe(true);
});
