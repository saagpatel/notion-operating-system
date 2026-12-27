import type { DataSourcePageRef } from "./local-portfolio-control-tower-live.js";
import { normalizedReferenceId } from "./identity-fragment.js";
import { snapshotRevision } from "./snapshot-revision.js";

import type { Client } from "@notionhq/client";
import { incompleteEnvelope } from "./property-evidence.js";
import { normalizeNotionId } from "../utils/notion-id.js";

export function activeSource(archived: unknown, trash: unknown) {
	return (
		(archived === false || trash === false) &&
		(archived === undefined || archived === false) &&
		(trash === undefined || trash === false)
	);
}
export function sourceParent(input: unknown, source: string) {
	if (
		!input ||
		typeof input !== "object" ||
		Array.isArray(input) ||
		incompleteEnvelope(input)
	)
		return false;
	const parent = input as Record<string, unknown>;
	return (
		parent.type === "data_source_id" &&
		Object.keys(parent).every((k) =>
			["type", "database_id", "data_source_id"].includes(k),
		) &&
		!!normalizedReferenceId(source) &&
		normalizedReferenceId(parent.data_source_id) ===
			normalizedReferenceId(source) &&
		(!("database_id" in parent) || !!normalizedReferenceId(parent.database_id))
	);
}
type SourcePage = {
	object: string;
	id: string;
	url?: string;
	created_time?: string;
	last_edited_time?: string;
	parent?: { type?: string; data_source_id?: string };
	archived?: boolean;
	in_trash?: boolean;
	properties: DataSourcePageRef["properties"];
};
export async function readBuildSources(sdk: Client, source: string) {
	const pages: (DataSourcePageRef & { sourceObservedAt: string })[] = [];
	const ids = new Set<string>(),
		cursors = new Set<string>();
	let cursor: string | undefined;
	if (!normalizedReferenceId(source)) throw new Error("Invalid build source");
	for (;;) {
		const result = await sdk.request<{
			type: string;
			page_or_data_source: Record<string, never>;
			object: string;
			results: SourcePage[];
			has_more: boolean;
			next_cursor?: string | null;
		}>({
			path: "data_sources/" + source + "/query",
			method: "post",
			body: {
				page_size: 100,
				result_type: "page",
				...(cursor ? { start_cursor: cursor } : {}),
			},
		});
		const sourceObservedAt = new Date().toISOString();
		if (
			incompleteEnvelope(result) ||
			result.object !== "list" ||
			result.type !== "page_or_data_source" ||
			!result.page_or_data_source ||
			typeof result.page_or_data_source !== "object" ||
			Array.isArray(result.page_or_data_source) ||
			Object.keys(result.page_or_data_source).length !== 0 ||
			!Array.isArray(result.results) ||
			typeof result.has_more !== "boolean"
		)
			throw new Error("Incomplete build inventory");
		for (const row of result.results) {
			if (
				incompleteEnvelope(row) ||
				row.object !== "page" ||
				!sourceParent(row.parent, source) ||
				!normalizedReferenceId(row.id) ||
				!activeSource(row.archived, row.in_trash) ||
				!snapshotRevision(row.last_edited_time) ||
				(row.url !== undefined && typeof row.url !== "string") ||
				(row.created_time !== undefined &&
					!snapshotRevision(row.created_time)) ||
				!row.properties ||
				typeof row.properties !== "object" ||
				Array.isArray(row.properties)
			)
				throw new Error("Invalid build inventory row");
			const id = normalizeNotionId(row.id);
			if (ids.has(id)) throw new Error("Duplicate build inventory row");
			ids.add(id);
			pages.push({
				sourceObservedAt,
				id,
				title: "",
				url: row.url ?? "",
				lastEditedTime: row.last_edited_time,
				createdTime: row.created_time,
				properties: row.properties,
			});
		}
		if (!result.has_more) {
			if (result.next_cursor !== null)
				throw new Error("Unexpected build cursor");
			return pages;
		}
		const next = result.next_cursor;
		if (
			typeof next !== "string" ||
			!next.trim() ||
			next !== next.trim() ||
			cursors.has(next)
		)
			throw new Error("Incomplete build pagination");
		cursors.add(next);
		cursor = next;
	}
}
