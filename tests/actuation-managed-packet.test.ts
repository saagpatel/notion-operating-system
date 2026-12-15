import { afterEach, expect, test, vi } from "vitest";
import {
	prependManagedPacketNotice,
	writeManagedActuationPacket,
} from "../src/notion/actuation-managed-packet.js";
import { DirectNotionClient } from "../src/notion/direct-notion-client.js";
import { hydrateCompleteRelationProperties } from "../src/notion/local-portfolio-control-tower-live.js";
import { toActionRequestRecord } from "../src/notion/local-portfolio-governance-live.js";
import { requireUnchangedRequest } from "../src/notion/action-request-snapshot.js";

const start = "<!-- codex:notion-actuation-packet:start -->";
const end = "<!-- codex:notion-actuation-packet:end -->";
const section = `${start}\nnew packet\n${end}`;

afterEach(() => vi.unstubAllGlobals());

test("rejects ambiguous markers before any section write", async () => {
	const patchPageMarkdown = vi.fn();
	for (const markdown of [
		`${start}\nUser paragraph\n${start}\nold packet\n${end}`,
		`${start}\nfirst\n${end}\nUser paragraph\n${start}\nsecond\n${end}`,
		`${end}\nUser paragraph\n${start}`,
	]) {
		await expect(
			writeManagedActuationPacket({
				api: {
					readPageMarkdown: async () => ({ markdown }),
					patchPageMarkdown,
				} as never,
				pageId: "page",
				section,
			}),
		).rejects.toThrow("ambiguous or incomplete");
	}
	expect(patchPageMarkdown).not.toHaveBeenCalled();
});

test("updates a single escaped packet without changing surrounding content", async () => {
	const old = `${start}\nold packet\n${end}`
		.replace(/:/g, "\\:")
		.replace(/</g, "\\<")
		.replace(/>/g, "\\>");
	const patchPageMarkdown = vi.fn();
	await writeManagedActuationPacket({
		api: {
			readPageMarkdown: async () => ({ markdown: "User text\n\n" + old }),
			patchPageMarkdown,
		} as never,
		pageId: "page",
		section,
	});
	expect(patchPageMarkdown).toHaveBeenCalledWith(
		expect.objectContaining({
			command: "update_content",
			contentUpdates: [
				{ oldStr: old, newStr: section, replaceAllMatches: false },
			],
		}),
	);
});

test("adds the notice after an escaped marker and only to the expected packet", async () => {
	const escaped = section
		.replace(/:/g, "\\:")
		.replace(/</g, "\\<")
		.replace(/>/g, "\\>");
	const patchPageMarkdown = vi.fn();
	const api = {
		readPageMarkdown: async () => ({ markdown: escaped, truncated: false }),
		patchPageMarkdown,
	};
	await expect(
		prependManagedPacketNotice({
			api: api as never,
			pageId: "page",
			notice: "Historical evidence only.",
			expectedSection: "newer packet",
		}),
	).resolves.toBe(false);
	expect(patchPageMarkdown).not.toHaveBeenCalled();
	await expect(
		prependManagedPacketNotice({
			api: api as never,
			pageId: "page",
			notice: "Historical evidence only.",
			expectedSection: escaped,
		}),
	).resolves.toBe(true);
	expect(patchPageMarkdown).toHaveBeenCalledWith(
		expect.objectContaining({
			command: "update_content",
			contentUpdates: [
				expect.objectContaining({
					newStr: expect.stringContaining("Historical evidence only."),
				}),
			],
		}),
	);
});

