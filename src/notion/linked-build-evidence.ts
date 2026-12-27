import { AppError } from "../utils/errors.js";
import { isDeepStrictEqual } from "node:util";
import { normalizedReferenceId } from "./identity-fragment.js";
import type { DirectNotionClient } from "./direct-notion-client.js";
import type { DataSourcePageRef } from "./local-portfolio-control-tower-live.js";
import { snapshotRevision } from "./snapshot-revision.js";
import { markedPayload } from "./property-evidence.js";
import { sourceDay, destinationDate } from "./portfolio-date-evidence.js";
import { activityDate } from "../portfolio-audit/portfolio-truth.js";

type Columns = Parameters<typeof destinationDate>[0];
export function createdFallback(
	row: DataSourcePageRef,
	columns: Columns,
	at: string,
) {
	return destinationDate(
		columns,
		"Session Date",
		row.properties["Session Date"],
		at,
	) === null && snapshotRevision(row.createdTime)
		? (activityDate(row.createdTime, undefined, [at]) ?? "")
		: "";
}
export function eligibleSource(row: DataSourcePageRef) {
	const cell = row.properties["Local Project"];
	return (
		!!normalizedReferenceId(row.id) &&
		snapshotRevision(row.lastEditedTime) &&
		cell?.type === "relation" &&
		!markedPayload(cell) &&
		Array.isArray(cell.relation) &&
		cell.relation.every((item) => !!normalizedReferenceId(item?.id))
	);
}
function linked(row: DataSourcePageRef, project: string) {
	return (
		eligibleSource(row) &&
		!!normalizedReferenceId(project) &&
		row.properties["Local Project"]?.relation?.some(
			(item) =>
				normalizedReferenceId(item.id) === normalizedReferenceId(project),
		)
	);
}
async function unchanged(
	api: DirectNotionClient,
	row: DataSourcePageRef,
	source: string,
	fields: string[],
) {
	if (
		!normalizedReferenceId(row.id) ||
		!normalizedReferenceId(source) ||
		!snapshotRevision(row.lastEditedTime)
	)
		return false;
	let current;
	try {
		current = await api.retrievePageState(row.id);
	} catch (error) {
		if (error instanceof AppError && error.details?.status === 404)
			return false;
		throw error;
	}
	return (
		current.archived === false &&
		current.inTrash === false &&
		current.parentType === "data_source_id" &&
		normalizedReferenceId(current.parentDataSourceId) ===
			normalizedReferenceId(source) &&
		normalizedReferenceId(current.id) === normalizedReferenceId(row.id) &&
		current.lastEditedTime === row.lastEditedTime &&
		["Local Project", ...fields].every(
			(k) =>
				Object.hasOwn(current.properties, k) &&
				isDeepStrictEqual(row.properties[k], current.properties[k]),
		)
	);
}
// One still-valid direct source is sufficient for the selected day. Never
// substitute an older date if the winning observation has disappeared.
export async function confirmBuildDate(
	api: DirectNotionClient,
	project: string,
	day: string,
	at: string,
	builds: DataSourcePageRef[],
	buildId: string,
	events: DataSourcePageRef[],
	eventId?: string,
	fallbackColumns?: Columns,
) {
	for (const row of builds) {
		if (!linked(row, project)) continue;
		const session = sourceDay(row.properties["Session Date"], at);
		const created =
			!session && fallbackColumns && createdFallback(row, fallbackColumns, at);
		if ((session || created) !== day) continue;
		if (created) {
			const schema = await api.retrieveDataSource(buildId);
			if (
				!isDeepStrictEqual(
					schema.properties["Session Date"],
					fallbackColumns?.["Session Date"],
				)
			)
				continue;
		}
		if (await unchanged(api, row, buildId, ["Session Date"])) return true;
	}
	if (eventId)
		for (const row of events) {
			const signal = row.properties["Signal Type"];
			if (
				!linked(row, project) ||
				signal?.type !== "select" ||
				markedPayload(signal) ||
				signal.select?.name !== "Workflow Run" ||
				sourceDay(row.properties["Occurred At"], at) !== day
			)
				continue;
			if (await unchanged(api, row, eventId, ["Occurred At", "Signal Type"]))
				return true;
		}
	return false;
}
export async function confirmNewLinks(
	api: DirectNotionClient,
	project: string,
	ids: string[],
	builds: DataSourcePageRef[],
	source: string,
) {
	for (const id of ids) {
		const rows = builds.filter(
			(row) => normalizedReferenceId(row.id) === normalizedReferenceId(id),
		);
		const row = rows[0];
		if (
			rows.length !== 1 ||
			!row ||
			!linked(row, project) ||
			!(await unchanged(api, row, source, []))
		)
			return false;
	}
	return true;
}

import type { Client } from "@notionhq/client";
import { incompleteEnvelope } from "./property-evidence.js";
import { normalizeNotionId } from "../utils/notion-id.js";

type SourcePage = {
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
	const pages: DataSourcePageRef[] = [];
	const ids = new Set<string>(),
		cursors = new Set<string>();
	let cursor: string | undefined;
	if (!normalizedReferenceId(source)) throw new Error("Invalid build source");
	for (;;) {
		const result = await sdk.request<{
			results: SourcePage[];
			has_more: boolean;
			next_cursor?: string | null;
		}>({
			path: "data_sources/" + source + "/query",
			method: "post",
			body: { page_size: 100, ...(cursor ? { start_cursor: cursor } : {}) },
		});
		if (
			incompleteEnvelope(result) ||
			!Array.isArray(result.results) ||
			typeof result.has_more !== "boolean"
		)
			throw new Error("Incomplete build inventory");
		for (const row of result.results) {
			if (
				incompleteEnvelope(row) ||
				!normalizedReferenceId(row.id) ||
				row.parent?.type !== "data_source_id" ||
				normalizedReferenceId(row.parent.data_source_id) !==
					normalizedReferenceId(source) ||
				row.archived !== false ||
				row.in_trash !== false ||
				!snapshotRevision(row.last_edited_time) ||
				!row.properties ||
				typeof row.properties !== "object" ||
				Array.isArray(row.properties)
			)
				throw new Error("Invalid build inventory row");
			const id = normalizeNotionId(row.id);
			if (ids.has(id)) throw new Error("Duplicate build inventory row");
			ids.add(id);
			pages.push({
				id,
				title: "",
				url: row.url ?? "",
				lastEditedTime: row.last_edited_time,
				createdTime: row.created_time,
				properties: row.properties,
			});
		}
		if (!result.has_more) {
			if (result.next_cursor != null)
				throw new Error("Unexpected build cursor");
			return pages;
		}
		const next = result.next_cursor;
		if (typeof next !== "string" || !next.trim() || cursors.has(next))
			throw new Error("Incomplete build pagination");
		cursors.add(next);
		cursor = next;
	}
}
export function completeBuildLinks(pages: DataSourcePageRef[]) {
	return pages.every(
		(page) =>
			eligibleSource(page) &&
			page.properties["Local Project"]?.has_more === false,
	);
}
