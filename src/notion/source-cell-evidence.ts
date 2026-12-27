import { markedPayload, propertyKey } from "./property-evidence.js";
function canonicalId(id: unknown) {
	if (typeof id !== "string") return;
	try {
		const key = propertyKey(id);
		const decoded = decodeURIComponent(key);
		if (
			decoded &&
			decoded.trim() === decoded &&
			!/[\x00-\x1F\x7F]/.test(decoded)
		)
			return key;
	} catch (error) {
		if (!(error instanceof URIError)) throw error;
	}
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
	const id = canonicalId(cell.id),
		option = canonicalId(cell.select?.id);
	if (
		cell.type !== "select" ||
		("has_more" in cell && cell.has_more !== false) ||
		typeof cell.select?.name !== "string" ||
		!cell.select.name ||
		cell.select.name.trim() !== cell.select.name ||
		!id ||
		!option ||
		Object.keys(cell.select).some(
			(k) => !["id", "name", "color", "description"].includes(k),
		)
	)
		return;
	return {
		id,
		option,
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
		!("id" in raw)
	)
		return;
	const id = canonicalId(raw.id);
	if (!id) return;
	if (
		Object.entries(properties).some(
			([other, value]) =>
				other !== name &&
				canonicalId((value as { id?: unknown } | null)?.id) === id,
		)
	)
		return;
	if (name === "Signal Type") return classification(raw);
	return { ...raw, id };
}
