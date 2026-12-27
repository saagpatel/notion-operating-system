export { readBuildSources, activeSource } from "./build-source-list.js";
import type { DataSourcePageRef } from "./local-portfolio-control-tower-live.js";
import { normalizedReferenceId } from "./identity-fragment.js";
import { snapshotRevision, compareInstants } from "./snapshot-revision.js";
import { markedPayload } from "./property-evidence.js";
import { activityDate } from "../portfolio-audit/portfolio-truth.js";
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
		(!("sourceObservedAt" in row) ||
			(snapshotRevision(row.sourceObservedAt) &&
				compareInstants(row.lastEditedTime, row.sourceObservedAt) <= 0)) &&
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
	allowCreation: ((row: DataSourcePageRef) => boolean) | null = () => true,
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
		if (cell.date === null && allowCreation === null)
			return name === "Session Date";
		if (cell.date === null)
			return (
				name === "Session Date" &&
				allowCreation?.(row) &&
				snapshotRevision(row.createdTime) &&
				!!activityDate(row.createdTime, undefined, [at, row.lastEditedTime])
			);
		return (
			!!cell.date &&
			typeof cell.date === "object" &&
			!Array.isArray(cell.date) &&
			Object.keys(cell.date).every((key) =>
				["start", "end", "time_zone"].includes(key),
			) &&
			(!("time_zone" in cell.date) || cell.date.time_zone === null) &&
			"end" in cell.date &&
			cell.date.end === null &&
			// Ranking requires readable evidence. sourceDay separately enforces both
			// cutoffs, allowing an older eligible row to win over a scheduled date.
			typeof cell.date.start === "string" &&
			(cell.date.start.length === 10 || snapshotRevision(cell.date.start)) &&
			!!activityDate(cell.date.start, "9999-12-31")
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
				Object.keys(cell.select).some(
					(key) => !["id", "name", "color", "description"].includes(key),
				) ||
				!cell.select.name.trim() ||
				cell.select.name.trim() !== cell.select.name
			)
				return false;
			return cell.select.name !== "Workflow Run" || dated(row, "Occurred At");
		})
	);
}
