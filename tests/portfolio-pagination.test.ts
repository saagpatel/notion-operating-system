import { DirectNotionClient } from "../src/notion/direct-notion-client.js";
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
	request.mockResolvedValueOnce({ results: [page], has_more: false });
	expect((await read())[0]?.title).toBe("Alpha ");
	const broken = {
		...page,
		properties: {
			...page.properties,
			"Project Key": { type: "rich_text", rich_text: [{ type: "text" }] },
		},
	};
	request.mockResolvedValueOnce({ results: [broken], has_more: false });
	await expect(read()).rejects.toThrow(/Unreadable/);
	request.mockResolvedValueOnce({ results: [broken], has_more: false });
	expect(
		await fetchAllPages(
			{ request } as unknown as Parameters<typeof fetchAllPages>[0],
			"source",
			"Name",
			{ exactProjectIdentity: true, retainPartialSelectors: true },
		),
	).toHaveLength(1);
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
test("an explicit continuation requires additional fragments and stable sibling identities", async () => {
	const client = Object.create(
		DirectNotionClient.prototype,
	) as DirectNotionClient;
	const page = {
		id: "1".repeat(32),
		last_edited_time: "2026-01-01",
		properties: {
			Name: {
				id: "title",
				type: "title",
				has_more: true,
				title: [{ plain_text: "Alpha" }],
			},
		},
	};
	const query = vi.fn().mockResolvedValue({ results: [page], has_more: false });
	const hydrate = vi.fn().mockResolvedValue([{ plain_text: "Alpha" }]);
	const revision = vi.fn().mockResolvedValue({
		id: page.id,
		lastEditedTime: page.last_edited_time,
		properties: page.properties,
	});
	Object.assign(client, {
		queryDataSourcePages: query,
		retrieveFullTitle: hydrate,
		retrievePageState: revision,
	});
	const read = () =>
		fetchAllPages(client, "source", "Name", {
			exactProjectIdentity: true,
			retainPartialSelectors: true,
		});
	await expect(read()).rejects.toThrow(/Incomplete project title/);
	hydrate.mockResolvedValue([{ plain_text: "Alpha" }, { plain_text: " beta" }]);
	expect((await read())[0]?.title).toBe("Alpha beta");
	revision.mockResolvedValueOnce({
		id: page.id,
		lastEditedTime: page.last_edited_time,
		properties: {
			...page.properties,
			"Project Key": {
				type: "rich_text",
				rich_text: [{ plain_text: "changed" }],
			},
		},
	});
	await expect(read()).rejects.toThrow(/changed during/);
	for (const flag of ["in_trash", "archived"]) {
		query.mockResolvedValueOnce({
			results: [{ ...page, [flag]: "false" }],
			has_more: false,
		});
		await expect(read()).rejects.toThrow(/lifecycle/);
		query.mockResolvedValueOnce({
			results: [{ ...page, [flag]: true }],
			has_more: false,
		});
		expect(await read()).toEqual([]);
	}
	const plain = Array.from({ length: 26 }, () => ({
		type: "text",
		plain_text: "abc",
	}));
	const literal = {
		Name: { type: "title", id: "title", title: plain, has_more: false },
	};
	query.mockResolvedValueOnce({
		results: [{ ...page, properties: literal }],
		has_more: false,
	});
	revision.mockResolvedValueOnce({
		id: page.id,
		lastEditedTime: page.last_edited_time,
		properties: literal,
	});
	hydrate.mockResolvedValueOnce([
		...plain,
		{ type: "text", plain_text: "suffix" },
	]);
	await expect(read()).rejects.toThrow(/Inconsistent project title length/);
	const mixed = Array.from({ length: 26 }, (_, i) => ({
		type: "mention",
		mention: {
			type: i === 25 ? "user" : "date",
			...(i === 25 ? { user: { id: "4".repeat(32) } } : {}),
		},
		plain_text: i === 25 ? "Anonymous" : "date",
	}));
	const properties = { Name: { type: "title", id: "title", title: mixed } };
	query.mockResolvedValueOnce({
		results: [{ ...page, properties }],
		has_more: false,
	});
	revision.mockResolvedValueOnce({
		id: page.id,
		lastEditedTime: page.last_edited_time,
		properties,
	});
	hydrate.mockResolvedValueOnce(
		mixed.map((m, i) => (i === 25 ? { ...m, plain_text: "changed" } : m)),
	);
	await expect(read()).rejects.toThrow(/Inconsistent project title/);

	query
		.mockResolvedValueOnce({ results: [page], has_more: false })
		.mockResolvedValueOnce({ results: [], has_more: false });
	await expect(read()).rejects.toThrow(/inventory changed/);
});
test("hydration respects explicit completion and concrete reference targets", async () => {
	const client = Object.create(
		DirectNotionClient.prototype,
	) as DirectNotionClient;
	for (const type of ["page", "user"]) {
		const ref = (n: number, plain_text: string) => ({
			type: "mention",
			mention: { type, [type]: { id: String(n).repeat(32) } },
			plain_text,
		});
		const prefix = Array.from({ length: 25 }, () => ref(1, "a"));
		const preview = ref(1, type === "page" ? "Untitled" : "Anonymous");
		for (const conflict of ["complete", "target", "ok"]) {
			const Name = {
				id: "title",
				type: "title",
				title: conflict === "complete" ? prefix : [...prefix, preview],
			};
			const page = {
				id: "3".repeat(32),
				last_edited_time: "2026-01-01",
				properties: { Name },
			};
			Object.assign(client, {
				queryDataSourcePages: async () => ({
					results: [page],
					has_more: false,
				}),
				retrieveFullTitle: async () => [
					...prefix,
					ref(conflict === "target" ? 2 : 1, "resolved"),
				],
				retrievePageState: async () => ({
					id: page.id,
					lastEditedTime: page.last_edited_time,
					properties: {
						Name: conflict === "complete" ? { ...Name, has_more: false } : Name,
					},
				}),
			});
			const read = fetchAllPages(client, "source", "Name", {
				exactProjectIdentity: true,
				retainPartialSelectors: true,
			});
			if (conflict === "ok")
				expect((await read)[0]?.title).toBe("a".repeat(25) + "resolved");
			else await expect(read).rejects.toThrow(/changed during|Inconsistent/);
		}
	}
});
test("hydrated mention targets are mandatory and stable across inventory reads", async () => {
	const client = Object.create(
		DirectNotionClient.prototype,
	) as DirectNotionClient;
	const prefix = Array.from({ length: 25 }, () => ({
		type: "text",
		plain_text: "a",
	}));
	const page = {
		id: "1".repeat(32),
		last_edited_time: "2026-01-01",
		properties: {
			Name: { id: "title", type: "title", title: prefix, has_more: true },
		},
	};
	const mention = (id?: string) => ({
		type: "mention",
		plain_text: "Untitled",
		mention: { type: "page", page: { id } },
	});
	const hydrate = vi.fn();
	Object.assign(client, {
		queryDataSourcePages: async () => ({ results: [page], has_more: false }),
		retrieveFullTitle: hydrate,
		retrievePageState: async () => ({
			id: page.id,
			lastEditedTime: page.last_edited_time,
			properties: page.properties,
		}),
	});
	const read = () =>
		fetchAllPages(client, "source", "Name", {
			exactProjectIdentity: true,
			retainPartialSelectors: true,
		});
	hydrate.mockResolvedValue([...prefix, mention()]);
	await expect(read()).rejects.toThrow(/reference target/);
	hydrate.mockResolvedValue([...prefix, mention("2".repeat(32))]);
	expect((await read())[0]?.title).toBe("a".repeat(25) + "Untitled");
	hydrate.mockResolvedValueOnce([...prefix, mention("3".repeat(32))]);
	await expect(read()).rejects.toThrow(/inventory changed/);
});
