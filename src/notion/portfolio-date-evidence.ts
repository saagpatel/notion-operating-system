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
		Object.keys(cell).every((k) =>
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
	if (!cell?.date || ("end" in cell.date && cell.date.end != null))
		return undefined;
	return activityDate(cell.date.start, undefined, [at]) ?? undefined;
}

export function sourceDay(cell: NotionPageProperty | undefined, at: string) {
	return cell?.type === "date" && !markedPayload(cell)
		? (activityDate(cell.date?.start, undefined, [at]) ?? "")
		: "";
}
