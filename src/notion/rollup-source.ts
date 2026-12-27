import { propertyKey } from "./property-evidence.js";
function sourceKey(id: unknown) {
	const key = propertyKey(id);
	if (!key || !decodeURIComponent(key).trim())
		throw new Error("Invalid rollup source");
	return key;
}
// One instance per read. Payload validation is separate. Never learn a
// different property or representation when advancing to another cursor.
export class RollupSource {
	private key: string | undefined;
	private kind: string | undefined;
	constructor(expectedSourceId?: string) {
		if (expectedSourceId !== undefined) this.key = sourceKey(expectedSourceId);
	}
	t; /** Call once per validated property item, including the final page. Empty pages leave the binding unchanged. */
	check(row: { id?: unknown; type?: unknown }) {
		const key = sourceKey(row?.id);
		if (
			typeof row.type !== "string" ||
			!["number", "formula", "relation", "title"].includes(row.type)
		)
			throw new Error("Invalid rollup source");

		if (
			(key === "title") !== (row.type === "title") ||
			(this.key !== undefined && this.key !== key) ||
			(this.kind !== undefined && this.kind !== row.type)
		)
			throw new Error("Conflicting rollup source");
		this.key = key;
		this.kind = row.type;
	}
}
