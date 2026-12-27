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
