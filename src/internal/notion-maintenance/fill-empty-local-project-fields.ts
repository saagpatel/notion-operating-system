import {
	confirmBuildDate,
	eligibleSource,
	confirmSignalInputs,
} from "../../notion/linked-build-evidence.js";
import { normalizedReferenceId } from "../../notion/identity-fragment.js";
import { isDeepStrictEqual } from "node:util";
import {
	confirmPage,
	sourceDay,
	destinationDate,
	verifiedColumn,
} from "../../notion/portfolio-date-evidence.js";
import "../../config/load-default-env.js";

import {
	activityDate,
	validKey,
	pageIdentity,
	projectPath,
} from "../../portfolio-audit/portfolio-truth.js";
import { markedPayload, propertyKey } from "../../notion/property-evidence.js";
import { isDirectExecution } from "../../cli/legacy.js";
import { createNotionSdkClient } from "../../notion/notion-sdk.js";

import { recordCommandOutputSummary } from "../../cli/command-summary.js";
import { resolveRequiredNotionToken } from "../../cli/context.js";
import {
	buildProjectIntelligenceDataset,
	joinIntelligencePages,
	type ProjectIntelligenceRow,
} from "../../portfolio-audit/project-intelligence.js";
import { losAngelesToday } from "../../utils/date.js";
import { toErrorMessage } from "../../utils/errors.js";
import { DirectNotionClient } from "../../notion/direct-notion-client.js";
import {
	type ControlTowerBuildSessionRecord,
	loadLocalPortfolioControlTowerConfig,
} from "../../notion/local-portfolio-control-tower.js";
import {
	type DataSourcePageRef,
	dateValue,
	datePropertyValue,
	fetchAllPages,
	fetchProjectInventory,
	richTextValue,
	selectPropertyValue,
	selectValue,
	textValue,
	toBuildSessionRecord,
} from "../../notion/local-portfolio-control-tower-live.js";
import {
	toExecutionTaskRecord,
	toProjectDecisionRecord,
	toWorkPacketRecord,
} from "../../notion/local-portfolio-execution-live.js";
import {
	buildExternalSignalSummary,
	type ExternalSignalEventRecord,
	type ExternalSignalSummary,
} from "../../notion/local-portfolio-external-signals.js";
import {
	toExternalSignalEventRecord,
	toExternalSignalSourceRecord,
} from "../../notion/local-portfolio-external-signals-live.js";
import {
	buildProjectIntelligenceContext,
	buildRecommendation,
	type ProjectRecommendation,
} from "../../notion/local-portfolio-intelligence.js";
import {
	toIntelligenceProjectRecord,
	toResearchLibraryRecord,
	toSkillLibraryRecord,
	toToolMatrixRecord,
} from "../../notion/local-portfolio-intelligence-live.js";
import { renderInternalScriptHelp, shouldShowHelp } from "./help.js";
import { WorkspaceIds } from "../../config/workspace-ids.js";

const TODAY = losAngelesToday();

interface Flags {
	live: boolean;
	today: string;
}

interface FieldPlan {
	title: string;
	pageId: string;
	properties: Record<string, unknown>;
	updatedFields: string[];
}

interface LiveProjectSnapshot {
	title: string;
	status: string;
	pipelineStage: string;
	currentState: string;
	portfolioCall: string;
	category: string;
	summary: string;
	sourceGroup: string;
	localPath: string;
	auditNotes: string;
	verdict: string;
	oneLinePitch: string;
	nextMove: string;
	biggestBlocker: string;
	lastActive: string;
	stack: string;
	projectShape: string[];
	deploymentSurface: string[];
	docsQuality: string;
	testPosture: string;
	evidenceConfidence: string;
	startHere: string;
	primaryRunCommand: string;
	primaryContextDoc: string;
	setupFriction: string;
	runsLocally: string;
	lastMeaningfulWork: string;
	primaryUser: string;
	problemSolved: string;
	valueOutcome: string;
	buildMaturity: string;
	shipReadiness: string;
	effortToDemo: string;
	effortToShip: string;
	monetizationValue: string;
	keyIntegrations: string;
	projectHealthNotes: string;
	knownRisks: string;
	whatWorks: string;
	missingCorePieces: string;
	primaryTool: string;
	contextQuality: string;
	completion: string;
	readiness: string;
	mergedInto: string;
	integrationTags: string[];
	lastBuildSessionDate: string;
	externalSignalCoverage: string;
	latestExternalActivity: string;
	latestDeploymentStatus: string;
	openPrCount: number | null;
	recentFailedWorkflowRuns: number | null;
	externalSignalUpdated: string;
	recommendationLane: string;
	recommendationScore: number | null;
	recommendationConfidence: string;
	recommendationUpdated: string;
}

