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
				has_more: false,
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
	const check = bindingReader(delayed, project, build, events, [], direct);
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
	for (const descriptor of [
		direct.properties["Occurred At"],
		properties["Occurred At"],
	]) {
		const readDate = bindingReader(sdk, project, build, events, [], direct);
		const original = await readDate();
		expect(original.dates(b, [], [row])).toBe(true);
		descriptor.id = "changed";
		expect((await readDate()).dates(a, [], [row])).toBe(true);
		descriptor.id = "date";
		expect((await readDate()).dates(b, [], [row])).toBe(false);
		expect(original.dates(b, [], [row])).toBe(false);
	}
	const envelope = bindingReader(sdk, project, build, events, [], direct);
	const prior = await envelope();
	expect(prior.dates(b, [], [row])).toBe(true);
	Object.assign(direct, { has_more: true });
	await envelope();
	Reflect.deleteProperty(direct, "has_more");
	expect(prior.dates(b, [], [row])).toBe(false);
	expect((await envelope()).dates(b, [], [row])).toBe(false);
	for (const container of [
		direct.properties["Signal Type"].select,
		properties["Signal Type"].select,
	]) {
		for (const partial of [{ has_more: true }, { next_cursor: "later" }]) {
			const readPartial = bindingReader(
				sdk,
				project,
				build,
				events,
				[],
				direct,
			);
			const first = await readPartial();
			expect(first.dates(b, [], [row])).toBe(true);
			Object.assign(container, partial);
			expect((await readPartial()).dates(a, [], [row])).toBe(true);
			for (const k of Object.keys(partial))
				Reflect.deleteProperty(container, k);
			expect(first.dates(b, [], [row])).toBe(false);
			expect((await readPartial()).dates(b, [], [row])).toBe(false);
		}
	}
	for (const map of [direct.properties, properties]) {
		const readMap = bindingReader(sdk, project, build, events, [], direct);
		Object.assign(map, { has_more: { id: "real", type: "number" } });
		const good = await readMap();
		expect(good.dates(b, [], [row])).toBe(true);
		Object.assign(map, { has_more: true });
		await readMap();
		Reflect.deleteProperty(map, "has_more");
		expect((await readMap()).dates(b, [], [row])).toBe(false);
		expect(good.dates(b, [], [row])).toBe(false);
	}
	const payload = bindingReader(sdk, project, build, events, [], direct);
	const clean = await payload();
	expect(clean.dates(b, [], [row])).toBe(true);
	Object.assign(direct.properties["Occurred At"], { formula: {} });
	await payload();
	Reflect.deleteProperty(direct.properties["Occurred At"], "formula");
	expect((await payload()).dates(b, [], [row])).toBe(false);
	expect(clean.dates(b, [], [row])).toBe(false);
	const readOptions = bindingReader(sdk, project, build, events, [], direct);
	const original = await readOptions();
	expect(original.dates(b, [], [row])).toBe(true);
	direct.properties["Signal Type"].select.options[0]!.name = "Deployment";
	expect((await readOptions()).dates(a, [], [row])).toBe(true);
	direct.properties["Signal Type"].select.options[0]!.name = "Workflow Run";
	expect(original.dates(b, [], [row])).toBe(false);
	expect((await readOptions()).dates(b, [], [row])).toBe(false);
	const withDirect = bindingReader(sdk, project, build, events, [], direct);
	const first = await withDirect();
	expect(first.dates(b, [], [row])).toBe(true);
	direct.properties["Signal Type"].id = "changed";
	const pending = withDirect();
	direct.properties["Signal Type"].id = "kind";
	expect((await pending).dates(b, [], [row])).toBe(false);
	expect((await withDirect()).dates(b, [], [row])).toBe(false);
	expect(first.dates(b, [], [row])).toBe(false);
	const read = bindingReader(sdk, project, build, events, []);
	const initial = await read();
	expect(initial.dates(b, [], [row])).toBe(true);
	option.name = "Deployment";
	expect((await read()).dates(a, [], [row])).toBe(true);
	option.name = "Workflow Run";
	expect((await read()).dates(b, [], [row])).toBe(false);
	expect(initial.dates(b, [], [row])).toBe(false);
	expect(
		(await bindingReader(sdk, project, build, events, [])()).dates(
			b,
			[],
			[row],
		),
	).toBe(true);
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
				has_more: false,
				date: { start: "2024-01-02", end: null },
			},
		},
	};
	const raw = await sdk.request<{ properties: typeof properties }>({
		path: "unused",
		method: "get",
	});
	const changeSdk = bindingReader(
		{ request: async () => raw } as unknown as typeof sdk,
		project,
		build,
		undefined,
		[],
		undefined,
		direct,
	);
	const previous = await changeSdk();
	expect(previous.dates(b, [row], [])).toBe(true);
	raw.properties["Session Date"].id = "changed";
	expect((await changeSdk()).dates(a, [row], [])).toBe(true);
	raw.properties["Session Date"].id = "session";
	expect(previous.dates(b, [row], [])).toBe(false);
	expect((await changeSdk()).dates(b, [row], [])).toBe(false);
	const read = bindingReader(
		sdk,
		project,
		build,
		undefined,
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

test("an invalid session source never reaches the SDK", async () => {
	let calls = 0;
	const sdk = {
		request: async () => {
			calls++;
			throw new Error("unexpected request");
		},
	} as unknown as Parameters<typeof bindingReader>[0];
	const read = bindingReader(sdk, project, "invalid/id", undefined, []);
	expect((await read()).dates(b, [], [])).toBe(false);
	expect(calls).toBe(0);
});

test("a different response kind and a supplied empty event ID cannot authorize dates", async () => {
	let kind = "data_source";
	const requests: string[] = [];
	const sdk = {
		request: async ({ path }: { path: string }) => {
			requests.push(path);
			return {
				object: kind,
				id: build,
				properties: {
					"Local Project": {
						type: "relation",
						id: "r",
						relation: { data_source_id: project },
					},
					"Session Date": { type: "date", id: "d" },
				},
			};
		},
	} as unknown as Parameters<typeof bindingReader>[0];
	const row = {
		id: "7".repeat(32),
		title: "",
		url: "",
		lastEditedTime: "2024-01-10T12:00:00Z",
		properties: {
			"Local Project": {
				type: "relation",
				id: "r",
				relation: [{ id: b }],
				has_more: false,
			},
			"Session Date": {
				type: "date",
				id: "d",
				date: { start: "2024-01-02", end: null },
			},
		},
	};
	const read = bindingReader(sdk, project, build, undefined, []);
	const first = await read();
	expect(first.dates(b, [row], [])).toBe(true);
	kind = "database";
	await read();
	kind = "data_source";
	expect(first.dates(b, [row], [])).toBe(false);
	expect((await read()).dates(b, [row], [])).toBe(false);
	requests.length = 0;
	expect(
		(await bindingReader(sdk, project, build, "", [])()).dates(b, [row], []),
	).toBe(false);
	expect(requests).toEqual(["data_sources/" + build]);
});
