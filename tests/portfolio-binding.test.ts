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
	const direct = { id: events, properties: structuredClone(properties) };
	let release = () => {};
	let pause = false;
	const delayed = {
		request: async (req: { path: string }) => {
			if (pause && req.path.endsWith(events))
				await new Promise<void>((resolve) => {
					release = resolve;
				});
			return { id: req.path.split("/")[1], properties };
		},
	} as unknown as Parameters<typeof bindingReader>[0];
	const check = bindingReader(
		delayed,
		project,
		build,
		events,
		false,
		[],
		direct,
	);
	const before = await check();
	expect(before.dates(b, [], [row])).toBe(true);
	const signal = direct.properties["Signal Type"];
	const saved = signal.select;
	Reflect.deleteProperty(signal, "select");
	pause = true;
	const waiting = check();
	expect(before.dates(b, [], [row])).toBe(false);
	signal.select = saved;
	pause = false;
	release();
	expect((await waiting).dates(a, [], [row])).toBe(true);
	expect(before.dates(b, [], [row])).toBe(false);
	expect((await check()).dates(b, [], [row])).toBe(false);
	const readOptions = bindingReader(
		sdk,
		project,
		build,
		events,
		false,
		[],
		direct,
	);
	const original = await readOptions();
	expect(original.dates(b, [], [row])).toBe(true);
	direct.properties["Signal Type"].select.options[0]!.name = "Deployment";
	expect((await readOptions()).dates(a, [], [row])).toBe(true);
	direct.properties["Signal Type"].select.options[0]!.name = "Workflow Run";
	expect(original.dates(b, [], [row])).toBe(false);
	expect((await readOptions()).dates(b, [], [row])).toBe(false);
	const withDirect = bindingReader(
		sdk,
		project,
		build,
		events,
		false,
		[],
		direct,
	);
	const first = await withDirect();
	expect(first.dates(b, [], [row])).toBe(true);
	direct.properties["Signal Type"].id = "changed";
	const pending = withDirect();
	direct.properties["Signal Type"].id = "kind";
	expect((await pending).dates(b, [], [row])).toBe(false);
	expect((await withDirect()).dates(b, [], [row])).toBe(false);
	expect(first.dates(b, [], [row])).toBe(false);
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

test("empty session results still require both valid relation targets and payloads", async () => {
	const single = (data_source_id: string) => ({
		type: "single_property",
		data_source_id,
		single_property: {},
	});
	for (const bad of [
		{ data_source_id: b },
		{ single_property: [] },
		{ dual_property: null },
		{ single_property: false },
	])
		for (const side of [build, project]) {
			const sdk = {
				request: async ({ path }: { path: string }) => {
					const id = path.split("/")[1];
					const source = id === build;
					return {
						id,
						properties: {
							[source ? "Local Project" : "Build Sessions"]: {
								type: "relation",
								id: source ? "source" : "target",
								relation: {
									...single(source ? project : build),
									...(drift && side === id ? bad : {}),
								},
							},
						},
					};
				},
			} as unknown as Parameters<typeof bindingReader>[0];
			let drift = false;
			const read = bindingReader(sdk, project, build, undefined, true, []);
			const paired = async () =>
				(await read()).paired(a, [], "target", [], single(build));
			expect(await paired()).toBe(true);
			drift = true;
			expect(await paired()).toBe(false);
			drift = false;
			expect(await paired()).toBe(false);
		}
});

test("restoring the direct session ID cannot erase an earlier change", async () => {
	const properties = {
		"Local Project": {
			name: "Local Project",
			type: "relation",
			id: "owner",
			writable: true,
			relation: { data_source_id: project },
		},
		"Session Date": {
			id: "session",
			type: "date",
			name: "Session Date",
			writable: true,
		},
	};
	const direct = {
		id: build,
		title: "",
		titlePropertyName: "Name",
		properties,
	};
	const sdk = {
		request: async () => ({
			id: build,
			properties: {
				"Local Project": {
					id: "owner",
					type: "relation",
					relation: { data_source_id: project },
				},
				"Session Date": { id: "session", type: "date" },
			},
		}),
	} as unknown as Parameters<typeof bindingReader>[0];
	const row = {
		id: "6".repeat(32),
		title: "",
		url: "",
		lastEditedTime: "2024-01-10T12:00:00Z",
		properties: {
			"Local Project": {
				type: "relation",
				id: "owner",
				relation: [{ id: b }],
				has_more: false,
			},
			"Session Date": {
				type: "date",
				id: "session",
				date: { start: "2024-01-02", end: null },
			},
		},
	};
	const read = bindingReader(
		sdk,
		project,
		build,
		undefined,
		false,
		[],
		undefined,
		direct,
	);
	const initial = await read();
	expect(initial.dates(b, [row], [])).toBe(true);
	properties["Session Date"].id = "other";
	expect((await read()).dates(a, [row], [])).toBe(true);
	properties["Session Date"].id = "session";
	expect((await read()).dates(b, [row], [])).toBe(false);
	expect(initial.dates(b, [row], [])).toBe(false);
});
