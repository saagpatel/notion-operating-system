import { mkdtemp, rm, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";

import { afterEach, describe, expect, test } from "vitest";

import { RunLogger } from "../src/logging/run-logger.js";
import { Publisher } from "../src/publishing/publisher.js";
import type {
	CreatePageInput,
	DestinationConfig,
	MarkdownPatchInput,
	MarkdownReadResult,
	NotionApi,
	PageSnapshot,
	PageUpdateInput,
	ResolvedDestination,
} from "../src/types.js";

const CHILD_PAGE = '<page url="https://www.notion.so/child-1">Child</page>';

// The page on "Notion" already holds a child page. A replacement that drops
// it would delete that page, so the publisher must refuse before it writes.
class ExistingContentApi implements NotionApi {
	public patchCalls: MarkdownPatchInput[] = [];

	public async resolveDestination(
		destination: DestinationConfig,
	): Promise<ResolvedDestination> {
		if (destination.destinationType === "page") {
			return {
				alias: destination.alias,
				sourceUrl: destination.sourceUrl,
				destinationType: "page",
				pageId: "page-1",
			};
		}
		return {
			alias: destination.alias,
			sourceUrl: destination.sourceUrl,
			destinationType: "data_source",
			dataSourceId: "ds-1",
		};
	}

	public async retrievePage(pageId: string): Promise<PageSnapshot> {
		return { id: pageId, url: `https://notion.so/${pageId}` };
	}

	public async retrieveDataSource() {
		return {
			id: "ds-1",
			title: "Example",
			titlePropertyName: "Title",
			properties: {
				Title: { name: "Title", type: "title", writable: true },
			},
		};
	}

	public async listTemplates() {
		return [];
	}

	public async searchPage() {
		return null;
	}

	public async createPageWithMarkdown(
		input: CreatePageInput,
	): Promise<PageSnapshot> {
		void input;
		throw new Error("create is not expected");
	}

	public async updatePageProperties(
		input: PageUpdateInput,
	): Promise<PageSnapshot> {
		return { id: input.pageId, url: `https://notion.so/${input.pageId}` };
	}

	public async readPageMarkdown(): Promise<MarkdownReadResult> {
		return {
			markdown: `# Stable page\n\n${CHILD_PAGE}`,
			raw: {},
			truncated: false,
			unknownBlockIds: [],
		};
	}

	public async patchPageMarkdown(input: MarkdownPatchInput): Promise<void> {
		this.patchCalls.push(input);
	}
}

function destination(
	destinationType: "page" | "data_source",
	allowDeletingContent: boolean,
): DestinationConfig {
	return {
		alias: "guarded",
		destinationType,
		sourceUrl: "https://www.notion.so/page-1",
		resolvedId: destinationType === "page" ? "page-1" : "ds-1",
		templateMode: "none",
		titleRule: { source: "literal", value: "Guarded", fallback: "Guarded" },
		fixedProperties: {},
		defaultProperties: {},
		mode: "replace_full_content",
		lookup: { by: "page_id", value: "page-1" },
		safeDefaults: {
			allowDeletingContent,
			templatePollIntervalMs: 1500,
			templatePollTimeoutMs: 30000,
			verifyWrites: "off",
		},
	};
}

const made: string[] = [];
afterEach(async () => {
	for (const dir of made.splice(0)) await rm(dir, { recursive: true });
});

async function publishReplacement(
	api: ExistingContentApi,
	type: "page" | "data_source",
	allowDeletingContent: boolean,
): Promise<void> {
	const dir = await mkdtemp(path.join(os.tmpdir(), "notion-delete-guard-"));
	made.push(dir);
	const filePath = path.join(dir, "replacement.md");
	await writeFile(
		filePath,
		"# Stable page\n\nNew text with no child page",
		"utf8",
	);
	const logger = new RunLogger(dir);
	await logger.init();
	const target = destination(type, allowDeletingContent);
	await new Publisher(api, logger).publish(target, {
		destinationAlias: target.alias,
		inputFile: filePath,
		dryRun: false,
		live: true,
	});
}

describe.each(["page", "data_source"] as const)(
	"replace_full_content on a %s destination",
	(type) => {
		test("refuses a replacement that would remove a child page", async () => {
			const api = new ExistingContentApi();
			await expect(publishReplacement(api, type, false)).rejects.toThrow(
				/child page or database references would be removed/,
			);
			expect(api.patchCalls).toHaveLength(0);
		});

		test("allows it once allowDeletingContent is true", async () => {
			const api = new ExistingContentApi();
			await publishReplacement(api, type, true);
			expect(api.patchCalls).toHaveLength(1);
		});
	},
);
