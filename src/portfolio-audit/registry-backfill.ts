import {
	richTextValue,
	type DataSourcePageRef,
} from "../notion/local-portfolio-control-tower-live.js";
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
	const lookupLocal: TruthIndex["lookup"] = (selector) => {
		if (!selector.key && !selector.path) return { state: "unknown" };
		const names = dataset.projects.filter(
			(p) => p.projectName === selector.title,
		);
		const resolved = dataset.lookupTruth(
			selector,
			names.length === 1 ? names[0]!.relativePath : undefined,
		);
		if (resolved.state !== "matched") return resolved;
		const path = resolved.row.identity.path;
		const supplied = projectPath(selector.path ?? "");
		if (
			supplied &&
			supplied !== path &&
			dataset.projects.some((p) => p.relativePath === supplied)
		)
			return { state: "unknown" };
		const owners = dataset.projects.filter((p) => p.relativePath === path);
		if (owners.length !== 1) return { state: "unknown" };
		const localTitle = owners[0]!.projectName;
		if (
			selector.title &&
			selector.title !== resolved.row.identity.display_name &&
			selector.title !== localTitle &&
			dataset.projects.some((p) => p.projectName === selector.title)
		)
			return { state: "unknown" };
		return { ...resolved, localTitle };
	};
	const matches = joinProjectPages(pages, lookupLocal);
	return matches.map((match, i) => {
		const page = pages[i]!;
		const selector = pageIdentity(page);
		if (!match.row || !selector) return undefined;
		const path = match.row.identity.path;
		const candidates = dataset.projects.filter((p) => p.relativePath === path);
		const supplied = projectPath(selector.path ?? "");
		if (candidates.length !== 1 || (!supplied && !selector.key))
			return undefined;
		const row = candidates[0]!;
		const properties: Record<string, unknown> = {};
		if (
			!supplied &&
			page.properties["Local Path"]?.type === "rich_text" &&
			path.length <= 2000
		)
			properties["Local Path"] = richTextValue(path);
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
