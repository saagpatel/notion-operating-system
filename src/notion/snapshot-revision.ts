export function snapshotRevision(value: unknown): value is string {
	if (
		typeof value !== "string" ||
		!/^\d{4}-\d\d-\d\dT(?:[01]\d|2[0-3]):[0-5]\d:[0-5]\d(?:\.\d+)?(?:Z|[+-](?:[01]\d|2[0-3]):[0-5]\d)$/.test(
			value,
		) ||
		!Number.isFinite(Date.parse(value))
	)
		return false;
	const date = value.slice(0, 10);
	return new Date(date).toISOString().slice(0, 10) === date;
}

// Compare timezone-aware whole seconds and all supplied fractional digits.
// Equal instants use a stable spelling independent of enumeration order.
export function newerRevision(a: string, b: string) {
	const seconds = (value: string) => Date.parse(value.replace(/\.\d+/, ""));
	const delta = seconds(a) - seconds(b);
	if (delta) return delta > 0;
	const fraction = (value: string) =>
		(/\.(\d+)/.exec(value)?.[1] ?? "").replace(/0+$/, "");
	const x = fraction(a),
		y = fraction(b);
	return x === y ? a > b : x > y;
}
