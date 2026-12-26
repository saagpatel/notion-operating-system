import type { DataSourcePageRef } from "../notion/local-portfolio-control-tower-live.js";
import type { ProjectIntelligenceRow } from "./project-intelligence.js";
import {
	joinProjectPages,
	pageIdentity,
	projectPath,
	type TruthIndex,
} from "./portfolio-truth.js";

export function planRegistryBackfill(
	pages: DataSourcePageRef[],
	dataset: {
		projects: ProjectIntelligenceRow[];
		lookupTruth: TruthIndex["lookup"];
	},
) {
	const matches = joinProjectPages(pages, dataset.lookupTruth);
	return matches.map((match, i) => {
		const page = pages[i]!;
		const selector = pageIdentity(page);
		if (!match.row || !selector) return undefined;
		const path = match.row.identity.path;
		const candidates = dataset.projects.filter((p) => p.relativePath === path);
		if (candidates.length !== 1 || projectPath(selector.path ?? "") !== path)
			return undefined;
		const row = candidates[0]!;
		const properties: Record<string, unknown> = {};
		for (const [name, value] of [
			["Primary Tool", row.primaryTool],
			["Context Quality", row.contextQuality],
		] as const) {
			const cell = page.properties[name];
			if (
				cell?.type === "select" &&
				cell.select === null &&
				value.trim() &&
				value !== "unknown"
			)
				properties[name] = { select: { name: value } };
		}
		return { pageId: page.id, row, properties };
	});
}
