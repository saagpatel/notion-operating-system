import { readPortfolioTruth } from "../portfolio-generation-reader.js";
import {
	compareInstants,
	snapshotRevision,
} from "../notion/snapshot-revision.js";
import { indexTruthProjects } from "./portfolio-truth.js";

async function reportDetails() {
	// An empty filename cannot resolve to a legacy artifact when the pointer is missing.
	const source = await readPortfolioTruth({ legacyPath: "" });
	const { generationId, generationCreatedAt, payload } = source;
	const generatedAt = payload.generated_at;
	const now = new Date().toISOString();
	if (
		!source.authoritative ||
		!generationId ||
		payload.schema_version !== "0.12.0" ||
		!snapshotRevision(generatedAt) ||
		!snapshotRevision(generationCreatedAt) ||
		compareInstants(generatedAt, generationCreatedAt) > 0 ||
		compareInstants(generationCreatedAt, now) > 0
	)
		throw new Error("Invalid generation");

	const index = indexTruthProjects(payload, undefined, {
		cutoffs: [generatedAt, generationCreatedAt, now],
	});
	const records = payload.projects;
	if (!Array.isArray(records) || index.coverage.usable !== records.length)
		throw new Error("Unresolved project identity");

	const projects = index.rows.map(({ identity, declared, derived }, i) => {
		const { project_key, path, display_name } = identity;
		if (
			!project_key ||
			!path ||
			!display_name ||
			records[i]?.identity?.path !== path ||
			index.lookup({ key: project_key }).row?.identity !== identity ||
			index.lookup({ path }).row?.identity !== identity
		)
			throw new Error("Missing or duplicate project identity");
		return {
			project_key,
			path,
			display_name,
			shared_name: (index.byTitle.get(display_name)?.length ?? 0) > 1,
			category: declared.category || null,
			stack: derived.stack.length ? derived.stack : null,
			attention_state: derived.attention_state || null,
			last_activity_day_pacific: derived.last_meaningful_activity_at,
		};
	});
	return {
		generationId,
		generatedAt,
		generationCreatedAt,
		artifactSha256: source.artifactSha256,
		coverage: index.coverage,
		projects,
	};
}

if (process.argv.length !== 2) {
	console.error(
		"Usage: node --import tsx src/portfolio-audit/report-details.ts",
	);
	process.exitCode = 2;
} else {
	try {
		console.log(JSON.stringify(await reportDetails()));
	} catch {
		console.error(
			"Portfolio details unavailable. Check the generation pointer, integrity, schema, timestamps and project identities.",
		);
		process.exitCode = 1;
	}
}
