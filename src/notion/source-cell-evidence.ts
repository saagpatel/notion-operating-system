import { markedPayload, propertyKey } from "./property-evidence.js";
function usableId(id: unknown) {
	if (typeof id !== "string") return false;
	const decoded = decodeURIComponent(propertyKey(id));
	return (
		!!decoded && decoded.trim() === decoded && !/[\x00-\x1F\x7F]/.test(decoded)
	);
}
export function classification(value: unknown) {
	if (
		!value ||
		typeof value !== "object" ||
		Array.isArray(value) ||
		markedPayload(value) ||
		Object.keys(value).some(
			(k) =>
				!["id", "type", "select", "request_status", "has_more"].includes(k),
		)
	)
		return;
	const cell = value as {
		type?: unknown;
		id?: unknown;
		select?: { name?: unknown; id?: unknown };
		has_more?: unknown;
	};
	if (
		cell.type !== "select" ||
		("has_more" in cell && cell.has_more !== false) ||
		typeof cell.select?.name !== "string" ||
		!cell.select.name ||
		cell.select.name.trim() !== cell.select.name ||
		!usableId(cell.id) ||
		!usableId(cell.select.id) ||
		Object.keys(cell.select).some(
			(k) => !["id", "name", "color", "description"].includes(k),
		)
	)
		return;
	return {
		id: propertyKey(cell.id),
		option: propertyKey(cell.select.id),
		name: cell.select.name,
	};
}

// Return a comparable value only for a uniquely identifiable property.
// Domain validation (link completeness, date ranges and ranking) is separate.
export function sourceCell(properties: Record<string, unknown>, name: string) {
	if (!Object.hasOwn(properties, name)) return;
	const raw = properties[name];
	if (
		!raw ||
		typeof raw !== "object" ||
		Array.isArray(raw) ||
		markedPayload(raw) ||
		!("id" in raw) ||
		!usableId(raw.id)
	)
		return;
	const id = propertyKey(raw.id);
	if (
		Object.entries(properties).some(
			([other, value]) =>
				other !== name &&
				propertyKey((value as { id?: unknown } | null)?.id) === id,
		)
	)
		return;
	if (name === "Signal Type") return classification(raw);
	return { ...raw, id };
}