function parseFlags(argv: string[]): Flags {
	let live = false;
	let today = TODAY;

	for (let index = 0; index < argv.length; index += 1) {
		const current = argv[index];
		if (current === "--live") {
			live = true;
			continue;
		}
		if (current === "--today") {
			today = argv[index + 1] ?? today;
			index += 1;
		}
	}

	return { live, today };
}

export async function main(argv = process.argv.slice(2)): Promise<void> {
	if (shouldShowHelp(argv)) {
		process.stdout.write(
			renderInternalScriptHelp({
				command: "npm run portfolio-audit:fill-empty-local-project-fields --",
				description:
					"Backfill missing Local Portfolio Project fields from intelligence, execution, and external-signal evidence.",
				options: [
					{ flag: "--help, -h", description: "Show this help message." },
					{ flag: "--live", description: "Apply the field updates in Notion." },
					{
						flag: "--today <date>",
						description: "Override the YYYY-MM-DD date anchor.",
					},
				],
			}),
		);
		return;
	}

	const flags = parseFlags(argv);
	const token = resolveRequiredNotionToken(
		"NOTION_TOKEN is required to fill empty local project fields",
	);
	const api = new DirectNotionClient(token);
	const sdk = createNotionSdkClient(token);
	const config = await loadLocalPortfolioControlTowerConfig();
	const workspaceIds = await WorkspaceIds.load();
	const source = workspaceIds.getDataSource("localProjects");
	const readSchema = async () => {
		const result = await sdk.request<ChoiceSchema>({
			path: "data_sources/" + source,
			method: "get",
		});
		if (
			!normalizedReferenceId(source) ||
			normalizedReferenceId(result.id) !== normalizedReferenceId(source) ||
			markedPayload(result)
		)
			throw new Error("Incomplete project schema");
		return result;
	};
	const schema = await readSchema();

	const [
		{ projects: intelligenceProjects, scope, lookupTruth },
		pages,
		buildPages,
		researchPages,
		skillPages,
		toolPages,
		decisionPages,
		packetPages,
		taskPages,
		sourcePages,
		eventPages,
	] = await Promise.all([
		buildProjectIntelligenceDataset(),
		fetchProjectInventory(sdk, source, "Name", schema, true),
		fetchAllPages(sdk, config.relatedDataSources.buildLogId, "Title"),
		fetchAllPages(sdk, config.relatedDataSources.researchId, "Title"),
		fetchAllPages(sdk, config.relatedDataSources.skillsId, "Title"),
		fetchAllPages(sdk, config.relatedDataSources.toolsId, "Title"),
		fetchAllPages(sdk, config.phase2Execution!.decisions.dataSourceId, "Title"),
		fetchAllPages(sdk, config.phase2Execution!.packets.dataSourceId, "Title"),
		fetchAllPages(sdk, config.phase2Execution!.tasks.dataSourceId, "Title"),
		config.phase5ExternalSignals
			? fetchAllPages(
					sdk,
					config.phase5ExternalSignals.sources.dataSourceId,
					"Title",
				)
			: Promise.resolve([]),
		config.phase5ExternalSignals
			? fetchAllPages(
					sdk,
					config.phase5ExternalSignals.events.dataSourceId,
					"Title",
				)
			: Promise.resolve([]),
	]);

	const at = new Date().toISOString();
	const matches = joinIntelligencePages(
		pages,
		intelligenceProjects,
		lookupTruth,
	);
	const buildSessions = buildPages.filter(eligibleSource).map((page) => ({
		...toBuildSessionRecord(page),
		sessionDate: sourceDay(page.properties["Session Date"], at),
	}));
	const research = researchPages.map((page) => toResearchLibraryRecord(page));
	const skills = skillPages.map((page) => toSkillLibraryRecord(page));
	const tools = toolPages.map((page) => toToolMatrixRecord(page));
	const decisions = decisionPages.map((page) => toProjectDecisionRecord(page));
	const packets = packetPages.map((page) => toWorkPacketRecord(page));
	const tasks = taskPages.map((page) => toExecutionTaskRecord(page));
	const sources = sourcePages.filter(eligibleSource).map((page) => ({
		...toExternalSignalSourceRecord(page),
		lastSyncedAt: sourceDay(page.properties["Last Synced At"], at),
	}));
	const events = eventPages
		.filter(eligibleSource)
		.filter(
			(row) =>
				row.properties["Signal Type"]?.type === "select" &&
				!markedPayload(row.properties["Signal Type"]),
		)
		.map((page) => ({
			...toExternalSignalEventRecord(page),
			occurredAt: sourceDay(page.properties["Occurred At"], at),
		}));
	const buildSessionsByProjectId = groupBuildSessionsByProjectId(buildSessions);
	const workflowRunsByProjectId = groupWorkflowRunsByProjectId(events);

	let withheldSources = 0;
	let withheldOwnership = 0,
		withheldSchema = 0;
	const plans: FieldPlan[] = [];
	const failures: Array<{ title: string; error: string }> = [];

	for (const [index, page] of pages.entries()) {
		const intelligence =
			scope.sourceCoverage.source === "generation"
				? matches[index]?.row
				: undefined;

		const live = readLiveProjectSnapshot(page);
		const activityCell = destinationDate(
			schema.properties,
			"Last Active",
			page.properties["Last Active"],
			at,
		);
		live.lastActive = activityCell ?? "";
		const project = toIntelligenceProjectRecord(page);
		const summary = buildExternalSignalSummary({
			project,
			sources,
			events,
			today: flags.today,
		});
		const recommendation = buildRecommendation(
			buildProjectIntelligenceContext({
				project: {
					...project,
					externalSignalCoverage: summary.coverage,
					latestExternalActivity: summary.latestExternalActivity,
					latestDeploymentStatus: summary.latestDeploymentStatus,
					openPrCount: summary.openPrCount,
					recentFailedWorkflowRuns: summary.recentFailedWorkflowRuns,
					externalSignalUpdated: summary.externalSignalUpdated,
				},
				researchRecords: research,
				skillRecords: skills,
				toolRecords: tools,
				decisions,
				packets,
				tasks,
				buildSessions,
				today: flags.today,
			}),
			summary,
		);
		const buildProperties =
			destinationDate(
				schema.properties,
				"Last Build Session Date",
				page.properties["Last Build Session Date"],
				at,
			) === null
				? buildDateProperties(
						live.lastBuildSessionDate,
						flags.today,
						{
							buildSessions: buildSessionsByProjectId.get(page.id) ?? [],
							workflowRuns: workflowRunsByProjectId.get(page.id) ?? [],
						},
						at,
					)
				: {};
		const plan = intelligence
			? buildFieldPlan(
					page,
					verifiedSelections(page, intelligence, schema),
					live,
					intelligence,
					flags.today,
					recommendation,
					summary,
					buildProperties,
					activityCell !== undefined,
				)
			: linkedBuildPlan(page, buildProperties);
		if (!plan) {
			continue;
		}

		for (const name of plan.updatedFields) {
			const value = plan.properties[name] as Record<string, unknown>;
			const cell = page.properties[name];
			const column = schema.properties[name];
			if (
				"date" in value &&
				destinationDate(schema.properties, name, cell, at) === null
			)
				continue;
			if (
				"rich_text" in value &&
				verifiedColumn(schema.properties, name, cell, "rich_text") &&
				Array.isArray(cell?.rich_text) &&
				(cell.rich_text.length === 0 || name === "Local Path")
			)
				continue;
			if (
				"number" in value &&
				verifiedColumn(schema.properties, name, cell, "number") &&
				cell?.number === null &&
				Number.isFinite(value.number)
			)
				continue;
			if (
				"select" in value &&
				verifiedColumn(schema.properties, name, cell, "select") &&
				cell?.select === null
			) {
				const requested = value.select as { id?: string; name?: string };
				const options = column?.select?.options;
				if (Array.isArray(options)) {
					const hits = options.filter((o) =>
						requested.id ? o?.id === requested.id : o?.name === requested.name,
					);
					const id = hits[0]?.id;
					if (
						hits.length === 1 &&
						typeof id === "string" &&
						id.trim() &&
						options.filter((o) => o?.id === id).length === 1
					) {
						plan.properties[name] = { select: { id } };
						continue;
					}
				}
			}
			delete plan.properties[name];
		}
		// A missing schema column cannot split a key/path repair.
		if (
			("Project Key" in plan.properties || "Local Path" in plan.properties) &&
			plan.updatedFields.some(
				(k) =>
					(k === "Project Key" || k === "Local Path") &&
					!(k in plan.properties),
			)
		) {
			delete plan.properties["Project Key"];
			delete plan.properties["Local Path"];
		}
		plan.updatedFields = Object.keys(plan.properties);
		if (!plan.updatedFields.length) continue;
		if (!flags.live) {
			plans.push(plan);
			continue;
		}
		try {
			const buildField = "Last Build Session Date";
			if (
				intelligence &&
				plan.updatedFields.some((name) => name !== buildField)
			) {
				const fresh = await fetchProjectInventory(
					sdk,
					source,
					"Name",
					schema,
					true,
				);
				if (
					!stillOwnsIdentity(
						page.id,
						intelligence,
						fresh,
						intelligenceProjects,
						lookupTruth,
					)
				) {
					for (const name of plan.updatedFields)
						if (name !== buildField) delete plan.properties[name];
					withheldOwnership++;
				}
			}
			// Re-read the exact schema after potentially slow inventory checks. Require
			// the same destination descriptor including the selected name and option ID.
			const day = (
				plan.properties[buildField] as { date?: { start?: string } } | undefined
			)?.date?.start;
			if (
				day &&
				!(await confirmBuildDate(
					api,
					page.id,
					day,
					at,
					buildPages,
					config.relatedDataSources.buildLogId,
					eventPages,
					config.phase5ExternalSignals?.events.dataSourceId,
				))
			) {
				delete plan.properties[buildField];
				withheldSources++;
			}
			const derived = [
				"Recommendation Lane",
				"Recommendation Confidence",
				"Recommendation Updated",
				"Recommendation Score",
				"Latest External Activity",
				"External Signal Coverage",
				"External Signal Updated",
				"Latest Deployment Status",
				"Open PR Count",
				"Recent Failed Workflow Runs",
			];
			if (
				derived.some((name) => Object.hasOwn(plan.properties, name)) &&
				(!(await confirmSignalInputs(
					api,
					page.id,
					eventPages,
					summary.recentEvents,
					config.phase5ExternalSignals?.events.dataSourceId,
				)) ||
					!(await confirmSignalInputs(
						api,
						page.id,
						sourcePages,
						summary.mappedSources,
						config.phase5ExternalSignals?.sources.dataSourceId,
					)))
			) {
				for (const name of derived) delete plan.properties[name];
				withheldSources++;
			}
			const current = await readSchema();
			for (const name of Object.keys(plan.properties)) {
				if (
					!isDeepStrictEqual(schema.properties[name], current.properties[name])
				) {
					delete plan.properties[name];
					withheldSchema++;
				}
			}
			if (
				["Project Key", "Local Path"].some(
					(name) =>
						plan.updatedFields.includes(name) &&
						!Object.hasOwn(plan.properties, name),
				)
			) {
				delete plan.properties["Project Key"];
				delete plan.properties["Local Path"];
			}
			if (
				!isDeepStrictEqual(
					schema.properties["Last Active"],
					current.properties["Last Active"],
				)
			)
				delete plan.properties["Last Meaningful Work"];
			plan.updatedFields = Object.keys(plan.properties);
			if (!plan.updatedFields.length) continue;
			plans.push(plan);
			await confirmPage(
				api,
				page,
				source,
				plan.updatedFields,
				current.properties,
			);
			await api.updatePageProperties({
				pageId: page.id,
				properties: plan.properties,
			});
		} catch (error) {
			failures.push({
				title: page.title,
				error: toErrorMessage(error),
			});
		}
	}

	const fieldCounts = new Map<string, number>();
	for (const plan of plans) {
		for (const field of plan.updatedFields) {
			fieldCounts.set(field, (fieldCounts.get(field) ?? 0) + 1);
		}
	}

	const output = {
		ok: failures.length === 0,
		live: flags.live,
		scannedProjects: pages.length,
		sourceCoverage: scope.sourceCoverage,
		unknownProjects: matches.filter((match) => match.state === "unknown")
			.length,
		ambiguousProjects: matches.filter((match) => match.state === "ambiguous")
			.length,
		projectsNeedingUpdates: plans.length,
		withheldSources,
		withheldOwnership,
		withheldSchema,
		fieldCounts: Object.fromEntries(
			[...fieldCounts.entries()].sort((left, right) => right[1] - left[1]),
		),
		failures,
		sample: plans.slice(0, 20).map((plan) => ({
			title: plan.title,
			updatedFields: plan.updatedFields,
		})),
	};

	if (failures.length) process.exitCode = 1;
	recordCommandOutputSummary(output);
	console.log(JSON.stringify(output, null, 2));
}

