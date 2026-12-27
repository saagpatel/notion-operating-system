import { expect, test } from "vitest";
const data = {
	sourceId: "33333333-3333-4333-8333-333333333333",
	buildId: "44444444-4444-4444-8444-444444444444",
};
test("the winning workflow must still point at the destination", async () => {
	const { confirmBuildDate } =
		await import("../src/notion/linked-build-evidence.js");
	const id = "11111111-1111-4111-8111-111111111111";
	const event = {
		id: "22222222-2222-4222-8222-222222222222",
		title: "Run",
		url: "",
		lastEditedTime: "2024-01-01T09:00:00Z",
		properties: {
			"Local Project": { type: "relation", relation: [{ id }] },
			"Occurred At": { type: "date", date: { start: "2024-01-01" } },
			"Signal Type": { type: "select", select: { name: "Workflow Run" } },
		},
	};
	for (const moved of [false, true]) {
		const api = {
			retrievePageState: async () => ({
				...event,
				inTrash: false,
				archived: false,
				parentType: "data_source_id",
				parentDataSourceId: data.sourceId,
				properties: {
					...event.properties,
					"Local Project": {
						type: "relation",
						relation: [{ id: moved ? data.buildId : id }],
					},
				},
			}),
		};
		expect(
			await confirmBuildDate(
				api as unknown as Parameters<typeof confirmBuildDate>[0],
				id,
				"2024-01-01",
				"2024-01-02T09:00:00Z",
				[],
				data.buildId,
				[event],
				data.sourceId,
			),
		).toBe(!moved);
	}
});
test("a missing build source permits an independent witness, authentication failure does not", async () => {
	const { AppError } = await import("../src/utils/errors.js");
	const { confirmBuildDate } =
		await import("../src/notion/linked-build-evidence.js");
	const project = "11111111-1111-4111-8111-111111111111";
	const rows = [
		"22222222-2222-4222-8222-222222222222",
		"66666666-6666-4666-8666-666666666666",
	].map((id) => ({
		id,
		title: "Build",
		url: "",
		lastEditedTime: "2024-02-02T16:00:00Z",
		properties: {
			"Local Project": { type: "relation", relation: [{ id: project }] },
			"Session Date": { type: "date", date: { start: "2024-02-01" } },
		},
	}));
	const read = (status: number, reverse = false) =>
		confirmBuildDate(
			{
				retrievePageState: async (id: string) => {
					if (id === rows[0]!.id) {
						if (status === 200)
							return {
								...rows[0]!,
								parentType: "data_source_id",
								parentDataSourceId: data.buildId,
								archived: false,
								properties: {
									...rows[0]!.properties,
									"Session Date": {
										type: "date",
										date: { start: "2024-02-02" },
									},
								},
							};
						throw new AppError("unavailable", { status });
					}
					return {
						...rows[1]!,
						parentType: "data_source_id",
						parentDataSourceId: data.buildId,
						archived: false,
						inTrash: false,
					};
				},
			} as unknown as Parameters<typeof confirmBuildDate>[0],
			project,
			"2024-02-01",
			"2024-02-03T01:00:00Z",
			reverse ? [...rows].reverse() : rows,
			data.buildId,
			[],
		);
	await expect(read(200)).resolves.toBe(false);
	await expect(read(200, true)).resolves.toBe(false);
	await expect(read(404)).resolves.toBe(true);
	await expect(read(401)).rejects.toThrow(/unavailable/);
});
