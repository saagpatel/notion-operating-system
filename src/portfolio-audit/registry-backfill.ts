import type { DataSourcePageRef } from "../notion/local-portfolio-control-tower-live.js";
import type { ProjectIntelligenceRow } from "./project-intelligence.js";
import {
	joinProjectPages,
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
	const matches = joinProjectPages<ProjectIntelligenceRow>(
		pages,
		(selector) => {
			const resolved = dataset.lookupTruth(selector);
			if (resolved.state !== "matched") return { state: resolved.state };
			const path = resolved.row.identity.path;
			const candidates = dataset.projects.filter(
				(p) => p.relativePath === path,
			);
			if (candidates.length !== 1 || projectPath(selector.path ?? "") !== path)
				return { state: "unknown" };
			return {
				state: "matched",
				row: candidates[0]!,
				identity: resolved.identity,
			};
		},
	);
	return matches.map((match, i) => {
		const page = pages[i]!;
		if (!match.row) return undefined;
		const row = match.row;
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