export function stillOwnsIdentity(
	id: string,
	expected: ProjectIntelligenceRow | undefined,
	pages: DataSourcePageRef[],
	projects: ProjectIntelligenceRow[],
	lookup: Parameters<typeof joinIntelligencePages>[2],
) {
	const current = joinIntelligencePages(pages, projects, lookup);
	const owners = pages.flatMap((page, i) =>
		page.id === id ? [current[i]] : [],
	);
	return (
		!!expected &&
		owners.length === 1 &&
		owners[0]?.state === "matched" &&
		owners[0].row === expected
	);
}
// Each page carries the property types returned by the data source.
export function identityBackfill(
	page: DataSourcePageRef,
	project: Pick<ProjectIntelligenceRow, "projectKey" | "relativePath">,
): Record<string, ReturnType<typeof richTextValue>> {
	const id = pageIdentity(page);
	if (
		!id ||
		!validKey(project.projectKey) ||
		!project.relativePath ||
		project.relativePath.length > 2000 ||
		project.projectKey.length > 2000 ||
		(id.key && id.key !== project.projectKey)
	)
		return {};
	const supplied = projectPath(id.path ?? "");
	if (
		id.path &&
		supplied !== project.relativePath &&
		supplied !== project.relativePath + "."
	)
		return {};
	if (
		supplied !== project.relativePath &&
		page.properties["Local Path"]?.type !== "rich_text"
	)
		return {};
	const values: Record<string, ReturnType<typeof richTextValue>> = {};
	if (!id.key) {
		if (page.properties["Project Key"]?.type !== "rich_text") return {};
		values["Project Key"] = richTextValue(project.projectKey);
	}
	if (
		(!id.path || projectPath(id.path) === project.relativePath + ".") &&
		page.properties["Local Path"]?.type === "rich_text"
	)
		values["Local Path"] = richTextValue(project.relativePath);
	return values;
}

