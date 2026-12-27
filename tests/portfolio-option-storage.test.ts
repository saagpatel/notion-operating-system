import { mkdtemp, rm, readFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test, expect } from "vitest";
import { DestinationRegistry } from "../src/config/destination-registry.js";
import { DestinationRegistrySchema } from "../src/types.js";
test("omit live options from every stored destination without changing caller evidence", async () => {
	const dir = await mkdtemp(join(tmpdir(), "registry-"));
	try {
		const file = join(dir, "registry.json");
		const base = DestinationRegistrySchema.parse({
			version: 1,
			destinations: ["previous", "current"].map((alias) => ({
				alias,
				sourceUrl: "https://example.invalid/",
				destinationType: "data_source",
				mode: "create_new_page",
			})),
		});
		const stored = {
			name: "State",
			type: "select",
			id: "state",
			writable: true,
		};
		const live = {
			...stored,
			selectionOptions: [{ name: "Active", id: "one" }],
		};
		const schemaSnapshot = {
			title: "Fixture",
			titlePropertyName: "Title",
			properties: { State: live },
		};
		base.destinations[0]!.schemaSnapshot = schemaSnapshot;
		const registry = new DestinationRegistry(file, base);
		await registry.saveResolvedId("current", "5".repeat(32));
		expect(
			JSON.parse(await readFile(file, "utf8")).destinations[0].schemaSnapshot
				.properties.State,
		).toEqual(stored);
		await registry.patchDestination("current", { schemaSnapshot });
		const saved = JSON.parse(await readFile(file, "utf8"));
		expect(saved.destinations[1].resolvedId).toBe("5".repeat(32));
		const loaded = await DestinationRegistry.load(file);
		for (const [index, alias] of ["previous", "current"].entries()) {
			expect(saved.destinations[index].schemaSnapshot.properties.State).toEqual(
				stored,
			);
			expect(
				loaded.getDestination(alias).schemaSnapshot?.properties["State"],
			).toEqual(stored);
		}
		expect(live.selectionOptions).toEqual([{ name: "Active", id: "one" }]);
	} finally {
		await rm(dir, { recursive: true, force: true });
	}
});
