import { isDeepStrictEqual } from "node:util";
import type { DataSourcePageRef } from "../notion/local-portfolio-control-tower-live.js";

// Only an exact reader can issue evidence. A clone has no entry, even when
// it is byte-for-byte identical to an issued row.
const verified = new WeakMap<
	object,
	{ kind: "inline" | "complete"; snapshot: DataSourcePageRef }
>();
export async function registerProjectPage(page: DataSourcePageRef) {
	const { consumeProjectPage } =
		await import("../notion/local-portfolio-control-tower-live.js");
	const kind = consumeProjectPage(page);
	if (!kind) throw new Error("Unverified portfolio page");
	verified.set(page, { kind, snapshot: structuredClone(page) });
}
export function pageProof(page: Pick<DataSourcePageRef, "properties">) {
	const record = verified.get(page);
	return record && isDeepStrictEqual(record.snapshot, page)
		? record.kind
		: undefined;
}
