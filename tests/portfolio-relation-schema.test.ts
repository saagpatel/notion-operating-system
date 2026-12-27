import { expect, test, vi } from "vitest";
import { DirectNotionClient } from "../src/notion/direct-notion-client.js";
test("retain relation mode and inverse evidence including inconsistent descriptors", async () => {
	const requestJson = vi.fn();
	const client = Object.assign(Object.create(DirectNotionClient.prototype), {
		http: { requestJson },
	}) as DirectNotionClient;
	const id = "5".repeat(32);
	const single = { type: "single_property", single_property: {} };
	const dual = {
		type: "dual_property",
		dual_property: {
			synced_property_id: "local%3Aproject",
			synced_property_name: "Project",
		},
	};
	for (const detail of [
		{},
		single,
		dual,
		{ ...single, ...dual },
		{ type: "dual_property" },
	]) {
		const relation = { data_source_id: id, ...detail };
		requestJson.mockResolvedValueOnce({
			id,
			properties: {
				Name: { type: "title", id: "title" },
				Sessions: { id: "links", type: "relation", relation },
			},
		});
		const schema = await client.retrieveDataSource(id);
		expect(schema.properties["Sessions"]?.relation).toStrictEqual(relation);
	}
});
