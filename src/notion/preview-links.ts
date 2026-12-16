import { maybeNormalizeNotionId } from "../utils/notion-id.js";
import type { DataSourcePageRef } from "./local-portfolio-control-tower-live.js";

// Validate the raw Notion relations before choosing a policy or resolving a
// provider. A partial list cannot prove there is exactly one linked record.
export function previewLinkProblem(
	page: Pick<DataSourcePageRef, "properties"> | undefined,
	policies: ReadonlyArray<{ id: string }>,
	sources: ReadonlyArray<{ id: string }>,
): string | undefined {
	for (const [name, records] of [
		["Policy", policies],
		["Target Source", sources],
	] as const) {
		const property = page?.properties[name];
		const id = maybeNormalizeNotionId(property?.relation?.[0]?.id);
		if (
			property?.type !== "relation" ||
			property.has_more ||
			property.relation?.length !== 1 ||
			!id ||
			records.filter((record) => record.id === id).length !== 1
		) {
			return (
				"Preview requires exactly one complete, resolvable " +
				name +
				" relation."
			);
		}
	}
	return undefined;
}
