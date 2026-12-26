import { expect, test, vi } from "vitest";
import { fetchAllPages } from "../src/notion/local-portfolio-control-tower-live.js";
test("requires complete project enumeration and preserves exact names", async () => {
	const request = vi.fn();
	const read = () =>
		fetchAllPages(
			{ request } as unknown as Parameters<typeof fetchAllPages>[0],
			"source",
			"Name",
			{ exactProjectIdentity: true },
		);
	for (const response of [
		{ results: [], has_more: true },
		{
			results: [],
			has_more: false,
			next_cursor: null,
			request_status: {
				type: "incomplete",
				incomplete_reason: "query_result_limit_reached",
			},
		},
		{ results: [] },
		{ has_more: false },
		{ has_more: false, results: [], next_cursor: "bad" },
	]) {
		request.mockResolvedValueOnce(response);
		await expect(read()).rejects.toThrow();
	}
	const part = { results: [], has_more: true, next_cursor: "first" };
	request.mockResolvedValueOnce(part).mockResolvedValueOnce(part);
	await expect(read()).rejects.toThrow(/pagination/);
	const page = {
		id: "0123456789ab4def8123456789abcdef",
		url: "",
		properties: { Name: { type: "title", title: [{ plain_text: "Alpha " }] } },
	};
	request
		.mockResolvedValueOnce(part)
		.mockResolvedValueOnce({ results: [page], has_more: false });
	expect((await read())[0]?.title).toBe("Alpha ");
	const capped = Array.from({ length: 25 }, (_, i) => ({
		plain_text: i === 0 ? "Alpha" : "",
	}));
	for (const field of ["Name", "Local Path", "Project Key"]) {
		const properties = {
			...page.properties,
			[field]:
				field === "Name"
					? { type: "title", title: capped }
					: { type: "rich_text", rich_text: capped },
		};
		request.mockResolvedValueOnce({
			results: [{ ...page, properties }],
			has_more: false,
		});
		await expect(read()).rejects.toThrow(/Unreadable project identity/);
	}
	const moved = {
		...page,
		id: "01234567-89AB-4DEF-8123-456789ABCDEF",
		properties: { Name: { type: "title", title: [{ plain_text: "Beta" }] } },
	};
	request
		.mockResolvedValueOnce({ ...part, results: [page] })
		.mockResolvedValueOnce({
			results: [moved],
			has_more: true,
			next_cursor: "second",
		})
		.mockResolvedValueOnce({ results: [], has_more: false });
	await expect(read()).rejects.toThrow(/repeated project page/);
});
