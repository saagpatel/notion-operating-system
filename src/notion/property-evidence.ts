export function marked(value: unknown) {
	return (
		typeof value === "object" &&
		value !== null &&
		("incomplete" in value ||
			"unsupported" in value ||
			("type" in value &&
				(value.type === "unsupported" || value.type === "incomplete")))
	);
}
export function incompleteEnvelope(value: unknown) {
	if (typeof value !== "object" || value === null || marked(value)) return true;
	return incompleteStatus(value);
}
export function incompleteStatus(value: object) {
	const status = (
		value as { request_status?: { type?: string; incomplete_reason?: unknown } }
	).request_status;
	return (
		status !== undefined &&
		(marked(status) ||
			status?.type !== "complete" ||
			status.incomplete_reason != null)
	);
}

// The optional key or path can be absent. A present but unreadable cell
// cannot be taken as evidence that the selector is empty.
export function conflictingTextPayload(candidate: object | undefined) {
	return (
		markedPayload(candidate) ||
		(candidate !== undefined &&
			candidate !== null &&
			Object.keys(candidate).some(
				(k) =>
					!["id", "type", "rich_text", "has_more", "request_status"].includes(
						k,
					),
			))
	);
}
export function markedPayload(value: unknown): boolean {
	return (
		(typeof value === "object" &&
			value !== null &&
			incompleteEnvelope(value)) ||
		(value !== null &&
			typeof value === "object" &&
			Object.values(value).some(markedPayload))
	);
}
export function markers(value: object) {
	return {
		...("unsupported" in value ? { unsupported: true } : {}),
		...("incomplete" in value ? { incomplete: true } : {}),
	};
}

export function encodeNotionPathSegment(value: string): string {
	try {
		return encodeURIComponent(decodeURIComponent(value));
	} catch {
		return encodeURIComponent(value);
	}
}

export function propertyKey(value: string): string;
export function propertyKey(value: unknown): string | undefined;
export function propertyKey(value: unknown) {
	return typeof value === "string" ? encodeNotionPathSegment(value) : undefined;
}

export function exclusiveRollupPayload(result: {
	type?: string;
	incomplete?: unknown;
}) {
	return (
		(result.type === "number" || result.type === "incomplete") &&
		(result.type === "number" ||
			(result.type === "incomplete" &&
				!!result.incomplete &&
				typeof result.incomplete === "object" &&
				!Array.isArray(result.incomplete) &&
				Object.keys(result.incomplete).length === 0)) &&
		Object.keys(result).every(
			(key) =>
				key === result.type ||
				key === "type" ||
				key === "function" ||
				key === "request_status",
		)
	);
}