export function backfillActivity(
	live: Pick<LiveProjectSnapshot, "lastActive" | "currentState">,
	intelligence:
		Pick<ProjectIntelligenceRow, "lastActive" | "currentState"> | undefined,
	today: string,
	comparable = true,
) {
	const observed = today < TODAY ? today : TODAY;
	const lastActive = activityDate(intelligence?.lastActive, observed) ?? "";
	// Earlier runs synthesized Last Active from mtime. Only describe observed work.
	const anchor =
		comparable &&
		lastActive &&
		(!live.lastActive || live.lastActive <= lastActive)
			? lastActive
			: "";
	return {
		lastActive,
		lastMeaningfulWork: anchor ? `Latest recorded activity: ${anchor}.` : "",
	};
}
export function linkedBuildPlan(
	page: DataSourcePageRef,
	properties: Record<string, unknown>,
): FieldPlan | null {
	const updatedFields = Object.keys(properties);
	return updatedFields.length
		? { pageId: page.id, title: page.title, properties, updatedFields }
		: null;
}
export function healthProperties(
	current: string,
	row: Pick<ProjectIntelligenceRow, "projectHealthNotes"> | undefined,
	fallback: string,
): Record<string, unknown> {
	if (current.trim()) return {};
	const text = ensureSentence(firstNonEmpty(row?.projectHealthNotes, fallback));
	if (!text) return {};
	const chunks: string[] = [];
	let part = "";
	for (const point of text) {
		if (part.length + point.length > 2000) {
			chunks.push(part);
			if (chunks.length === 19) {
				part = "…";
				break;
			}
			part = "";
		}
		part += point;
	}
	chunks.push(part);
	return {
		"Project Health Notes": {
			rich_text: chunks.flatMap((value) => richTextValue(value).rich_text),
		},
	};
}
type ChoiceSchema = {
	id: string;
	properties: Record<
		string,
		{
			id?: string;
			name?: string;
			type: string;
			select?: { options?: { id?: string; name?: string }[] };
		}
	>;
};
// Recommendations and inferred labels are not evidence for these writes.
export function verifiedSelections(
	page: DataSourcePageRef,
	row: Pick<
		ProjectIntelligenceRow,
		"workbookSelections" | "primaryTool" | "contextQuality"
	>,
	schema: ChoiceSchema,
) {
	const values: Record<string, unknown> = {};
	for (const [name, value] of [
		["Status", row.workbookSelections?.Status],
		["Pipeline Stage", row.workbookSelections?.["Pipeline Stage"]],
		["Verdict", row.workbookSelections?.Verdict],
		["Primary Tool", row.primaryTool],
		["Context Quality", row.contextQuality],
	] as const) {
		const cell = page.properties[name],
			column = schema.properties[name],
			choices = column?.select?.options;
		if (
			!value?.trim() ||
			value.toLowerCase() === "unknown" ||
			!column?.id ||
			column.type !== "select" ||
			(column.name !== undefined && column.name !== name) ||
			markedPayload(column) ||
			!Array.isArray(choices) ||
			cell?.type !== "select" ||
			cell.select !== null ||
			markedPayload(cell) ||
			propertyKey(column.id) !== propertyKey(cell.id) ||
			Object.keys(cell).some(
				(k) => !["id", "type", "select", "request_status"].includes(k),
			)
		)
			continue;
		const hits = choices.filter((option) => option?.name === value);
		const id = hits[0]?.id;
		if (
			hits.length === 1 &&
			typeof id === "string" &&
			id.trim() &&
			choices.filter((option) => option?.id === id).length === 1
		)
			values[name] = { select: { id } };
	}
	return values;
}
function buildFieldPlan(
	page: DataSourcePageRef,
	selections: Record<string, unknown>,
	live: LiveProjectSnapshot,
	intelligence: ProjectIntelligenceRow | undefined,
	today: string,
	recommendation: ProjectRecommendation,
	summary: ExternalSignalSummary,
	buildProperties: Record<string, unknown>,
	comparable: boolean,
): FieldPlan | null {
	const properties: Record<string, unknown> = {};
	const updatedFields: string[] = [];
	const activity = backfillActivity(live, intelligence, today, comparable);

	// Display-only heuristics must not become persistent facts.
	if (intelligence) {
		const identity = identityBackfill(page, intelligence);
		Object.assign(properties, identity);
		updatedFields.push(...Object.keys(identity));
		for (const [name, current, value] of [
			[
				"Primary Context Doc",
				live.primaryContextDoc,
				intelligence.primaryContextDoc,
			],
			[
				"Last Meaningful Work",
				live.lastMeaningfulWork,
				activity.lastMeaningfulWork,
			],
			["Summary", live.summary, intelligence.verifiedSummary],
			["Stack", live.stack, intelligence.verifiedStack],
			["Merged Into", live.mergedInto, intelligence.mergedInto],
		] as const) {
			const cell = page.properties[name];
			if (
				!value?.trim() ||
				value.length > 2000 ||
				current.trim() ||
				cell?.type !== "rich_text" ||
				markedPayload(cell) ||
				!Array.isArray(cell.rich_text) ||
				cell.rich_text.length
			)
				continue;
			properties[name] = richTextValue(value);
			updatedFields.push(name);
		}
		const notes = page.properties["Project Health Notes"];
		if (
			notes?.type === "rich_text" &&
			!markedPayload(notes) &&
			Array.isArray(notes.rich_text) &&
			!notes.rich_text.length
		) {
			const health = healthProperties(
				live.projectHealthNotes,
				{ projectHealthNotes: intelligence.verifiedHealthNotes ?? "" },
				"",
			);
			Object.assign(properties, health);
			updatedFields.push(...Object.keys(health));
		}
	}
	Object.assign(properties, selections);
	updatedFields.push(...Object.keys(selections));
	fillSelect(
		properties,
		updatedFields,
		"Recommendation Lane",
		live.recommendationLane,
		recommendation.lane,
	);
	fillSelect(
		properties,
		updatedFields,
		"Recommendation Confidence",
		live.recommendationConfidence,
		recommendation.confidence,
	);
	fillSelect(
		properties,
		updatedFields,
		"External Signal Coverage",
		live.externalSignalCoverage,
		summary.coverage,
	);
	fillSelect(
		properties,
		updatedFields,
		"Latest Deployment Status",
		live.latestDeploymentStatus,
		summary.latestDeploymentStatus,
	);

	fillDate(
		properties,
		updatedFields,
		"Last Active",
		live.lastActive,
		activity.lastActive,
	);
	fillDate(
		properties,
		updatedFields,
		"Recommendation Updated",
		live.recommendationUpdated,
		today,
	);
	fillDate(
		properties,
		updatedFields,
		"External Signal Updated",
		live.externalSignalUpdated,
		summary.externalSignalUpdated || "",
	);
	fillDate(
		properties,
		updatedFields,
		"Latest External Activity",
		live.latestExternalActivity,
		summary.latestExternalActivity || "",
	);
	Object.assign(properties, buildProperties);
	updatedFields.push(...Object.keys(buildProperties));

	fillNumber(
		properties,
		updatedFields,
		"Recommendation Score",
		live.recommendationScore,
		recommendation.score,
	);
	fillNumber(
		properties,
		updatedFields,
		"Open PR Count",
		live.openPrCount,
		summary.openPrCount,
	);
	fillNumber(
		properties,
		updatedFields,
		"Recent Failed Workflow Runs",
		live.recentFailedWorkflowRuns,
		summary.recentFailedWorkflowRuns,
	);

	if (updatedFields.length === 0) {
		return null;
	}

	return {
		title: page.title,
		pageId: page.id,
		properties,
		updatedFields,
	};
}

