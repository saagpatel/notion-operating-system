import { isDeepStrictEqual } from "node:util";
import { snapshotRevision } from "./snapshot-revision.js";
import { normalizedReferenceId, validReference } from "./identity-fragment.js";
import type { DirectNotionClient } from "./direct-notion-client.js";
import type { DataSourcePageRef } from "./local-portfolio-control-tower-live.js";
import { activityDate } from "../portfolio-audit/portfolio-truth.js";
import { markedPayload, propertyKey } from "./property-evidence.js";
import type { NotionPageProperty } from "./local-portfolio-control-tower-live.js";

type Columns = Record<
	string,
	{ type: string; name?: string; id?: string; writable?: boolean }
>;
export function verifiedColumn(
	columns: Columns,
	name: string,
	cell: NotionPageProperty | undefined,
	type: string,
) {
	const column = columns[name];
	return (
		column?.type === type &&
		column.writable !== false &&
		(column.name === undefined || column.name === name) &&
		typeof column.id === "string" &&
		!!column.id.trim() &&
		!markedPayload(column) &&
		cell?.type === type &&
		propertyKey(column.id) === propertyKey(cell.id) &&
		!markedPayload(cell) &&
		Object.keys(cell).every(
			(k) =>
				(type === "relation" && k === "has_more") ||
				["id", "type", type, "request_status"].includes(k),
		)
	);
}
// null denotes a verified empty date. An unreadable or ranged date cannot be replaced.
export function destinationDate(
	columns: Columns,
	name: string,
	cell: NotionPageProperty | undefined,
	at: string,
) {
	if (!verifiedColumn(columns, name, cell, "date")) return undefined;
	if (cell?.date === null) return null;
	if (
		!cell?.date ||
		typeof cell.date !== "object" ||
		Array.isArray(cell.date) ||
		("end" in cell.date && cell.date.end != null)
	)
		return undefined;
	return activityDate(cell.date.start, undefined, [at]) ?? undefined;
}

export function sourceDay(cell: NotionPageProperty | undefined, at: string) {
	return cell?.type === "date" && !markedPayload(cell)
		? (activityDate(cell.date?.start, undefined, [at]) ?? "")
		: "";
}

// Notion offers no conditional page update. Narrow the race and surface conflicts.
export async function confirmPage(
	api: DirectNotionClient,
	page: DataSourcePageRef,
	source: string,
	fields: string[],
) {
	const now = await api.retrievePageState(page.id);
	const titles = (properties: Record<string, unknown>) =>
		Object.keys(properties).filter(
			(k) => (properties[k] as { type?: unknown } | null)?.type === "title",
		);
	const selectors = titles(page.properties);
	const refreshed = titles(now.properties);
	const key = selectors[0];
	const title = key ? page.properties[key] : undefined;
	const required = [
		...fields,
		...(fields.includes("Last Meaningful Work") ? ["Last Active"] : []),
	];
	const present = (properties: Record<string, unknown>, key: string) => {
		const cell = properties[key];
		return (
			Object.hasOwn(properties, key) &&
			cell !== null &&
			typeof cell === "object" &&
			!Array.isArray(cell) &&
			"type" in cell &&
			typeof cell.type === "string" &&
			Object.hasOwn(cell, cell.type) &&
			!markedPayload(cell)
		);
	};
	if (
		selectors.length !== 1 ||
		refreshed.length !== 1 ||
		!key ||
		refreshed[0] !== key ||
		!title ||
		markedPayload(title) ||
		(title.has_more !== undefined && title.has_more !== false) ||
		!Array.isArray(title.title) ||
		!title.title.length ||
		title.title.length >= 25 ||
		title.title.some((fragment) => !validReference(fragment)) ||
		!page.title.trim() ||
		title.title.map((fragment) => fragment.plain_text).join("") !==
			page.title ||
		now.title !== page.title ||
		!fields.length ||
		required.some(
			(name) =>
				!present(page.properties, name) || !present(now.properties, name),
		) ||
		!normalizedReferenceId(source) ||
		normalizedReferenceId(now.parentDataSourceId) !==
			normalizedReferenceId(source) ||
		now.parentType !== "data_source_id" ||
		now.inTrash !== false ||
		now.archived !== false ||
		!normalizedReferenceId(page.id) ||
		normalizedReferenceId(now.id) !== normalizedReferenceId(page.id) ||
		!snapshotRevision(page.lastEditedTime) ||
		now.lastEditedTime !== page.lastEditedTime ||
		[...selectors, "Project Key", "Local Path", ...required].some(
			(name) => !isDeepStrictEqual(page.properties[name], now.properties[name]),
		)
	)
		throw new Error(
			"Project changed or could not be verified before update. Refresh the inventory.",
		);
}
