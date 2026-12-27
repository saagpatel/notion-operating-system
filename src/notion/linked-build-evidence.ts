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
export async function confirmSignalInputs(
	api: DirectNotionClient,
	project: string,
	rows: DataSourcePageRef[],
	used: { id: string }[],
	source?: string,
) {
	for (const record of used) {
		const matches = rows.filter((row) => row.id === record.id);
		const row = matches[0];
		if (
			!source ||
			matches.length !== 1 ||
			!row ||
			!linked(row, project) ||
			!(await unchanged(api, row, source, Object.keys(row.properties)))
		)
			return false;
	}
	return true;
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
	const current = await api.retrievePageState(row.id);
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