export function readLiveProjectSnapshot(
	page: DataSourcePageRef,
): LiveProjectSnapshot {
	return {
		title: page.title,
		status: selectValue(page.properties.Status),
		pipelineStage: selectValue(page.properties["Pipeline Stage"]),
		currentState: selectValue(page.properties["Current State"]),
		portfolioCall: selectValue(page.properties["Portfolio Call"]),
		category: selectValue(page.properties.Category),
		summary: textValue(page.properties.Summary),
		sourceGroup: selectValue(page.properties["Source Group"]),
		localPath: textValue(page.properties["Local Path"]),
		auditNotes: textValue(page.properties["Audit Notes"]),
		verdict: selectValue(page.properties.Verdict),
		oneLinePitch:
			textValue(page.properties["One-Line Pitch"]) ||
			textValue(page.properties.Summary),
		nextMove: textValue(page.properties["Next Move"]),
		biggestBlocker: textValue(page.properties["Biggest Blocker"]),
		lastActive: page.properties["Last Active"]?.date?.start ?? "",
		stack: textValue(page.properties.Stack),
		projectShape: (page.properties["Project Shape"]?.multi_select ?? [])
			.map((entry) => entry.name ?? "")
			.filter(Boolean),
		deploymentSurface: (
			page.properties["Deployment Surface"]?.multi_select ?? []
		)
			.map((entry) => entry.name ?? "")
			.filter(Boolean),
		docsQuality: selectValue(page.properties["Docs Quality"]),
		testPosture: selectValue(page.properties["Test Posture"]),
		evidenceConfidence: selectValue(page.properties["Evidence Confidence"]),
		startHere: textValue(page.properties["Start Here"]),
		primaryRunCommand: textValue(page.properties["Primary Run Command"]),
		primaryContextDoc: textValue(page.properties["Primary Context Doc"]),
		setupFriction: selectValue(page.properties["Setup Friction"]),
		runsLocally: selectValue(page.properties["Runs Locally"]),
		lastMeaningfulWork: textValue(page.properties["Last Meaningful Work"]),
		primaryUser: textValue(page.properties["Primary User"]),
		problemSolved: textValue(page.properties["Problem Solved"]),
		valueOutcome: textValue(page.properties["Value / Outcome"]),
		buildMaturity: selectValue(page.properties["Build Maturity"]),
		shipReadiness: selectValue(page.properties["Ship Readiness"]),
		effortToDemo: selectValue(page.properties["Effort to Demo"]),
		effortToShip: selectValue(page.properties["Effort to Ship"]),
		monetizationValue: textValue(
			page.properties["Monetization / Strategic Value"],
		),
		keyIntegrations: textValue(page.properties["Key Integrations"]),
		projectHealthNotes: textValue(page.properties["Project Health Notes"]),
		knownRisks: textValue(page.properties["Known Risks"]),
		whatWorks: textValue(page.properties["What Works"]),
		missingCorePieces: textValue(page.properties["Missing Core Pieces"]),
		primaryTool: selectValue(page.properties["Primary Tool"]),
		contextQuality: selectValue(page.properties["Context Quality"]),
		completion: textValue(page.properties.Completion),
		readiness: textValue(page.properties.Readiness),
		mergedInto: textValue(page.properties["Merged Into"]),
		integrationTags: (page.properties["Integration Tags"]?.multi_select ?? [])
			.map((entry) => entry.name ?? "")
			.filter(Boolean),
		lastBuildSessionDate: dateValue(page.properties["Last Build Session Date"]),
		externalSignalCoverage: selectValue(
			page.properties["External Signal Coverage"],
		),
		latestExternalActivity: dateValue(
			page.properties["Latest External Activity"],
		),
		latestDeploymentStatus: selectValue(
			page.properties["Latest Deployment Status"],
		),
		openPrCount: page.properties["Open PR Count"]?.number ?? null,
		recentFailedWorkflowRuns:
			page.properties["Recent Failed Workflow Runs"]?.number ?? null,
		externalSignalUpdated: dateValue(
			page.properties["External Signal Updated"],
		),
		recommendationLane: selectValue(page.properties["Recommendation Lane"]),
		recommendationScore:
			page.properties["Recommendation Score"]?.number ?? null,
		recommendationConfidence: selectValue(
			page.properties["Recommendation Confidence"],
		),
		recommendationUpdated: dateValue(page.properties["Recommendation Updated"]),
	};
}

