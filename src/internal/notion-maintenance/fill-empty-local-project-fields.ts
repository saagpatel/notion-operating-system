import { rankingObservations } from "../../notion/ranking-observations.js";
import { buildBindings } from "../../notion/build-column-binding.js";
import "../../config/load-default-env.js";
import {
	inventoryConflicts,
	maintenanceDataset,
} from "../../notion/maintenance-dataset.js";
import {
	eligibleSource,
	completeBuildLinks,
	readBuildSources,
} from "../../notion/build-source-reader.js";
import {
	verifiedRanking,
	confirmLatest,
	latestObservedDay,
} from "../../notion/linked-build-evidence.js";
import { normalizedReferenceId } from "../../notion/identity-fragment.js";
import { isDeepStrictEqual } from "node:util";
import {
	confirmPage,
	sourceDay,
	destinationDate,
	verifiedColumn,
} from "../../notion/portfolio-date-evidence.js";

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
	fetchProjectInventory,
	richTextValue,
	relationIds,
} from "../../notion/local-portfolio-control-tower-live.js";
import type { ExternalSignalEventRecord } from "../../notion/local-portfolio-external-signals.js";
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
	lastActive: string;
	lastBuildSessionDate: string;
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
					"Fill missing project facts and linked build dates. Intelligence and external-signal sync own recommendations and aggregates.",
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
	const inventoryFailures: string[] = [];
	const config = await loadLocalPortfolioControlTowerConfig();
	const workspaceIds = await WorkspaceIds.load();
	const source = workspaceIds.getDataSource("localProjects");
	const readSchema = async () => {
		const result = await sdk.request<ChoiceSchema>({
			path: "data_sources/" + source,
			method: "get",
		});
		const { properties, ...envelope } = result;
		if (
			!normalizedReferenceId(source) ||
			normalizedReferenceId(result.id) !== normalizedReferenceId(source) ||
			markedPayload(envelope) ||
			!properties ||
			typeof properties !== "object" ||
			Array.isArray(properties)
		)
			throw new Error("Incomplete project schema");
		const seen = new Set<string>(),
			shared = new Set<string>();
		function key(column: ChoiceSchema["properties"][string]) {
			try {
				return typeof column?.id === "string" && column.id.trim()
					? propertyKey(column.id)
					: undefined;
			} catch {
				return undefined;
			}
		}
		for (const column of Object.values(properties)) {
			const id = key(column);
			if (!id) continue;
			if (seen.has(id)) shared.add(id);
			seen.add(id);
		}
		const checked: ChoiceSchema["properties"] = Object.fromEntries(
			Object.entries(properties).map(([name, column]) => {
				const id = key(column);
				if (
					!id ||
					shared.has(id) ||
					typeof column.type !== "string" ||
					markedPayload(column) ||
					(column.name !== undefined && column.name !== name)
				)
					return [
						name,
						{ name, type: "unsupported", id: id ? column.id : undefined },
					];
				return [name, column];
			}),
		);
		return { ...result, properties: checked };
	};
	const schema = await readSchema();
	const titles = Object.keys(schema.properties).filter(
		(name) => schema.properties[name]?.type === "title",
	);
	const titleName = titles[0];
	if (!titleName || titles.length !== 1)
		throw new Error("Expected one project title");

	const [
		{ projects: intelligenceProjects, scope, lookupTruth, sourcesUnchanged },
		pages,
		buildPages,
		eventPages,
	] = await Promise.all([
		maintenanceDataset(),
		fetchProjectInventory(sdk, source, titleName, schema, true),
		readBuildSources(sdk, config.relatedDataSources.buildLogId).catch(() => {
			inventoryFailures.push("sessions");
			return [];
		}),
		config.phase5ExternalSignals
			? readBuildSources(
					sdk,
					config.phase5ExternalSignals.events.dataSourceId,
				).catch(() => {
					inventoryFailures.push("events");
					return [];
				})
			: Promise.resolve([]),
	]);

	const buildReadFailures: string[] = [];
	const sourceReadFailures: string[] = [];
	const ownershipReadFailures: string[] = [];
	const bind = () =>
		buildBindings(
			sdk,
			source,
			config.relatedDataSources.buildLogId,
			config.phase5ExternalSignals?.events.dataSourceId,
			false,
			inventoryFailures,
		);
	const binding = await bind();
	const completeBuildInventory =
		!inventoryFailures.length &&
		completeBuildLinks(buildPages) &&
		completeBuildLinks(eventPages);
	const at = new Date().toISOString();
	const matches = joinIntelligencePages(
		pages,
		intelligenceProjects,
		lookupTruth,
	);
	const buildSessions = buildPages.filter(eligibleSource).map((page) => ({
		localProjectIds: relationIds(page.properties["Local Project"]),
		sessionDate: sourceDay(
			page.properties["Session Date"],
			at,
			page.lastEditedTime,
		),
	}));
	const events = eventPages
		.filter(eligibleSource)
		.filter(
			(row) =>
				row.properties["Signal Type"]?.type === "select" &&
				!markedPayload(row.properties["Signal Type"]),
		)
		.map((page) => ({
			localProjectIds: relationIds(page.properties["Local Project"]),
			signalType: page.properties["Signal Type"]?.select?.name ?? undefined,
			occurredAt: sourceDay(
				page.properties["Occurred At"],
				at,
				page.lastEditedTime,
			),
		}));
	const buildSessionsByProjectId = groupBuildSessionsByProjectId(buildSessions);
	const workflowRunsByProjectId = groupWorkflowRunsByProjectId(events);

	let withheldSources = 0;
	let withheldOwnership = 0,
		withheldSchema = 0;
	const plans: FieldPlan[] = [];
	const failures: Array<{ title: string; error: string }> = [];

	let selectorConflict = false;
	const parents = new Map<string, string>();
	const sessionsSeen = rankingObservations(buildPages, "session", parents),
		eventsSeen = rankingObservations(eventPages, "event", parents);
	const observedPages = inventoryConflicts(pages, matches, (fresh) =>
		joinIntelligencePages(fresh, intelligenceProjects, lookupTruth),
	);
	for (const [index, page] of pages.entries()) {
		if (observedPages.conflicts.has(page.id)) {
			ownershipReadFailures.push(page.id);
			continue;
		}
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
		const buildProperties =
			completeBuildInventory &&
			binding.dates(page.id, buildPages, eventPages) &&
			// This command only fills explicit dates. An undated session could outrank the workflow.
			verifiedRanking(page.id, buildPages, eventPages, at, () => false) &&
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
				let failed = false;
				const fresh = await fetchProjectInventory(
					sdk,
					source,
					titleName,
					schema,
					true,
				).catch(() => {
					failed = true;
					ownershipReadFailures.push(page.id);
					return [];
				});
				if (!failed) observedPages.observe(fresh);
				if (observedPages.conflicts.has(page.id)) {
					ownershipReadFailures.push(page.id);

					continue;
				}
				if (
					!(await sourcesUnchanged(
						plan.updatedFields.includes("Primary Context Doc")
							? intelligence
							: undefined,
					).catch(() => {
						sourceReadFailures.push(page.id);
						return false;
					})) ||
					selectorConflict ||
					observedPages.disputed.has(page.id) ||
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
			if (observedPages.changed(page.id, Object.keys(plan.properties))) {
				ownershipReadFailures.push(page.id);
				continue;
			}
			// Re-read the exact schema after potentially slow inventory checks. Require
			// the same destination descriptor including the selected name and option ID.
			const day = (
				plan.properties[buildField] as { date?: { start?: string } } | undefined
			)?.date?.start;
			if (
				day &&
				(!(await confirmLatest(
					sdk,
					{
						bind,
						observeEvents: eventsSeen.observe,
						observeSessions: sessionsSeen.observe,
						observed: flags.today < TODAY ? flags.today : TODAY,
					},
					api,
					page.id,
					day,
					at,
					buildPages,
					config.relatedDataSources.buildLogId,
					eventPages,
					config.phase5ExternalSignals?.events.dataSourceId,
					undefined,
					undefined,
					{ sessions: sessionsSeen, events: eventsSeen },
				).catch(() => {
					if (!buildReadFailures.includes(page.id))
						buildReadFailures.push(page.id);
					return false;
				})) ||
					sessionsSeen.conflicts(page.id) ||
					eventsSeen.conflicts(page.id))
			) {
				delete plan.properties[buildField];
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
				() => {
					selectorConflict = true;
				},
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

	const unavailable = scope.sourceCoverage.source === "unavailable";
	if (
		inventoryFailures.length ||
		buildReadFailures.length ||
		sourceReadFailures.length ||
		ownershipReadFailures.length ||
		unavailable
	)
		process.exitCode = 1;
	const output = {
		portfolioError: unavailable
			? "Could not read portfolio dataset. Portfolio fields withheld."
			: undefined,
		ownershipReadFailures,
		sourceReadFailures,
		buildReadFailures,
		inventoryFailures,
		ok:
			!inventoryFailures.length &&
			!buildReadFailures.length &&
			!sourceReadFailures.length &&
			!ownershipReadFailures.length &&
			!unavailable &&
			failures.length === 0,
		live: flags.live,
		scannedProjects: pages.length,
		sourceCoverage: scope.sourceCoverage,
		unknownProjects: matches.filter((match) => match.state === "unknown")
			.length,
		ambiguousProjects: matches.filter((match) => match.state === "ambiguous")
			.length,
		projectsNeedingUpdates: plans.length,
		withheldSources,
		completeBuildInventory: completeBuildInventory && !inventoryFailures.length,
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
function plainLegacyPath(parts: unknown, value: string) {
	if (!value) return Array.isArray(parts) && parts.length === 0;
	if (!Array.isArray(parts) || parts.length !== 1) return false;
	const fragment = parts[0];
	if (
		fragment?.type !== "text" ||
		fragment.plain_text !== value ||
		fragment.text?.content !== value ||
		fragment.href != null ||
		fragment.text.link != null
	)
		return false;
	if (
		Object.keys(fragment).some(
			(k) => !["type", "plain_text", "text", "href", "annotations"].includes(k),
		) ||
		Object.keys(fragment.text).some((k) => !["content", "link"].includes(k))
	)
		return false;
	return (
		!("annotations" in fragment) ||
		isDeepStrictEqual(fragment.annotations, {
			bold: false,
			italic: false,
			strikethrough: false,
			underline: false,
			code: false,
			color: "default",
		})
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
		(page.properties["Local Path"]?.type !== "rich_text" ||
			!plainLegacyPath(page.properties["Local Path"].rich_text, id.path ?? ""))
	)
		return {};
	const values: Record<string, ReturnType<typeof richTextValue>> = {};
	if (!id.key) {
		if (
			page.properties["Project Key"]?.type !== "rich_text" ||
			!plainLegacyPath(page.properties["Project Key"].rich_text, "")
		)
			return {};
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
	live: Pick<LiveProjectSnapshot, "lastActive">,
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
		"verifiedCategory" | "primaryTool" | "contextQuality"
	>,
	schema: ChoiceSchema,
) {
	const values: Record<string, unknown> = {};
	for (const [name, value] of [
		["Category", row.verifiedCategory],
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
		for (const [name, value] of [
			["Primary Context Doc", intelligence.primaryContextDoc],
			["Last Meaningful Work", activity.lastMeaningfulWork],
			["Summary", intelligence.verifiedSummary],
			["Stack", intelligence.verifiedStack],
		] as const) {
			const cell = page.properties[name];
			if (
				!value?.trim() ||
				value.length > 2000 ||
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
				"",
				{ projectHealthNotes: intelligence.verifiedHealthNotes ?? "" },
				"",
			);
			Object.assign(properties, health);
			updatedFields.push(...Object.keys(health));
		}
	}
	Object.assign(properties, selections);
	updatedFields.push(...Object.keys(selections));
	// Recommendations and aggregate signal fields belong to intelligence-sync
	// and external-signal-sync. A partial maintenance scan cannot establish them.
	fillDate(
		properties,
		updatedFields,
		"Last Active",
		live.lastActive,
		activity.lastActive,
	);
	Object.assign(properties, buildProperties);
	updatedFields.push(...Object.keys(buildProperties));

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
		lastActive: dateValue(page.properties["Last Active"]),
		lastBuildSessionDate: dateValue(page.properties["Last Build Session Date"]),
	};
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

function groupBuildSessionsByProjectId(
	buildSessions: { localProjectIds: string[]; sessionDate: string }[],
): Map<string, { localProjectIds: string[]; sessionDate: string }[]> {
	return buildSessions.reduce<
		Map<string, { localProjectIds: string[]; sessionDate: string }[]>
	>((map, session) => {
		for (const projectId of session.localProjectIds) {
			const bucket = map.get(projectId) ?? [];
			bucket.push(session);
			map.set(projectId, bucket);
		}
		return map;
	}, new Map());
}

function groupWorkflowRunsByProjectId(
	events: {
		localProjectIds: string[];
		occurredAt: string;
		signalType: string | undefined;
	}[],
): Map<
	string,
	{
		localProjectIds: string[];
		occurredAt: string;
		signalType: string | undefined;
	}[]
> {
	return events
		.filter((event) => event.signalType === "Workflow Run" && event.occurredAt)
		.reduce<
			Map<
				string,
				{
					localProjectIds: string[];
					occurredAt: string;
					signalType: string | undefined;
				}[]
			>
		>((map, event) => {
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
	const latest = latestObservedDay(dates, observed, at);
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
