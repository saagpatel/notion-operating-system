import { losAngelesToday } from "../utils/date.js";

export function activityDate(
	value: unknown,
	observed = losAngelesToday(),
): string | null {
	if (
		typeof value !== "string" ||
		!/^\d{4}-\d{2}-\d{2}(?:T(?:[01]\d|2[0-3]):[0-5]\d:[0-5]\d(?:\.\d+)?(?:Z|[+-]\d{2}:\d{2})?)?$/.test(
			value,
		) ||
		!Number.isFinite(Date.parse(value))
	)
		return null;
	const day = value.slice(0, 10);
	if (new Date(day).toISOString().slice(0, 10) !== day) return null;
	const localDay = /(?:Z|[+-]\d{2}:\d{2})$/.test(value)
		? losAngelesToday(new Date(value))
		: day;
	return localDay <= observed ? localDay : null;
}