test("a guarded request write never retries after a rate limit and withdrawal", async () => {
	let withdrawn = false;
	const transport = vi.fn(async () => {
		if (!withdrawn) {
			withdrawn = true;
			return Response.json({ message: "rate limited" }, { status: 429 });
		}
		return Response.json({
			id: "11111111111141118111111111111111",
			url: "synthetic",
		});
	});
	vi.stubGlobal("fetch", transport);
	const api = new DirectNotionClient("synthetic");
	await expect(
		api.updatePageProperties({
			pageId: "11111111111141118111111111111111",
			maxAttempts: 1,
			properties: {
				"Execution Intent": { select: { name: "Ready for Live" } },
			},
		}),
	).rejects.toThrow();
	expect(withdrawn).toBe(true);
	expect(transport).toHaveBeenCalledTimes(1);
});

test("inserts the first packet without replacing page content", async () => {
	const patchPageMarkdown = vi.fn();
	const api = {
		readPageMarkdown: async () => ({ markdown: "User text", truncated: false }),
		patchPageMarkdown,
	};
	await writeManagedActuationPacket({
		api: api as never,
		pageId: "page",
		section,
	});
	expect(patchPageMarkdown).toHaveBeenCalledWith({
		pageId: "page",
		command: "insert_content",
		maxAttempts: 1,
		newMarkdown: section,
	});
});

test("refuses incomplete markers or a truncated page", async () => {
	const patchPageMarkdown = vi.fn();
	for (const page of [
		{ markdown: start, truncated: false },
		{ markdown: "", truncated: true },
	]) {
		await expect(
			writeManagedActuationPacket({
				api: { readPageMarkdown: async () => page, patchPageMarkdown } as never,
				pageId: "page",
				section,
			}),
		).rejects.toThrow();
	}
	expect(patchPageMarkdown).not.toHaveBeenCalled();
});

test("client sends section-only updates and end insertions", async () => {
	const api = new DirectNotionClient("synthetic");
	const http = (
		api as unknown as {
			http: { requestJson: (...args: unknown[]) => Promise<unknown> };
		}
	).http;
	const request = vi.spyOn(http, "requestJson").mockResolvedValue({});
	await api.patchPageMarkdown({
		pageId: "page",
		command: "insert_content",
		newMarkdown: section,
	});
	expect(request).toHaveBeenLastCalledWith(
		"/pages/page/markdown",
		expect.objectContaining({
			body: {
				type: "insert_content",
				insert_content: { content: section, position: { type: "end" } },
			},
		}),
	);
	await api.patchPageMarkdown({
		pageId: "page",
		command: "update_content",
		contentUpdates: [
			{ oldStr: "old", newStr: section, replaceAllMatches: false },
		],
	});
	expect(request).toHaveBeenLastCalledWith(
		"/pages/page/markdown",
		expect.objectContaining({
			body: {
				type: "update_content",
				update_content: {
					content_updates: [
						{ old_str: "old", new_str: section, replace_all_matches: false },
					],
					allow_deleting_content: false,
				},
			},
		}),
	);
});

test("compares fully hydrated request relations on both read paths", async () => {
	const ids = [
		"11111111111141118111111111111111",
		"22222222222242228222222222222222",
	];
	const page = {
		id: "request",
		url: "synthetic",
		title: "Release",
		properties: {
			"Requested By": {
				type: "people",
				people: [{ id: "33333333333343338333333333333333" }],
			},
			Approver: {
				type: "people",
				people: [{ id: "44444444444444448444444444444444" }],
			},
			"Recommendation Run": {
				type: "relation",
				id: "relation",
				has_more: true,
				relation: [{ id: ids[0]! }],
			},
		},
	};
	const api = {
		retrievePagePropertyItems: async () => ({
			relationIds: ids,
			hasMore: false,
		}),
		retrievePageState: async () => ({
			...page,
			title: "Release ",
			parentDataSourceId: "source",
		}),
	};
	const [hydrated] = await hydrateCompleteRelationProperties(api, [page]);
	const request = toActionRequestRecord(hydrated!);
	expect(request.recommendationRunIds).toHaveLength(2);
	await expect(
		requireUnchangedRequest(api as never, request, "source"),
	).resolves.toBeUndefined();
});
