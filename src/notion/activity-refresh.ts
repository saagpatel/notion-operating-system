import { rankingObservations } from "./ranking-observations.js";
import { buildBindings } from "./build-column-binding.js";
import { AppError } from "../utils/errors.js";
import {
	inventoryConflicts,
	maintenanceDataset,
} from "./maintenance-dataset.js";
import {
	eligibleSource,
	completeBuildLinks,
	readBuildSources,
} from "./build-source-reader.js";
import {
	verifiedRanking,
	confirmLatest,
	createdFallback,
	confirmNewLinks,
	completeSessionLinks,
} from "./linked-build-evidence.js";
import { isDeepStrictEqual } from "node:util";
import { normalizedReferenceId } from "./identity-fragment.js";
import {
	confirmPage,
	DestinationConflict,
	verifiedColumn,
	destinationDate,
	sourceDay,
} from "./portfolio-date-evidence.js";
import { markedPayload } from "./property-evidence.js";
import { activityDate } from "../portfolio-audit/portfolio-truth.js";
import { losAngelesToday } from "../utils/date.js";
import { createNotionSdkClient } from "./notion-sdk.js";

import { recordCommandOutputSummary } from "../cli/command-summary.js";
import { resolveRequiredNotionToken } from "../cli/context.js";
import { isDirectExecution, runLegacyCliPath } from "../cli/legacy.js";
import { joinIntelligencePages } from "../portfolio-audit/project-intelligence.js";

import {
	DirectNotionClient,
	TitleHydrationConflict,
} from "./direct-notion-client.js";
import {
	DEFAULT_LOCAL_PORTFOLIO_CONTROL_TOWER_PATH,
	loadLocalPortfolioControlTowerConfig,
} from "./local-portfolio-control-tower.js";
import {
	type DataSourcePageRef,
	fetchProjectInventory,
	relationIds,
	relationValue,
} from "./local-portfolio-control-tower-live.js";

// A replacement from a partial project relation would erase unseen links.
export function mergedBuildLinks(
	property: DataSourcePageRef["properties"][string] | undefined,
	evidence: string[],
	onOversize?: () => void,
) {
	if (
		property?.type !== "relation" ||
		markedPayload(property) ||
		property.has_more !== false ||
		!Array.isArray(property.relation) ||
		property.relation.some(
			(item) => typeof item?.id !== "string" || !item.id.trim(),
		)
	)
		return undefined;
	const merged = uniqueIds([...relationIds(property), ...evidence]);
	if (merged.length > 100) {
		onOversize?.();
		return undefined;
	}
	return merged;
}

export interface BuildSessionEvidence {
	id: string;
	title: string;
	sessionDate: string;
	createdDate: string;
}

export interface WorkflowRunEvidence {
	occurredAt: string;
}

export interface LatestBuildEvidence {
	date: string;
	label: string;
	source: "build_session" | "workflow_run" | "none";
}

export interface SelectedBuildEvidence {
	latest: LatestBuildEvidence;
	buildSessionIds: string[];
	buildSessionCount: number;
}

interface ActivityRefreshProjectChange {
	title: string;
	lastActive?: { from: string; to: string };
	lastBuildSessionDate?: {
		from: string;
		to: string;
		source: LatestBuildEvidence["source"];
	};
	buildSessionsLinked?: { from: number; to: number };
}

