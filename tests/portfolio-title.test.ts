import { DirectNotionClient } from "../src/notion/direct-notion-client.js";
import { expect, test, vi } from "vitest";
test("reads every title fragment and rejects stalled property pagination", async () => {
	const requestJson = vi.fn();
	const client = Object.create(
		DirectNotionClient.prototype,
	) as DirectNotionClient;
	Object.assign(client, { http: { requestJson } });
	const part = (plain_text: string) => ({
		type: "title",
		title: { plain_text },
	});
	const first = {
		results: [part("team-")],
		has_more: true,
		next_cursor: "cursor",
	};
	for (let i = 0; i < 2; i++)
		requestJson.mockResolvedValueOnce(first).mockResolvedValueOnce({
			results: [part("alpha")],
			has_more: false,
			next_cursor: null,
		});
	expect(await client.retrieveFullTitle("page", "title")).toEqual([
		{ plain_text: "team-" },
		{ plain_text: "alpha" },
	]);
	expect(requestJson.mock.calls[1]![0]).toContain("start_cursor=cursor");
	for (const suffix of ["alpha", "beta"])
		requestJson
			.mockResolvedValueOnce(first)
			.mockResolvedValueOnce({ results: [part(suffix)], has_more: false });
	await expect(client.retrieveFullTitle("page", "title")).rejects.toThrow(
		/changed during/,
	);
	requestJson.mockResolvedValueOnce({
		results: [part("alpha")],
		has_more: false,
		request_status: { type: "complete", incomplete_reason: "limit" },
	});
	await expect(client.retrieveFullTitle("page", "title")).rejects.toThrow(
		/Incomplete/,
	);
	requestJson.mockResolvedValue(first);
	await expect(client.retrieveFullTitle("page", "title")).rejects.toThrow(
		/pagination/,
	);
});
test("hydrated references require stable targets even when their labels agree", async () => {
	const requestJson = vi.fn();
	const client = Object.assign(
		Object.create(DirectNotionClient.prototype) as DirectNotionClient,
		{},
	);
	Object.assign(client, { http: { requestJson } });
	const response = (id?: string) => ({
		has_more: false,
		results: Array.from({ length: 26 }, (_, i) => ({
			type: "title",
			title: {
				type: "mention",
				plain_text: "Untitled",
				mention: { type: "page", page: { id: i < 25 ? "1".repeat(32) : id } },
			},
		})),
	});
	requestJson.mockResolvedValueOnce(response());
	await expect(client.retrieveFullTitle("page", "title")).rejects.toThrow(
		/target/,
	);
	requestJson
		.mockResolvedValueOnce(response("2".repeat(32)))
		.mockResolvedValue(response("3".repeat(32)));
	await expect(client.retrieveFullTitle("page", "title")).rejects.toThrow(
		/changed during/,
	);
	expect(await client.retrieveFullTitle("page", "title")).toHaveLength(26);
});
