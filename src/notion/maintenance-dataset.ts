import { isDeepStrictEqual } from "node:util";
import { buildProjectIntelligenceDataset } from "../portfolio-audit/project-intelligence.js";

// A missing local source must not disable directly linked Notion evidence.
export async function maintenanceDataset() {
	try {
		return await buildProjectIntelligenceDataset();
	} catch {
		return {
			projects: [],
			scope: { sourceCoverage: { source: "unavailable" as const } },
			lookupTruth: () => ({ state: "unknown" as const }),
			sourcesUnchanged: async () => false,
		};
	}
}

export function inventoryConflicts(
	initial: import("./local-portfolio-control-tower-live.js").DataSourcePageRef[],
) {
	const conflicts = new Set<string>();
	return {
		conflicts,
		observe(fresh: typeof initial) {
			const seen = new Map<string, (typeof initial)[number]>();
			for (const page of fresh) {
				if (seen.has(page.id)) conflicts.add(page.id);
				seen.set(page.id, page);
			}
			for (const page of initial) {
				const next = seen.get(page.id);
				if (
					!next ||
					next.lastEditedTime !== page.lastEditedTime ||
					!isDeepStrictEqual(next.properties, page.properties)
				)
					conflicts.add(page.id);
			}
		},
	};
}