export function selectLatestBuildEvidence(
	input: {
		buildSessions: BuildSessionEvidence[];
		workflowRuns: WorkflowRunEvidence[];
	},
	observed = losAngelesToday(),
	at = new Date().toISOString(),
): SelectedBuildEvidence {
	const buildSessionIds = uniqueIds(
		input.buildSessions.map((session) => session.id),
	);

	const latestBuildSession = input.buildSessions
		.map((session) => ({
			...session,
			effectiveDate:
				activityDate(session.sessionDate || session.createdDate, observed, [
					at,
				]) ?? "",
		}))
		.filter((session) => session.effectiveDate)
		.sort((left, right) =>
			right.effectiveDate.localeCompare(left.effectiveDate),
		)[0];

	const latestWorkflowRun = input.workflowRuns
		.map((run) => ({
			occurredAt: activityDate(run.occurredAt, observed, [at]) ?? "",
		}))
		.filter((run) => run.occurredAt)
		.sort((left, right) => right.occurredAt.localeCompare(left.occurredAt))[0];

	if (latestBuildSession && latestWorkflowRun) {
		if (latestWorkflowRun.occurredAt > latestBuildSession.effectiveDate) {
			return {
				latest: {
					date: latestWorkflowRun.occurredAt,
					label: "GitHub workflow run",
					source: "workflow_run",
				},
				buildSessionIds,
				buildSessionCount: buildSessionIds.length,
			};
		}

		return {
			latest: {
				date: latestBuildSession.effectiveDate,
				label: latestBuildSession.title || "Build session",
				source: "build_session",
			},
			buildSessionIds,
			buildSessionCount: buildSessionIds.length,
		};
	}

	if (latestBuildSession) {
		return {
			latest: {
				date: latestBuildSession.effectiveDate,
				label: latestBuildSession.title || "Build session",
				source: "build_session",
			},
			buildSessionIds,
			buildSessionCount: buildSessionIds.length,
		};
	}

	if (latestWorkflowRun) {
		return {
			latest: {
				date: latestWorkflowRun.occurredAt,
				label: "GitHub workflow run",
				source: "workflow_run",
			},
			buildSessionIds,
			buildSessionCount: buildSessionIds.length,
		};
	}

	return {
		latest: {
			date: "",
			label: "",
			source: "none",
		},
		buildSessionIds,
		buildSessionCount: buildSessionIds.length,
	};
}

export interface ActivityRefreshCommandOptions {
	live?: boolean;
	limit?: number;
	config?: string;
}

