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

type Pages =
	import("./local-portfolio-control-tower-live.js").DataSourcePageRef[];
type Matches = ReturnType<
	typeof import("../portfolio-audit/project-intelligence.js").joinIntelligencePages
>;
export function inventoryConflicts(
	initial: Pages,
	matches: Matches,
	join: (pages: Pages) => Matches,
) {
	const conflicts = new Set<string>(),
		disputed = new Set<string>();
	const edits = new Map<string, Set<string>>();
	return {
		conflicts,
		disputed,
		changed(id: string, fields: string[]) {
			const changed = edits.get(id);
			return fields.some(
				(name) =>
					changed?.has(name) ||
					(name === "Last Meaningful Work" && changed?.has("Last Active")),
			);
		},
		observe(fresh: Pages) {
			const current = join(fresh);
			const seen = new Map<string, number>();
			for (const [i, page] of fresh.entries()) {
				if (seen.has(page.id)) conflicts.add(page.id);
				seen.set(page.id, i);
			}
			for (const [i, page] of initial.entries()) {
				const j = seen.get(page.id);
				if (j === undefined) {
					conflicts.add(page.id);
					continue;
				}
				const next = fresh[j]!;
				if (next.lastEditedTime !== page.lastEditedTime) conflicts.add(page.id);
				if (
					matches[i]?.state === "matched" &&
					(current[j]?.state !== "matched" ||
						current[j]?.row !== matches[i]?.row)
				)
					disputed.add(page.id);
				const fields = edits.get(page.id) ?? new Set<string>();
				for (const name of new Set([
					...Object.keys(page.properties),
					...Object.keys(next.properties),
				])) {
					if (!isDeepStrictEqual(next.properties[name], page.properties[name]))
						fields.add(name);
				}
				if (
					fields.has("Local Path") ||
					fields.has("Project Key") ||
					page.title !== next.title
				)
					disputed.add(page.id);
				edits.set(page.id, fields);
			}
		},
	};
}
