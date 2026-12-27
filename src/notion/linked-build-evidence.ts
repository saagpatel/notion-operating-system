import { linked, activeSource } from "./build-source-reader.js";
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
			return undefined;
		throw error;
	}
	return (
		activeSource(current.archived, current.inTrash) &&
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
// A missing tied witness is tolerable. A changed one invalidates ranking. Never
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
	let witnessed = false;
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
				return false;
		}
		const result = await unchanged(api, row, buildId, ["Session Date"]);
		if (result === false) return false;
		if (result) witnessed = true;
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
			const result = await unchanged(api, row, eventId, [
				"Occurred At",
				"Signal Type",
			]);
			if (result === false) return false;
			if (result) witnessed = true;
		}
	return witnessed;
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
