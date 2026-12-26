import { propertyKey } from "./property-evidence.js";
// One instance per read. Payload validation is separate. Never learn a
// different property or representation when advancing to another cursor.
export class RollupSource {
	private key: string | undefined;
	private kind: string | undefined;
	constructor(expectedSourceId?: string) {
		if (
			expectedSourceId !== undefined &&
			(typeof expectedSourceId !== "string" || !expectedSourceId.trim())
		)
			throw new Error("Invalid rollup source");
		this.key = propertyKey(expectedSourceId);
	}
	check(row: { id?: unknown; type?: unknown }) {
		if (
			typeof row?.id !== "string" ||
			!row.id.trim() ||
			typeof row.type !== "string" ||
			!["number", "formula", "relation", "title"].includes(row.type)
		)
			throw new Error("Invalid rollup source");
		const key = propertyKey(row.id);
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