function fillSelect(
	properties: Record<string, unknown>,
	updatedFields: string[],
	name: string,
	current: string,
	fallback: string,
): void {
	if (current.trim() || !fallback.trim()) {
		return;
	}
	properties[name] = selectPropertyValue(fallback);
	updatedFields.push(name);
}

function fillDate(
	properties: Record<string, unknown>,
	updatedFields: string[],
	name: string,
	current: string,
	fallback: string,
): void {
	if (current.trim() || !fallback.trim()) {
		return;
	}
	properties[name] = datePropertyValue(fallback);
	updatedFields.push(name);
}

function fillNumber(
	properties: Record<string, unknown>,
	updatedFields: string[],
	name: string,
	current: number | null,
	fallback: number,
): void {
	if (typeof current === "number") {
		return;
	}
	properties[name] = { number: fallback };
	updatedFields.push(name);
}

function groupBuildSessionsByProjectId(
	buildSessions: ControlTowerBuildSessionRecord[],
): Map<string, ControlTowerBuildSessionRecord[]> {
	return buildSessions.reduce<Map<string, ControlTowerBuildSessionRecord[]>>(
		(map, session) => {
			for (const projectId of session.localProjectIds) {
				const bucket = map.get(projectId) ?? [];
				bucket.push(session);
				map.set(projectId, bucket);
			}
			return map;
		},
		new Map(),
	);
}

