import type { DataSourcePageRef } from "./local-portfolio-control-tower-live.js";
import { normalizedReferenceId } from "./identity-fragment.js";
import { snapshotRevision, compareInstants } from "./snapshot-revision.js";
import { markedPayload } from "./property-evidence.js";
import { activityDate } from "../portfolio-audit/portfolio-truth.js";
export function activeSource(archived: unknown, trash: unknown) {
	return (
		(archived === false || trash === false) &&
		(archived === undefined || archived === false) &&
		(trash === undefined || trash === false)
	);
}
function completeCell(cell: object, type: string) {
	return (
		!Array.isArray(cell) &&
		!markedPayload(cell) &&
		(!("has_more" in cell) || cell.has_more === false) &&
		Object.keys(cell).every((key) =>
			["id", "type", type, "request_status", "has_more"].includes(key),
		)
	);
}
export function eligibleSource(row: DataSourcePageRef) {
	const cell = row.properties["Local Project"];
	return (
		!!normalizedReferenceId(row.id) &&
		snapshotRevision(row.lastEditedTime) &&
		cell?.type === "relation" &&
		!markedPayload(cell) &&
		Array.isArray(cell.relation) &&
		cell.relation.every(
			(item) =>
				!!normalizedReferenceId(item?.id) && Object.keys(item).length === 1,
		) &&
		new Set(cell.relation.map((item) => normalizedReferenceId(item.id)))
			.size === cell.relation.length
	);
}
export function linked(row: DataSourcePageRef, project: string) {
	return (
		eligibleSource(row) &&
		!!normalizedReferenceId(project) &&
		row.properties["Local Project"]?.relation?.some(
			(item) =>
				normalizedReferenceId(item.id) === normalizedReferenceId(project),
		)
	);
}
import type { Client } from "@notionhq/client";
import { incompleteEnvelope } from "./property-evidence.js";
import { normalizeNotionId } from "../utils/notion-id.js";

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
	const pages: DataSourcePageRef[] = [];
	const ids = new Set<string>(),
		cursors = new Set<string>();
	let cursor: string | undefined;
	if (!normalizedReferenceId(source)) throw new Error("Invalid build source");
	for (;;) {
		const result = await sdk.request<{
			object: string;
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
			result.object !== "list" ||
			!Array.isArray(result.results) ||
			typeof result.has_more !== "boolean"
		)
			throw new Error("Incomplete build inventory");
		for (const row of result.results) {
			if (
				incompleteEnvelope(row) ||
				row.object !== "page" ||
				incompleteEnvelope(row.parent) ||
				!normalizedReferenceId(row.id) ||
				row.parent?.type !== "data_source_id" ||
				Object.keys(row.parent).some(
					(key) => !["type", "database_id", "data_source_id"].includes(key),
				) ||
				normalizedReferenceId(row.parent.data_source_id) !==
					normalizedReferenceId(source) ||
				!activeSource(row.archived, row.in_trash) ||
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
export function completeBuildLinks(pages: DataSourcePageRef[]) {
	return pages.every(
		(page) =>
			eligibleSource(page) &&
			completeCell(page.properties["Local Project"]!, "relation") &&
			page.properties["Local Project"]?.has_more === false,
	);
}

// Completeness of one enumeration, independent of later source confirmation.
// A truncated relation may hide any project. A damaged date can only affect
// owners of the row when membership is complete.
export function completeRanking(
	project: string,
	builds: DataSourcePageRef[],
	events: DataSourcePageRef[],
	at: string,
) {
	if (
		!normalizedReferenceId(project) ||
		!snapshotRevision(at) ||
		!completeBuildLinks(builds) ||
		!completeBuildLinks(events) ||
		[...builds, ...events].some(
			(row) =>
				!snapshotRevision(row.lastEditedTime) ||
				compareInstants(row.lastEditedTime, at) > 0,
		)
	)
		return false;
	function dated(row: DataSourcePageRef, name: string) {
		const cell = row.properties[name];
		if (cell?.type !== "date" || !completeCell(cell, "date")) return false;
		if (cell.date === null)
			return (
				name === "Session Date" &&
				snapshotRevision(row.createdTime) &&
				!!activityDate(row.createdTime, undefined, [at, row.lastEditedTime])
			);
		return (
			!!cell.date &&
			typeof cell.date === "object" &&
			!Array.isArray(cell.date) &&
			"end" in cell.date &&
			cell.date.end === null &&
			!!activityDate(cell.date.start, undefined, [at, row.lastEditedTime])
		);
	}
	return (
		builds.every(
			(row) => !linked(row, project) || dated(row, "Session Date"),
		) &&
		events.every((row) => {
			if (!linked(row, project)) return true;
			const cell = row.properties["Signal Type"];
			if (
				cell?.type !== "select" ||
				!completeCell(cell, "select") ||
				typeof cell.select?.name !== "string" ||
				!cell.select.name.trim() ||
				cell.select.name.trim() !== cell.select.name
			)
				return false;
			return cell.select.name !== "Workflow Run" || dated(row, "Occurred At");
		})
	);
}