export async function runActivityRefreshCommand(
	options: ActivityRefreshCommandOptions = {},
): Promise<void> {
	const token = resolveRequiredNotionToken(
		"NOTION_TOKEN is required for activity refresh",
	);
	const live = options.live ?? false;
	const limit = options.limit ?? 10;
	const config = await loadLocalPortfolioControlTowerConfig(
		options.config ?? DEFAULT_LOCAL_PORTFOLIO_CONTROL_TOWER_PATH,
	);
	const sdk = createNotionSdkClient(token);
	const inventoryFailures: string[] = [];
	const api = new DirectNotionClient(token);

	const [dataset, projectSchema, buildSchema] = await Promise.all([
		maintenanceDataset(),
		api.retrieveDataSource(config.database.dataSourceId),
		api.retrieveDataSource(config.relatedDataSources.buildLogId).catch(() => {
			inventoryFailures.push("session schema");
			return { properties: {} };
		}),
	]);

	const eventSchema = config.phase5ExternalSignals
		? await api
				.retrieveDataSource(config.phase5ExternalSignals.events.dataSourceId)
				.catch(() => {
					inventoryFailures.push("event schema");
					return undefined;
				})
		: undefined;

	const [projectPages, buildPages] = await Promise.all([
		fetchProjectInventory(
			sdk,
			config.database.dataSourceId,
			projectSchema.titlePropertyName,
			projectSchema,
			true,
		),
		readBuildSources(sdk, config.relatedDataSources.buildLogId).catch(() => {
			inventoryFailures.push("sessions");
			return [];
		}),
	]);
	const eventPages =
		config.phase5ExternalSignals && eventSchema
			? await readBuildSources(
					sdk,
					config.phase5ExternalSignals.events.dataSourceId,
				).catch(() => {
					inventoryFailures.push("events");
					return [];
				})
			: [];

	const buildReadFailures: string[] = [];
	const sourceReadFailures: string[] = [];
	const ownershipReadFailures: string[] = [];
	const bind = () =>
		buildBindings(
			sdk,
			config.database.dataSourceId,
			config.relatedDataSources.buildLogId,
			config.phase5ExternalSignals?.events.dataSourceId,
			true,
			inventoryFailures,
			eventSchema,
			"id" in buildSchema ? buildSchema : undefined,
		);
	const binding = await bind();
	const completeBuildInventory =
		inventoryFailures.every((failure) => failure === "SDK project schema") &&
		completeBuildLinks(buildPages) &&
		completeBuildLinks(eventPages);
	const at = new Date().toISOString();
	const observed = losAngelesToday();
	const matches = joinIntelligencePages(
		projectPages,
		dataset.projects,
		dataset.lookupTruth,
	);
	const buildPagesByProjectId = buildPages.reduce<
		Map<string, BuildSessionEvidence[]>
	>((map, page) => {
		if (!eligibleSource(page)) return map;
		const evidence = toBuildSessionEvidence(page, at, buildSchema.properties);
		for (const projectId of relationIds(page.properties["Local Project"])) {
			const bucket = map.get(projectId) ?? [];
			bucket.push(evidence);
			map.set(projectId, bucket);
		}
		return map;
	}, new Map());

	const workflowRunsByProjectId = eventPages
		.filter(eligibleSource)
		.filter(
			(row) =>
				row.properties["Signal Type"]?.type === "select" &&
				!markedPayload(row.properties["Signal Type"]),
		)
		.map((page) => ({
			localProjectIds: relationIds(page.properties["Local Project"]),
			signalType: page.properties["Signal Type"]?.select?.name,
			occurredAt: sourceDay(
				page.properties["Occurred At"],
				at,
				page.lastEditedTime,
			),
		}))
		.filter((event) => event.signalType === "Workflow Run" && event.occurredAt)
		.reduce<Map<string, WorkflowRunEvidence[]>>((map, event) => {
			for (const projectId of event.localProjectIds) {
				const bucket = map.get(projectId) ?? [];
				bucket.push({ occurredAt: event.occurredAt });
				map.set(projectId, bucket);
			}
			return map;
		}, new Map());

	const conflicts: string[] = [];
	let withheldSources = 0;
	let changedRows = 0,
		withheldOwnership = 0,
		withheldSchema = 0;
	let lastActiveUpdates = 0;
	let buildDateUpdates = 0;
	let buildRelationUpdates = 0;
	let incompleteBuildRelations = 0,
		oversizedBuildRelations = 0;
	const sampleChanges: ActivityRefreshProjectChange[] = [];

	let selectorConflict = false;
	const parents = new Map<string, string>();
	const sessionsSeen = rankingObservations(buildPages, "session", parents),
		eventsSeen = rankingObservations(eventPages, "event", parents);
	const observedPages = inventoryConflicts(projectPages, matches, (fresh) =>
		joinIntelligencePages(fresh, dataset.projects, dataset.lookupTruth),
	);
	for (const [index, page] of projectPages.entries()) {
		if (observedPages.conflicts.has(page.id)) {
			ownershipReadFailures.push(page.id);
			continue;
		}
		const project =
			dataset.scope.sourceCoverage.source === "generation"
				? matches[index]?.row
				: undefined;
		// Never carry evidence across two pages that share a path. Direct
		// page relations are independent of the portfolio truth join.
		const buildEvidence = selectLatestBuildEvidence(
			{
				buildSessions: buildPagesByProjectId.get(page.id) ?? [],
				workflowRuns: workflowRunsByProjectId.get(page.id) ?? [],
			},
			observed,
			at,
		);

		const current = (name: string) =>
			destinationDate(
				projectSchema.properties,
				name,
				page.properties[name],
				at,
			);
		const currentLastActive = current("Last Active");
		const currentLastBuildDate = current("Last Build Session Date");
		const links = page.properties["Build Sessions"];
		let oversized = false;
		const relation = projectSchema.properties["Build Sessions"];
		const target = normalizedReferenceId(config.relatedDataSources.buildLogId);
		const validLinks =
			verifiedColumn(
				projectSchema.properties,
				"Build Sessions",
				links,
				"relation",
			) &&
			target &&
			normalizedReferenceId(relation?.relation?.data_source_id) === target;
		let nextBuildSessionIds = mergedBuildLinks(
			validLinks && completeSessionLinks(page.id, buildPages, at)
				? links
				: undefined,
			buildEvidence.buildSessionIds,
			() => {
				oversized = true;
				oversizedBuildRelations++;
			},
		);
		if (
			nextBuildSessionIds &&
			!binding.paired(
				page.id,
				buildPages,
				links?.id,
				nextBuildSessionIds,
				relation?.relation,
			)
		)
			nextBuildSessionIds = undefined;
		if (
			!oversized &&
			!nextBuildSessionIds &&
			buildEvidence.buildSessionIds.length
		)
			incompleteBuildRelations++;
		const currentBuildSessionIds = nextBuildSessionIds
			? relationIds(links)
			: [];
		const updates: Record<string, unknown> = {};
		const change: ActivityRefreshProjectChange = { title: page.title };

		if (
			project?.lastActive &&
			currentLastActive !== undefined &&
			(currentLastActive === null || project.lastActive > currentLastActive)
		) {
			updates["Last Active"] = { date: { start: project.lastActive } };
			change.lastActive = {
				from: currentLastActive ?? "",
				to: project.lastActive,
			};
			lastActiveUpdates += 1;
		}

		if (
			nextBuildSessionIds &&
			nextBuildSessionIds.length > 0 &&
			!sameIds(currentBuildSessionIds, nextBuildSessionIds)
		) {
			updates["Build Sessions"] = relationValue(nextBuildSessionIds);
			change.buildSessionsLinked = {
				from: currentBuildSessionIds.length,
				to: nextBuildSessionIds.length,
			};
			buildRelationUpdates += 1;
		}

		const shouldAdvanceBuildDate =
			completeBuildInventory &&
			binding.dates(page.id, buildPages, eventPages) &&
			buildPages.every(
				(row) =>
					!relationIds(row.properties["Local Project"]).includes(page.id) ||
					("id" in buildSchema &&
						normalizedReferenceId(buildSchema.id) === target &&
						verifiedColumn(
							buildSchema.properties,
							"Session Date",
							row.properties["Session Date"],
							"date",
						)),
			) &&
			verifiedRanking(
				page.id,
				buildPages,
				eventPages,
				at,
				(row) => !!createdFallback(row, buildSchema.properties, at),
			) &&
			buildEvidence.latest.date !== "" &&
			currentLastBuildDate !== undefined &&
			(currentLastBuildDate === null ||
				buildEvidence.latest.date > currentLastBuildDate);

		if (shouldAdvanceBuildDate) {
			updates["Last Build Session Date"] = {
				date: { start: buildEvidence.latest.date },
			};
			change.lastBuildSessionDate = {
				from: currentLastBuildDate ?? "",
				to: buildEvidence.latest.date,
				source: buildEvidence.latest.source,
			};
			buildDateUpdates += 1;
		}

		if (Object.keys(updates).length === 0) {
			continue;
		}

		if (live) {
			if (change.lastActive) {
				let failed = false;
				const fresh = await fetchProjectInventory(
					sdk,
					config.database.dataSourceId,
					projectSchema.titlePropertyName,
					projectSchema,
					true,
				).catch(() => {
					failed = true;
					ownershipReadFailures.push(page.id);
					return [];
				});
				if (!failed) observedPages.observe(fresh);
				if (observedPages.conflicts.has(page.id)) {
					ownershipReadFailures.push(page.id);
					if (change.lastActive) lastActiveUpdates--;
					if (change.lastBuildSessionDate) buildDateUpdates--;
					if (change.buildSessionsLinked) buildRelationUpdates--;
					continue;
				}
				const joined = joinIntelligencePages(
					fresh,
					dataset.projects,
					dataset.lookupTruth,
				);
				const owners = fresh.flatMap((candidate, i) =>
					candidate.id === page.id ? [joined[i]] : [],
				);
				if (
					!(await dataset.sourcesUnchanged().catch(() => {
						sourceReadFailures.push(page.id);
						return false;
					})) ||
					selectorConflict ||
					observedPages.disputed.has(page.id) ||
					owners.length !== 1 ||
					owners[0]?.state !== "matched" ||
					owners[0].row !== project
				) {
					delete updates["Last Active"];
					delete change.lastActive;
					lastActiveUpdates--;
					withheldOwnership++;
				}
			}
			if (observedPages.changed(page.id, Object.keys(updates))) {
				ownershipReadFailures.push(page.id);
				if (change.lastActive) lastActiveUpdates--;
				if (change.lastBuildSessionDate) buildDateUpdates--;
				if (change.buildSessionsLinked) buildRelationUpdates--;
				continue;
			}
			if (!Object.keys(updates).length) continue;
			let sourceConflict = false,
				dateChanged = false;
			let latestEvents: typeof eventPages | undefined;
			let latestSessions: typeof buildPages | undefined;
			let linksAt = at;
			if (
				change.lastBuildSessionDate &&
				(!(await confirmLatest(
					sdk,
					{
						observed,
						bind,
						observeEvents: (rows) => {
							eventsSeen.observe(rows);
							latestEvents = rows;
						},
						observeSessions: (rows) => {
							sessionsSeen.observe(rows);
							latestSessions = rows;
							linksAt = new Date().toISOString();
						},
					},
					api,
					page.id,
					change.lastBuildSessionDate.to,
					at,
					buildPages,
					config.relatedDataSources.buildLogId,
					eventPages,
					config.phase5ExternalSignals?.events.dataSourceId,
					buildSchema.properties,
					() => {
						sourceConflict = true;
					},
					{ sessions: sessionsSeen, events: eventsSeen },
				).catch(() => {
					if (!buildReadFailures.includes(page.id))
						buildReadFailures.push(page.id);
					return false;
				})) ||
					sessionsSeen.conflicts(page.id) ||
					eventsSeen.conflicts(page.id))
			) {
				delete updates["Last Build Session Date"];
				delete change.lastBuildSessionDate;
				buildDateUpdates--;
				withheldSources++;
			}
			if (
				change.buildSessionsLinked &&
				!change.lastBuildSessionDate &&
				!latestSessions &&
				!buildReadFailures.includes(page.id)
			) {
				try {
					latestSessions = await readBuildSources(
						sdk,
						config.relatedDataSources.buildLogId,
					);
					sessionsSeen.observe(latestSessions);
					linksAt = new Date().toISOString();
				} catch {
					sessionsSeen.invalidate();
					buildReadFailures.push(page.id);
				}
			}
			if (change.buildSessionsLinked && nextBuildSessionIds) {
				const finalBinding = await bind();
				if (
					change.lastBuildSessionDate &&
					(!latestSessions ||
						!latestEvents ||
						!finalBinding.dates(page.id, latestSessions, latestEvents) ||
						!finalBinding.dates(page.id, buildPages, eventPages))
				) {
					delete updates["Last Build Session Date"];
					delete change.lastBuildSessionDate;
					buildDateUpdates--;
					withheldSources++;
				}
				const paired =
					!sourceConflict &&
					!sessionsSeen.membershipConflict(page.id, finalBinding.dual) &&
					latestSessions &&
					completeBuildLinks(latestSessions) &&
					finalBinding.paired(
						page.id,
						latestSessions,
						links?.id,
						nextBuildSessionIds,
						relation?.relation,
					);
				const confirmed =
					paired &&
					latestSessions &&
					(await confirmNewLinks(
						api,
						page.id,
						finalBinding.dual
							? nextBuildSessionIds
							: nextBuildSessionIds.filter(
									(id) => !currentBuildSessionIds.includes(id),
								),
						latestSessions,
						config.relatedDataSources.buildLogId,
						linksAt,
						() => {
							dateChanged = true;
						},
						sessionsSeen,
					).catch(() => {
						if (!buildReadFailures.includes(page.id))
							buildReadFailures.push(page.id);
						return false;
					}));
				if (dateChanged && change.lastBuildSessionDate) {
					delete updates["Last Build Session Date"];
					delete change.lastBuildSessionDate;
					buildDateUpdates--;
					withheldSources++;
				}
				if (!confirmed) {
					delete updates["Build Sessions"];
					delete change.buildSessionsLinked;
					buildRelationUpdates--;
					withheldSources++;
					if (paired && change.lastBuildSessionDate) {
						delete updates["Last Build Session Date"];
						delete change.lastBuildSessionDate;
						buildDateUpdates--;
						withheldSources++;
					}
				}
			}
			if (!Object.keys(updates).length) continue;
			const currentSchema = await api.retrieveDataSource(
				config.database.dataSourceId,
			);
			for (const name of Object.keys(updates)) {
				if (
					isDeepStrictEqual(
						currentSchema.properties[name],
						projectSchema.properties[name],
					)
				)
					continue;
				delete updates[name];
				withheldSchema++;
				if (name === "Last Active") {
					delete change.lastActive;
					lastActiveUpdates--;
				}
				if (name === "Build Sessions") {
					delete change.buildSessionsLinked;
					buildRelationUpdates--;
				}
				if (name === "Last Build Session Date") {
					delete change.lastBuildSessionDate;
					buildDateUpdates--;
				}
			}
			if (!Object.keys(updates).length) continue;
			try {
				await confirmPage(
					api,
					page,
					config.database.dataSourceId,
					Object.keys(updates),
					currentSchema.properties,
					() => {
						selectorConflict = true;
					},
				);
			} catch (error) {
				if (
					!(error instanceof AppError && error.details?.status === 404) &&
					!(error instanceof DestinationConflict) &&
					!(error instanceof TitleHydrationConflict)
				)
					throw error;
				conflicts.push(page.id);
				if (change.lastActive) lastActiveUpdates--;
				if (change.buildSessionsLinked) buildRelationUpdates--;
				if (change.lastBuildSessionDate) buildDateUpdates--;
				continue;
			}
		}
		changedRows += 1;
		if (sampleChanges.length < limit) {
			sampleChanges.push(change);
		}

		if (live) {
			await api.updatePageProperties({
				pageId: page.id,
				properties: updates,
			});
		}
	}

	const unavailable = dataset.scope.sourceCoverage.source === "unavailable";
	if (
		inventoryFailures.length ||
		buildReadFailures.length ||
		sourceReadFailures.length ||
		ownershipReadFailures.length ||
		unavailable ||
		conflicts.length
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
			!conflicts.length,
		conflicts,
		withheldSources,
		completeBuildInventory: completeBuildInventory && !inventoryFailures.length,
		withheldSchema,
		withheldOwnership,
		live,
		incompleteBuildRelations,
		oversizedBuildRelations,
		sourceCoverage: dataset.scope.sourceCoverage,
		scannedProjects: projectPages.length,
		unknownProjects: matches.filter((match) => match.state === "unknown")
			.length,
		ambiguousProjects: matches.filter((match) => match.state === "ambiguous")
			.length,
		changedRows,
		lastActiveUpdates,
		buildDateUpdates,
		buildRelationUpdates,
		sampleChanges,
	};
	recordCommandOutputSummary(output);
	console.log(JSON.stringify(output, null, 2));
}

function toBuildSessionEvidence(
	page: DataSourcePageRef,
	at: string,
	columns: Parameters<typeof createdFallback>[1],
): BuildSessionEvidence {
	return {
		id: page.id,
		title: page.title,
		sessionDate: sourceDay(
			page.properties["Session Date"],
			at,
			page.lastEditedTime,
		),
		createdDate: createdFallback(page, columns, at),
	};
}

function sameIds(left: string[], right: string[]): boolean {
	return (
		JSON.stringify(uniqueIds(left).sort()) ===
		JSON.stringify(uniqueIds(right).sort())
	);
}

function uniqueIds(values: string[]): string[] {
	return [...new Set(values.filter((value) => value.trim().length > 0))];
}

if (isDirectExecution(import.meta.url)) {
	void runLegacyCliPath(["signals", "activity-refresh"]);
}