function groupWorkflowRunsByProjectId(
	events: ExternalSignalEventRecord[],
): Map<string, ExternalSignalEventRecord[]> {
	return events
		.filter((event) => event.signalType === "Workflow Run" && event.occurredAt)
		.reduce<Map<string, ExternalSignalEventRecord[]>>((map, event) => {
			for (const projectId of event.localProjectIds) {
				const bucket = map.get(projectId) ?? [];
				bucket.push(event);
				map.set(projectId, bucket);
			}
			return map;
		}, new Map());
}

export function buildDateProperties(
	current: string,
	today: string,
	input: {
		buildSessions: Pick<ControlTowerBuildSessionRecord, "sessionDate">[];
		workflowRuns: Pick<ExternalSignalEventRecord, "occurredAt">[];
	},
	at = new Date().toISOString(),
): Record<string, unknown> {
	const observed = today < TODAY ? today : TODAY;
	const dates = [
		...input.buildSessions.map((session) => session.sessionDate),
		...input.workflowRuns.map((run) => run.occurredAt),
	];
	const latest = dates.reduce<string>((best, value) => {
		const day = activityDate(value, observed, [at]);
		return day && day > best ? day : best;
	}, "");
	return !current.trim() && latest
		? { "Last Build Session Date": datePropertyValue(latest) }
		: {};
}

function firstNonEmpty(...values: Array<string | undefined>): string {
	return values.find((value) => Boolean(value?.trim()))?.trim() ?? "";
}

function ensureSentence(value: string): string {
	const trimmed = value.trim();
	if (!trimmed) {
		return "";
	}
	return /[.!?]$/.test(trimmed) ? trimmed : `${trimmed}.`;
}

if (isDirectExecution(import.meta.url)) {
	void main().catch((error) => {
		console.error(toErrorMessage(error));
		process.exit(1);
	});
}
