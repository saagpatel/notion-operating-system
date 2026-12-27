import path from "node:path";
import { homedir } from "node:os";
import { readPortfolioTruth } from "../portfolio-generation-reader.js";
import { indexTruthProjects } from "./portfolio-truth.js";
import {
	snapshotRevision,
	compareInstants,
} from "../notion/snapshot-revision.js";
import {
	projectLabel,
	uniqueLabels,
	equivalentLabel,
} from "./unique-labels.js";

type Owner = { projectName: string; relativePath: string };
export async function loadRegistry(projectsRoot: string) {
	// Never silently join a custom workspace to the default machine generation.
	if (
		projectsRoot !== path.join(homedir(), "Projects") &&
		!process.env.PORTFOLIO_GENERATION_ROOT
	)
		throw new Error("Custom projects root requires PORTFOLIO_GENERATION_ROOT");
	// Discovery passes the raw root to readdir but joins child paths.
	// Never accept a parent segment that could cross a symlink differently.
	if (projectsRoot.split(path.sep).includes(".."))
		throw new Error("Projects root must not contain parent segments");
	const source = await readPortfolioTruth({ legacyPath: "" });
	const { generationCreatedAt, payload } = source;
	const generatedAt = payload.generated_at;
	if (
		!source.authoritative ||
		!source.generationId ||
		payload.schema_version !== "0.12.0" ||
		!snapshotRevision(generatedAt) ||
		!snapshotRevision(generationCreatedAt) ||
		compareInstants(generatedAt, generationCreatedAt) > 0 ||
		compareInstants(generationCreatedAt, new Date().toISOString()) > 0
	)
		throw new Error("Invalid registry generation");
	const index = indexTruthProjects(payload);
	const records = payload.projects;
	if (
		!Array.isArray(records) ||
		index.coverage.usable !== records.length ||
		index.rows.some(
			({ identity }, i) =>
				!identity.project_key ||
				!identity.display_name ||
				!identity.path ||
				identity.path !== records[i]?.identity?.path,
		)
	)
		throw new Error("Invalid registry ownership");
	// Shared reporting normalizes text. Only forward a stack if parsing
	// preserved every original label exactly, including whitespace.
	const stacks = new Map(
		index.rows.map((row, i) => {
			const raw: unknown = records[i]?.derived?.stack;
			const parsed = row.derived.stack;
			const unchanged =
				Array.isArray(raw) &&
				parsed.length === raw.length &&
				parsed.every((label, j) => label === raw[j]);
			return [row, unchanged ? parsed : []] as const;
		}),
	);
	const labels = uniqueLabels(index.rows, (row) =>
		projectLabel(row.identity.display_name),
	);
	return (inventory: Owner[]) => {
		const owners = uniqueLabels(inventory, (p) => projectLabel(p.projectName));
		const paths = uniqueLabels(inventory, (p) => p.relativePath);
		return (project: Owner) => {
			const { relativePath, projectName } = project;
			if (paths.get(relativePath)?.projectName !== projectName) return;
			const row = index.lookup({ path: relativePath }).row;
			if (!row || row.identity.path !== relativePath) return;
			// An exact name/path pair is sufficient even for namesakes.
			if (row.identity.display_name !== projectName) {
				const key = projectLabel(projectName);
				if (
					!equivalentLabel(projectName, row.identity.display_name) ||
					!owners.get(key) ||
					labels.get(key) !== row
				)
					return;
			}
			return {
				...row.registry,
				verifiedStack: stacks.get(row) ?? [],
				tool: row.registry.tool === "unknown" ? "" : row.registry.tool,
			};
		};
	};
}
