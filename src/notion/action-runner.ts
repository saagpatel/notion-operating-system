import { localPreviews } from "./preview-receipt.js";
import { writeManagedActuationPacket } from "./actuation-managed-packet.js";
import {
	canonicalRequest,
	requireCompleteApprovalPeople,
	requireUnchangedRequest,
	RequestChangedAfterExecutionError,
} from "./action-request-snapshot.js";

import { claimLiveAction } from "./live-action-claim.js";
import {
	bindDryRunReceipt,
	computeDryRunApprovalKey,
} from "./actuation-approval.js";
import { createNotionSdkClient } from "./notion-sdk.js";

import { recordCommandOutputSummary } from "../cli/command-summary.js";
import { resolveRequiredNotionToken } from "../cli/context.js";
import { isDirectExecution, runLegacyCliPath } from "../cli/legacy.js";
import { DirectNotionClient } from "./direct-notion-client.js";
import {
	DEFAULT_LOCAL_PORTFOLIO_CONTROL_TOWER_PATH,
	loadLocalPortfolioControlTowerConfig,
} from "./local-portfolio-control-tower.js";
import {
	fetchAllPages,
	hydrateCompleteRelationProperties,
	relationValue,
	richTextValue,
	titleValue,
} from "./local-portfolio-control-tower-live.js";
import { toExternalSignalSourceRecord } from "./local-portfolio-external-signals-live.js";
import type {
	ActionPolicyRecord,
	ActionRequestRecord,
} from "./local-portfolio-governance.js";
import {
	toActionPolicyRecord,
	toActionRequestRecord,
} from "./local-portfolio-governance-live.js";
import {
	buildGitHubCompensationPlan,
	buildGitHubExecutionPayload,
	buildVercelCompensationPlan,
	buildVercelPromoteExecutionPayload,
	buildVercelRedeployExecutionPayload,
	buildVercelRollbackExecutionPayload,
	classifyGitHubFailureMessage,
	computePostDryRunReadiness,
	computeActuationExecutionKey,
	matchesActionExecutionPostconditions,
	describeGitHubActionPreflight,
	evaluateActionRequestReadiness,
	executeVercelRedeploy,
	executeVercelPromote,
	executeVercelRollback,
	fetchVercelRedeployPreflight,
	fetchVercelPromotePreflight,
	fetchVercelRollbackPreflight,
	executeGitHubAction,
	fetchGitHubActionPreflight,
	loadLocalPortfolioActuationTargetConfig,
	renderActuationPacketSection,
	resolveActuationTarget,
	requirePhase7Actuation,
	summarizeGitHubAssigneeDelta,
	summarizeGitHubLabelDelta,
	type ActuationActionKey,
	type GitHubActionPreflight,
	type VercelRedeployPreflight,
	type VercelPromotePreflight,
	type VercelRollbackPreflight,
	type GitHubExecutionResult,
	type GitHubReconcileStatus,
	type GitHubResponseClassification,
	ProviderSetupError,
	ProviderRejectionError,
	SUPPORTED_ACTION_KEYS,
	type ExternalActionExecutionRecord,
} from "./local-portfolio-actuation.js";
import { toExternalActionExecutionRecord } from "./local-portfolio-actuation-live.js";
import { AppError, toErrorMessage } from "../utils/errors.js";

class LiveAuditOwnershipLostError extends Error {}

type StartedAuditIdentity = Pick<
	ExternalActionExecutionRecord,
	| "id"
	| "mode"
	| "status"
	| "idempotencyKey"
	| "actionRequestIds"
	| "localProjectIds"
	| "policyIds"
	| "targetSourceIds"
	| "provider"
	| "actionKey"
	| "issueNumber"
	| "commentId"
	| "providerUrl"
>;

function sameRelationIds(actual: string[], expected: string[]) {
	const normalize = (id: string) => id.replace(/-/g, "").toLowerCase();
	return (
		JSON.stringify(actual.map(normalize).sort()) ===
		JSON.stringify(expected.map(normalize).sort())
	);
}

// Preserve fragments (GitHub comment identities) and path distinctions.
function normalizeProviderUrl(value: string): string {
	return value.trim();
}

function matchesAuditIdentity(
	actual: ExternalActionExecutionRecord,
	expected: StartedAuditIdentity,
) {
	return (
		actual.id === expected.id &&
		actual.mode === expected.mode &&
		actual.idempotencyKey === expected.idempotencyKey &&
		actual.provider === expected.provider &&
		actual.actionKey === expected.actionKey &&
		sameRelationIds(actual.actionRequestIds, expected.actionRequestIds) &&
		sameRelationIds(actual.localProjectIds, expected.localProjectIds) &&
		sameRelationIds(actual.policyIds, expected.policyIds) &&
		sameRelationIds(actual.targetSourceIds, expected.targetSourceIds)
	);
}

async function readCurrentOwnedAudit(input: {
	api: DirectNotionClient;
	dataSourceId: string;
	expected: StartedAuditIdentity;
}): Promise<ExternalActionExecutionRecord> {
	const page = await input.api.retrievePageState(input.expected.id);
	const normalize = (id: string) => id.replace(/-/g, "").toLowerCase();
	if (
		page.archived ||
		!page.parentDataSourceId ||
		normalize(page.parentDataSourceId) !== normalize(input.dataSourceId)
	) {
		throw new LiveAuditOwnershipLostError(
			"The live audit could not be verified. Reconcile before retrying.",
		);
	}
	const [hydrated] = await hydrateCompleteRelationProperties(input.api, [
		page as unknown as import("./local-portfolio-control-tower-live.js").DataSourcePageRef,
	]);
	if (!hydrated) {
		throw new LiveAuditOwnershipLostError(
			"The live audit is unavailable. Reconcile before retrying.",
		);
	}
	const current = toExternalActionExecutionRecord(hydrated);
	if (!matchesAuditIdentity(current, input.expected)) {
		throw new LiveAuditOwnershipLostError(
			"The execution audit changed. Reconcile before retrying.",
		);
	}
	return current;
}

function matchesUnchangedStartedAudit(
	record: ExternalActionExecutionRecord,
	expected: StartedAuditIdentity,
): boolean {
	return (
		record.mode === expected.mode &&
		record.issueNumber === expected.issueNumber &&
		record.commentId === expected.commentId &&
		normalizeProviderUrl(record.providerUrl) ===
			normalizeProviderUrl(expected.providerUrl) &&
		matchesActionExecutionPostconditions({
			record,
			status: "Started",
			responseClassification: "Success",
			reconcileStatus: expected.mode === "Live" ? "Pending" : "Not Needed",
			providerResultKey: "",
		})
	);
}

function matchesProviderReceipt(
	record: ExternalActionExecutionRecord,
	input: {
		status: ExternalActionExecutionRecord["status"];
		responseClassification: ExternalActionExecutionRecord["responseClassification"];
		reconcileStatus: ExternalActionExecutionRecord["reconcileStatus"];
		providerResultKey: string;
		issueNumber: number;
		commentId: string;
		providerUrl: string;
	},
	provider: string,
): boolean {
	const matches = (
		reconcileStatus: ExternalActionExecutionRecord["reconcileStatus"],
	) =>
		matchesActionExecutionPostconditions({
			record,
			status: input.status,
			responseClassification: input.responseClassification,
			reconcileStatus,
			providerResultKey: input.providerResultKey,
		}) &&
		record.issueNumber === input.issueNumber &&
		record.commentId === input.commentId &&
		normalizeProviderUrl(record.providerUrl) ===
			normalizeProviderUrl(input.providerUrl);
	return (
		matches(input.reconcileStatus) ||
		(provider === "GitHub" &&
			input.status === "Succeeded" &&
			input.responseClassification === "Success" &&
			input.reconcileStatus === "Pending" &&
			matches("Confirmed"))
	);
}

async function verifyCurrentStartedAudit(input: {
	api: DirectNotionClient;
	dataSourceId: string;
	expected: StartedAuditIdentity;
}) {
	const current = await readCurrentOwnedAudit(input);
	if (!matchesUnchangedStartedAudit(current, input.expected)) {
		throw new LiveAuditOwnershipLostError(
			"The live audit changed before dispatch. Reconcile before retrying.",
		);
	}
}

async function verifyCurrentTerminalAudit(input: {
	api: DirectNotionClient;
	dataSourceId: string;
	expected: StartedAuditIdentity;
	status: ExternalActionExecutionRecord["status"];
	responseClassification: ExternalActionExecutionRecord["responseClassification"];
	reconcileStatus: ExternalActionExecutionRecord["reconcileStatus"];
	providerResultKey?: string;
	issueNumber: number;
	commentId: string;
	providerUrl: string;
}) {
	const current = await readCurrentOwnedAudit(input);
	if (
		!matchesProviderReceipt(
			current,
			{
				status: input.status,
				responseClassification: input.responseClassification,
				reconcileStatus: input.reconcileStatus,
				providerResultKey: input.providerResultKey ?? "",
				issueNumber: input.issueNumber,
				commentId: input.commentId,
				providerUrl: input.providerUrl,
			},
			input.expected.provider,
		)
	) {
		throw new LiveAuditOwnershipLostError(
			"The execution audit changed before request finalization.",
		);
	}
}

async function persistUnattachedProviderReceipt(input: {
	api: DirectNotionClient;
	dataSourceId: string;
	titlePropertyName: string;
	executionTitle: string;
	identity: StartedAuditIdentity;
	result: GitHubExecutionResult;
}) {
	const title = `Provider receipt recovery - ${input.executionTitle}`;
	const page = await input.api.createPageWithMarkdown({
		parent: { data_source_id: input.dataSourceId },
		maxAttempts: 1,
		markdown: `# ${title}\n\nThis receipt is separate from the changed execution audit. Reconcile before retrying.`,
		properties: {
			[input.titlePropertyName]: titleValue(title),
			"Executed At": { date: { start: new Date().toISOString() } },
			"Action Request": relationValue(input.identity.actionRequestIds),
			"Local Project": relationValue(input.identity.localProjectIds),
			Policy: relationValue(input.identity.policyIds),
			"Target Source": relationValue(input.identity.targetSourceIds),
			Provider: { select: { name: input.identity.provider } },
			"Action Key": richTextValue(input.identity.actionKey),
			Mode: { select: { name: "Live" } },
			"Idempotency Key": richTextValue(input.identity.idempotencyKey),
			...outcomeProperties(
				{
					...input.result,
					executionStatus: "Compensation Needed",
					responseClassification: "Verification Failure",
					reconcileStatus: "Pending",
					responseSummary:
						"Provider receipt preserved separately because the live audit changed during dispatch. Reconcile before retrying.",
				},
				"Compensation Needed",
				"The original live audit changed during dispatch.",
			),
		},
	});
	return page;
}

export interface ActionRunnerResult {
	requestId: string;
	executionId?: string;
	status: "Succeeded" | "Skipped" | "Failed";
	notes?: string;
}

export interface ActionRunnerDecisionInput {
	request: Pick<ActionRequestRecord, "id" | "policyIds" | "executionIntent">;
	policies: ActionPolicyRecord[];
	executions: Array<
		Pick<
			ExternalActionExecutionRecord,
			"id" | "mode" | "status" | "idempotencyKey"
		>
	>;
	mode: "dry-run" | "live";
	actionKey?: string;
	idempotencyKey?: string;
	validationNotes?: string[];
}

// A successful dry run must describe the exact action about to be dispatched.
export function matchesApprovedDryRun(input: {
	requestId: string;
	requestPolicyIds: string[];
	requestLocalProjectIds: string[];
	requestTargetSourceIds: string[];
	policy: ActionPolicyRecord;
	targetSourceId: string;
	actionKey: string;
	payload: Parameters<typeof computeActuationExecutionKey>[0]["payload"];
	preflight?:
		| GitHubActionPreflight
		| VercelRedeployPreflight
		| VercelPromotePreflight
		| VercelRollbackPreflight;
	dryRun?: ExternalActionExecutionRecord;
}): boolean {
	const run = input.dryRun;
	const normalizedSet = (ids: string[]) =>
		JSON.stringify(
			[...new Set(ids.map((id) => id.replace(/-/g, "").toLowerCase()))].sort(),
		);
	const exactRelationSet = (actual: string[], expected: string[]) =>
		normalizedSet(actual) === normalizedSet(expected);
	return Boolean(
		run &&
		run.mode === "Dry Run" &&
		run.status === "Succeeded" &&
		run.providerResultKey === "" &&
		run.issueNumber ===
			(input.payload.provider === "GitHub"
				? (input.payload.issueNumber ?? 0)
				: 0) &&
		run.providerUrl === "" &&
		run.commentId === "" &&
		exactRelationSet(run.actionRequestIds, [input.requestId]) &&
		input.requestPolicyIds.length === 1 &&
		input.requestTargetSourceIds.length === 1 &&
		run.policyIds.length === 1 &&
		exactRelationSet(run.policyIds, input.requestPolicyIds) &&
		exactRelationSet(input.requestPolicyIds, [input.policy.id]) &&
		exactRelationSet(run.localProjectIds, input.requestLocalProjectIds) &&
		exactRelationSet(input.requestTargetSourceIds, [input.targetSourceId]) &&
		exactRelationSet(run.targetSourceIds, input.requestTargetSourceIds) &&
		run.actionKey === input.actionKey &&
		run.provider === input.payload.provider &&
		run.responseClassification === "Success" &&
		run.reconcileStatus === "Not Needed" &&
		Boolean(run.id?.trim()) &&
		run.idempotencyKey ===
			bindDryRunReceipt(computeDryRunApprovalKey(input), run.id),
	);
}

function outcomeProperties(
	result: GitHubExecutionResult,
	status: string,
	notes: string,
) {
	return {
		Status: { select: { name: status } },
		"Provider Result Key": richTextValue(result.providerResultKey),
		"Provider URL": { url: result.providerUrl || null },
		"Issue Number": { number: result.issueNumber || null },
		"Comment ID": richTextValue(result.commentId),
		"Label Delta Summary": richTextValue(result.labelDeltaSummary),
		"Assignee Delta Summary": richTextValue(result.assigneeDeltaSummary),
		"Response Classification": {
			select: { name: result.responseClassification },
		},
		"Reconcile Status": { select: { name: result.reconcileStatus } },
		"Response Summary": richTextValue(result.responseSummary),
		"Failure Notes": richTextValue(notes),
	};
}

export function selectCurrentRequest(
	candidate: ActionRequestRecord,
	current: ActionRequestRecord[],
): ActionRequestRecord | undefined {
	const request = current.find((entry) => entry.id === candidate.id);
	return request?.status === "Approved" &&
		request.executionIntent === "Ready for Live" &&
		request.latestExecutionStatus === "Dry Run Passed"
		? request
		: undefined;
}

export function latestLinkedDryRun(
	request: Pick<ActionRequestRecord, "latestExecutionIds">,
	executions: ExternalActionExecutionRecord[],
): ExternalActionExecutionRecord | undefined {
	const linked = executions.filter((entry) =>
		request.latestExecutionIds.includes(entry.id),
	);
	if (
		request.latestExecutionIds.length !== 1 ||
		!linked.length ||
		linked.length !== new Set(request.latestExecutionIds).size
	)
		return undefined;
	return linked[0]?.mode === "Dry Run" ? linked[0] : undefined;
}

export function evaluateActionRunnerDecision(
	input: ActionRunnerDecisionInput,
): { status: "execute" } | { status: "Skipped"; notes: string } {
	const policy = input.policies.find((entry) =>
		input.request.policyIds.includes(entry.id),
	);
	if (
		!policy ||
		!SUPPORTED_ACTION_KEYS.includes(
			policy.title as (typeof SUPPORTED_ACTION_KEYS)[number],
		)
	) {
		return { status: "Skipped", notes: "Missing supported linked policy." };
	}

	const validationNotes = input.validationNotes ?? [];
	if (input.request.policyIds.length !== 1) {
		return {
			status: "Skipped",
			notes: "Exactly one governing action policy must be linked.",
		};
	}
	if (
		input.mode === "live" &&
		input.request.executionIntent !== "Ready for Live"
	) {
		return {
			status: "Skipped",
			notes: "Request is not marked Ready for Live.",
		};
	}
	if (input.mode === "live" && validationNotes.length > 0) {
		return { status: "Skipped", notes: validationNotes.join(" ") };
	}

	if (input.mode === "live" && input.idempotencyKey) {
		const duplicate = input.executions.find(
			(execution) =>
				execution.mode === "Live" &&
				execution.status === "Succeeded" &&
				execution.idempotencyKey === input.idempotencyKey,
		);
		if (duplicate) {
			return {
				status: "Skipped",
				notes: "A successful live execution already exists.",
			};
		}
	}

	return { status: "execute" };
}

export function summarizeActionRunnerResults(results: ActionRunnerResult[]): {
	recordsUpdated: number;
	recordsSkipped: number;
	failureCount: number;
} {
	return {
		recordsUpdated: results.filter((result) => result.status === "Succeeded")
			.length,
		recordsSkipped: results.filter((result) => result.status === "Skipped")
			.length,
		failureCount: results.filter((result) => result.status === "Failed").length,
	};
}

export function classifyActionRunnerFailure(error: unknown): {
	failureNotes: string;
	failureClassification: GitHubResponseClassification;
} {
	const failureNotes = toErrorMessage(error);
	return {
		failureNotes,
		failureClassification: classifyGitHubFailureMessage(
			failureNotes,
		) as GitHubResponseClassification,
	};
}

export interface ActionRunnerCommandOptions {
	request?: string;
	mode?: "dry-run" | "live";
	limit?: number;
	config?: string;
}

export async function runActionRunnerCommand(
	options: ActionRunnerCommandOptions = {},
): Promise<void> {
	if (
		options.limit !== undefined &&
		(!Number.isSafeInteger(options.limit) || options.limit < 0)
	)
		throw new AppError(
			"Action runner limit must be a nonnegative safe integer.",
		);
	const token = resolveRequiredNotionToken(
		"NOTION_TOKEN is required for the action runner",
	);
	const mode = options.mode ?? "dry-run";
	const config = await loadLocalPortfolioControlTowerConfig(
		options.config ?? DEFAULT_LOCAL_PORTFOLIO_CONTROL_TOWER_PATH,
	);
	const phase7 = requirePhase7Actuation(config);
	if (
		mode === "live" &&
		(!Number.isSafeInteger(phase7.runnerLimits.maxLivePerRun) ||
			phase7.runnerLimits.maxLivePerRun <= 0)
	)
		throw new AppError(
			"Configured maxLivePerRun must be a positive safe integer.",
		);
	if (!config.phase6Governance || !config.phase5ExternalSignals) {
		throw new AppError(
			"Phase 7 action runner requires phase6Governance and phase5ExternalSignals",
		);
	}

	const sdk = createNotionSdkClient(token);
	const api = new DirectNotionClient(token);
	const targetConfig = await loadLocalPortfolioActuationTargetConfig();
	const [requestSchema, policySchema, sourceSchema, executionSchema] =
		await Promise.all([
			api.retrieveDataSource(
				config.phase6Governance.actionRequests.dataSourceId,
			),
			api.retrieveDataSource(config.phase6Governance.policies.dataSourceId),
			api.retrieveDataSource(config.phase5ExternalSignals.sources.dataSourceId),
			api.retrieveDataSource(phase7.executions.dataSourceId),
		]);

	const [requestPages, policyPages, sourcePages, executionPages] =
		await Promise.all([
			fetchAllPages(
				sdk,
				config.phase6Governance.actionRequests.dataSourceId,
				requestSchema.titlePropertyName,
			),
			fetchAllPages(
				sdk,
				config.phase6Governance.policies.dataSourceId,
				policySchema.titlePropertyName,
			),
			fetchAllPages(
				sdk,
				config.phase5ExternalSignals.sources.dataSourceId,
				sourceSchema.titlePropertyName,
			),
			fetchAllPages(
				sdk,
				phase7.executions.dataSourceId,
				executionSchema.titlePropertyName,
			),
		]);

	const initialPolicies = policyPages.map((page) => toActionPolicyRecord(page));
	const initialSources = sourcePages.map((page) =>
		toExternalSignalSourceRecord(page),
	);
	const initialExecutions = executionPages.map((page) =>
		toExternalActionExecutionRecord(page),
	);
	const eligibleRequests = requestPages
		.map((page) => toActionRequestRecord(page))
		.filter((request) =>
			options.request
				? request.id === options.request
				: request.status === "Approved" &&
					(mode === "live"
						? request.executionIntent === "Ready for Live"
						: (request.executionIntent || "Dry Run") === "Dry Run"),
		);
	const liveAttemptLimit = Math.min(
		options.limit ?? phase7.runnerLimits.maxLivePerRun,
		phase7.runnerLimits.maxLivePerRun,
	);
	const requests =
		mode === "live"
			? eligibleRequests
			: eligibleRequests.slice(
					0,
					options.limit ?? phase7.runnerLimits.maxDryRunsPerRun,
				);

	const results: ActionRunnerResult[] = [];
	let liveProviderAttempts = 0;
	let rateLimited = false;

	const readPage = async (id: string, expectedSource: string) => {
		const page = await api.retrievePageState(id);
		const normalized = (value: string) => value.replace(/-/g, "").toLowerCase();
		if (
			normalized(page.id) !== normalized(id) ||
			page.archived ||
			!page.parentDataSourceId ||
			normalized(page.parentDataSourceId) !== normalized(expectedSource)
		) {
			throw new Error(
				"Page is archived or belongs to a different data source.",
			);
		}
		const [hydrated] = await hydrateCompleteRelationProperties(api, [
			page as unknown as import("./local-portfolio-control-tower-live.js").DataSourcePageRef,
		]);
		if (!hydrated) throw new Error("Page is unavailable.");
		return hydrated;
	};
	const matchingExecutions = (key: string, requestId: string) =>
		fetchAllPages(
			sdk,
			phase7.executions.dataSourceId,
			executionSchema.titlePropertyName,
			{
				filter: {
					or: [
						{ property: "Idempotency Key", rich_text: { equals: key } },
						{ property: "Action Request", relation: { contains: requestId } },
					],
				},
			},
		);
	const processCandidate = async (candidate: ActionRequestRecord) => {
		// Refresh authorization inputs for each live action after any earlier batch work.
		const selectedPages =
			mode === "live"
				? [
						await readPage(
							candidate.id,
							config.phase6Governance!.actionRequests.dataSourceId,
						),
					]
				: await hydrateCompleteRelationProperties(
						api,
						requestPages.filter((page) => page.id === candidate.id),
					);
		const request =
			mode === "live"
				? selectCurrentRequest(
						candidate,
						selectedPages.map(toActionRequestRecord),
					)
				: selectedPages.map(toActionRequestRecord)[0];
		if (!request) {
			results.push({
				requestId: candidate.id,
				status: "Skipped",
				notes: "Request is missing or approval was revoked.",
			});
			return;
		}
		if (
			mode === "live" &&
			(request.policyIds.length !== 1 ||
				request.targetSourceIds.length !== 1 ||
				request.latestExecutionIds.length !== 1)
		) {
			results.push({
				requestId: request.id,
				status: "Skipped",
				notes:
					"Live execution requires one policy, one target and one dry-run receipt.",
			});
			return;
		}
		const [currentPolicyPages, currentSourcePages, currentExecutionPages] =
			mode === "live"
				? await Promise.all([
						Promise.all(
							request.policyIds.map((id) =>
								readPage(id, config.phase6Governance!.policies.dataSourceId),
							),
						),
						Promise.all(
							request.targetSourceIds.map((id) =>
								readPage(
									id,
									config.phase5ExternalSignals!.sources.dataSourceId,
								),
							),
						),
						Promise.all(
							request.latestExecutionIds.map((id) =>
								readPage(id, phase7.executions.dataSourceId),
							),
						),
					])
				: [policyPages, sourcePages, executionPages];
		const policies =
			mode === "live"
				? currentPolicyPages.map((page) => toActionPolicyRecord(page))
				: initialPolicies;
		const sources =
			mode === "live"
				? currentSourcePages.map((page) => toExternalSignalSourceRecord(page))
				: initialSources;
		const executions =
			mode === "live"
				? currentExecutionPages.map((page) =>
						toExternalActionExecutionRecord(page),
					)
				: initialExecutions;
		const policy = policies.find((entry) =>
			request.policyIds.includes(entry.id),
		);
		const baselineDecision = evaluateActionRunnerDecision({
			request,
			policies,
			executions,
			mode,
		});
		if (baselineDecision.status === "Skipped") {
			results.push({
				requestId: request.id,
				status: "Skipped",
				notes: baselineDecision.notes,
			});
			return;
		}
		const actionKey = policy!.title as ActuationActionKey;
		const latestDryRunCandidate = latestLinkedDryRun(request, executions);
		const latestDryRunPage = latestDryRunCandidate
			? currentExecutionPages.find(
					(page) => page.id === latestDryRunCandidate.id,
				)
			: undefined;
		const latestDryRun = latestDryRunPage
			? toExternalActionExecutionRecord(
					(
						await hydrateCompleteRelationProperties(api, [latestDryRunPage])
					)[0]!,
				)
			: undefined;
		let target;
		let payload;
		let preflight:
			| GitHubActionPreflight
			| VercelRedeployPreflight
			| VercelPromotePreflight
			| VercelRollbackPreflight
			| undefined;
		try {
			target = resolveActuationTarget({
				request,
				sources,
				targetConfig,
				actionKey,
			});
			if (actionKey === "vercel.redeploy") {
				preflight = await fetchVercelRedeployPreflight({ target });
				payload = buildVercelRedeployExecutionPayload({
					request,
					target,
					preflight,
				});
			} else if (actionKey === "vercel.rollback") {
				preflight = await fetchVercelRollbackPreflight({ target });
				payload = buildVercelRollbackExecutionPayload({
					request,
					target,
					preflight,
				});
			} else if (actionKey === "vercel.promote") {
				preflight = await fetchVercelPromotePreflight({ target });
				payload = buildVercelPromoteExecutionPayload({
					request,
					target,
					preflight,
				});
			} else {
				payload = buildGitHubExecutionPayload({
					request,
					target,
					actionKey,
				});
				preflight = await fetchGitHubActionPreflight({ payload });
			}
		} catch (error) {
			if (
				error instanceof ProviderRejectionError &&
				error.classification === "Rate Limited"
			)
				rateLimited = true;
			results.push({
				requestId: request.id,
				status: "Skipped",
				notes: toErrorMessage(error),
			});
			return;
		}

		const validationNotes = evaluateActionRequestReadiness({
			request:
				mode === "live" ? request : { ...request, executionIntent: "Dry Run" },
			policies,
			target,
			config,
			latestDryRun: mode === "live" ? latestDryRun : undefined,
			actionKey,
			preflight,
			today: new Date().toISOString().slice(0, 10),
			now: new Date().toISOString(),
		});
		if (request.targetSourceIds.length !== 1) {
			validationNotes.push(
				"Exactly one target source must be linked for an action run.",
			);
			if (mode === "dry-run") {
				results.push({
					requestId: request.id,
					status: "Skipped",
					notes: validationNotes.at(-1),
				});
				return;
			}
		}
		if (
			mode === "live" &&
			(!matchesApprovedDryRun({
				requestId: request.id,
				requestPolicyIds: request.policyIds,
				requestLocalProjectIds: request.localProjectIds,
				requestTargetSourceIds: request.targetSourceIds,
				policy: policy!,
				targetSourceId: target.source.id,
				actionKey,
				payload,
				preflight,
				dryRun: latestDryRun,
			}) ||
				!(await localPreviews.matches(
					request.id,
					latestDryRun?.idempotencyKey ?? "",
				)))
		) {
			validationNotes.push(
				"The successful dry run does not match the current action. Run a new dry run before live execution.",
			);
		}
		const modeLabel = mode === "live" ? "Live" : "Dry Run";
		const idempotencyKey =
			mode === "dry-run"
				? computeDryRunApprovalKey({
						requestId: request.id,
						requestLocalProjectIds: request.localProjectIds,
						actionKey,
						targetSourceId: target.source.id,
						policy: policy!,
						payload,
						preflight,
					})
				: computeActuationExecutionKey({
						requestId: request.id,
						actionKey,
						targetSourceId: target.source.id,
						mode: modeLabel,
						payload,
					});
		const decision = evaluateActionRunnerDecision({
			request,
			policies,
			executions:
				mode === "live"
					? (await matchingExecutions(idempotencyKey, request.id)).map((page) =>
							toExternalActionExecutionRecord(page),
						)
					: executions,
			mode,
			actionKey,
			idempotencyKey,
			validationNotes,
		});
		if (decision.status === "Skipped") {
			results.push({
				requestId: request.id,
				status: "Skipped",
				notes: decision.notes,
			});
			return;
		}

		const claim =
			mode === "live"
				? await claimLiveAction(
						"request:" + request.id.replace(/-/g, "").toLowerCase(),
					)
				: undefined;
		if (mode === "live" && !claim) {
			results.push({
				requestId: request.id,
				status: "Skipped",
				notes: "A local live-action claim is held. Reconcile before retrying.",
			});
			return;
		}
		let retainClaim = false;
		let attemptedProvider = false;
		try {
			const now = new Date().toISOString();
			const executionTitle = `${modeLabel} run - ${request.title} - ${now.slice(0, 19)}`;
			const generation =
				mode === "dry-run"
					? await localPreviews.invalidate(request.id)
					: undefined;
			const draftExecution = await api.createPageWithMarkdown({
				parent: { data_source_id: phase7.executions.dataSourceId },
				maxAttempts: 1,
				markdown: `# ${executionTitle}\n\n- Status: Started\n- Request: [${request.title}](${request.url})`,
				properties: {
					[executionSchema.titlePropertyName]: titleValue(executionTitle),
					"Action Request": relationValue([request.id]),
					"Local Project": relationValue(request.localProjectIds),
					Policy: relationValue(request.policyIds),
					"Target Source": relationValue([target.source.id]),
					Provider: { select: { name: payload.provider } },
					"Action Key": richTextValue(actionKey),
					Mode: { select: { name: modeLabel } },
					Status: { select: { name: "Started" } },
					"Idempotency Key": richTextValue(idempotencyKey),
					"Executed At": { date: { start: now } },
					"Issue Number": {
						number:
							payload.provider === "GitHub"
								? request.targetNumber || null
								: null,
					},
					"Comment ID": richTextValue(""),
					"Label Delta Summary": richTextValue(
						payload.provider === "GitHub"
							? summarizeGitHubLabelDelta({
									payload,
									preflight: preflight as GitHubActionPreflight,
								})
							: "",
					),
					"Assignee Delta Summary": richTextValue(
						payload.provider === "GitHub"
							? summarizeGitHubAssigneeDelta({
									payload,
									preflight: preflight as GitHubActionPreflight,
								})
							: "",
					),
					"Response Classification": { select: { name: "Success" } },
					"Reconcile Status": {
						select: { name: mode === "live" ? "Pending" : "Not Needed" },
					},
					"Compensation Plan": richTextValue(
						payload.provider === "Vercel"
							? buildVercelCompensationPlan(payload.actionKey)
							: buildGitHubCompensationPlan(actionKey),
					),
				},
			});
			const startedAuditIdentity: StartedAuditIdentity = {
				issueNumber:
					payload.provider === "GitHub" ? request.targetNumber || 0 : 0,
				commentId: "",
				providerUrl: "",
				id: draftExecution.id,
				mode: mode === "live" ? "Live" : "Dry Run",
				status: "Started",
				idempotencyKey,
				actionRequestIds: [request.id],
				localProjectIds: request.localProjectIds,
				policyIds: request.policyIds,
				targetSourceIds: [target.source.id],
				provider: payload.provider,
				actionKey,
			};

			let observedProviderResult: GitHubExecutionResult | undefined;
			let auditOutcomeRecorded = false;
			const disableRequestForReconciliation = async () => {
				const sourceId = config.phase6Governance!.actionRequests.dataSourceId;
				const notes =
					"Dry-run finalization is incomplete. Reconcile before retrying.";
				try {
					await requireUnchangedRequest(api, request, sourceId);
					await api.updatePageProperties({
						pageId: request.id,
						maxAttempts: 1,
						properties: {
							"Latest Execution Status": { select: { name: "Problem" } },
							"Execution Intent": { select: { name: "Dry Run" } },
							"Execution Notes": richTextValue(notes),
						},
					});
					await requireUnchangedRequest(
						api,
						{
							...request,
							executionIntent: "Dry Run",
							latestExecutionStatus: "Problem",
							executionNotes: notes,
						},
						sourceId,
					);
					return "Request disabled and verified.";
				} catch {
					return "Could not verify that live authorization was disabled. Inspect the request before running again.";
				}
			};
			try {
				try {
					if (mode === "live") {
						// The audit writes above may take time. Recheck current authority before dispatch.
						const executionPagesNow = await matchingExecutions(
							idempotencyKey,
							request.id,
						);
						const currentPreflight =
							actionKey === "vercel.redeploy"
								? await fetchVercelRedeployPreflight({ target })
								: actionKey === "vercel.rollback"
									? await fetchVercelRollbackPreflight({ target })
									: actionKey === "vercel.promote"
										? await fetchVercelPromotePreflight({ target })
										: await fetchGitHubActionPreflight({
												payload: payload as Parameters<
													typeof fetchGitHubActionPreflight
												>[0]["payload"],
											});
						const currentTargetConfig =
							await loadLocalPortfolioActuationTargetConfig();
						const currentControlConfig =
							await loadLocalPortfolioControlTowerConfig(
								options.config ?? DEFAULT_LOCAL_PORTFOLIO_CONTROL_TOWER_PATH,
							);
						if (
							JSON.stringify(currentControlConfig.phase6Governance) !==
								JSON.stringify(config.phase6Governance) ||
							JSON.stringify(currentControlConfig.phase5ExternalSignals) !==
								JSON.stringify(config.phase5ExternalSignals) ||
							JSON.stringify(
								currentControlConfig.phase7Actuation?.executions,
							) !== JSON.stringify(config.phase7Actuation?.executions) ||
							JSON.stringify(
								currentControlConfig.phase7Actuation?.runnerLimits,
							) !== JSON.stringify(config.phase7Actuation?.runnerLimits)
						) {
							throw new Error("Governance data sources changed.");
						}
						const latestRequestPage = await readPage(
							request.id,
							config.phase6Governance!.actionRequests.dataSourceId,
						);
						requireCompleteApprovalPeople(latestRequestPage);
						const [freshRequestPage] = await hydrateCompleteRelationProperties(
							api,
							[latestRequestPage],
						);
						if (!freshRequestPage) throw new Error("Request unavailable.");
						const freshRequest = toActionRequestRecord(freshRequestPage);
						const [freshPolicies, freshSources, freshExecutions] =
							await Promise.all([
								Promise.all(
									freshRequest.policyIds.map((id) =>
										readPage(
											id,
											config.phase6Governance!.policies.dataSourceId,
										),
									),
								),
								Promise.all(
									freshRequest.targetSourceIds.map((id) =>
										readPage(
											id,
											config.phase5ExternalSignals!.sources.dataSourceId,
										),
									),
								),
								Promise.all(
									freshRequest.latestExecutionIds.map((id) =>
										readPage(id, phase7.executions.dataSourceId),
									),
								),
							]);
						const finalRequestPage = await readPage(
							request.id,
							config.phase6Governance!.actionRequests.dataSourceId,
						);
						requireCompleteApprovalPeople(finalRequestPage);
						const [finalHydrated] = await hydrateCompleteRelationProperties(
							api,
							[finalRequestPage],
						);
						if (
							!finalHydrated ||
							JSON.stringify(toActionRequestRecord(finalHydrated)) !==
								JSON.stringify(freshRequest)
						) {
							throw new Error("Request changed during revalidation.");
						}
						const hydrated = await hydrateCompleteRelationProperties(api, [
							finalHydrated,
						]);
						const current = selectCurrentRequest(
							request,
							hydrated.map((page) => toActionRequestRecord(page)),
						);
						const currentPolicies = freshPolicies.map((page) =>
							toActionPolicyRecord(page),
						);
						const currentPolicy = currentPolicies.find((entry) =>
							current?.policyIds.includes(entry.id),
						);
						const currentSources = freshSources.map((page) =>
							toExternalSignalSourceRecord(page),
						);
						const currentExecutions = freshExecutions.map((page) =>
							toExternalActionExecutionRecord(page),
						);
						try {
							await verifyCurrentStartedAudit({
								api,
								dataSourceId: phase7.executions.dataSourceId,
								expected: startedAuditIdentity,
							});
						} catch {
							throw new LiveAuditOwnershipLostError(
								"The live audit could not be verified. Reconcile before retrying.",
							);
						}
						let valid = false;
						if (
							!executionPagesNow
								.map((page) => toExternalActionExecutionRecord(page))
								.some(
									(entry) =>
										entry.id !== draftExecution.id &&
										entry.mode === "Live" &&
										(entry.status === "Started" ||
											(entry.status === "Succeeded" &&
												entry.idempotencyKey === idempotencyKey) ||
											entry.status === "Compensation Needed" ||
											entry.reconcileStatus === "Pending" ||
											entry.reconcileStatus === "Mismatch"),
								) &&
							JSON.stringify(currentTargetConfig) ===
								JSON.stringify(targetConfig) &&
							current &&
							JSON.stringify(canonicalRequest(current)) ===
								JSON.stringify(canonicalRequest(request)) &&
							currentPolicy &&
							current.executionIntent === "Ready for Live" &&
							currentPolicy.title === actionKey
						) {
							const currentTarget = resolveActuationTarget({
								request: current,
								sources: currentSources,
								targetConfig: currentTargetConfig,
								actionKey,
							});
							const currentPayload =
								actionKey === "vercel.redeploy"
									? buildVercelRedeployExecutionPayload({
											request: current,
											target: currentTarget,
											preflight: currentPreflight as VercelRedeployPreflight,
										})
									: actionKey === "vercel.rollback"
										? buildVercelRollbackExecutionPayload({
												request: current,
												target: currentTarget,
												preflight: currentPreflight as VercelRollbackPreflight,
											})
										: actionKey === "vercel.promote"
											? buildVercelPromoteExecutionPayload({
													request: current,
													target: currentTarget,
													preflight: currentPreflight as VercelPromotePreflight,
												})
											: buildGitHubExecutionPayload({
													request: current,
													target: currentTarget,
													actionKey,
												});
							const currentDryRun = latestLinkedDryRun(
								current,
								currentExecutions,
							);
							const notes = evaluateActionRequestReadiness({
								request: current,
								policies: currentPolicies,
								target: currentTarget,
								config: currentControlConfig,
								latestDryRun: currentDryRun,
								actionKey,
								preflight: currentPreflight,
								now: new Date().toISOString(),
								today: new Date().toISOString().slice(0, 10),
							});
							valid =
								notes.length === 0 &&
								matchesApprovedDryRun({
									requestId: current.id,
									requestPolicyIds: current.policyIds,
									requestLocalProjectIds: current.localProjectIds,
									requestTargetSourceIds: current.targetSourceIds,
									policy: currentPolicy,
									targetSourceId: currentTarget.source.id,
									actionKey,
									payload: currentPayload,
									preflight: currentPreflight,
									dryRun: currentDryRun,
								}) &&
								computeDryRunApprovalKey({
									requestId: current.id,
									requestLocalProjectIds: current.localProjectIds,
									policy: currentPolicy,
									targetSourceId: currentTarget.source.id,
									actionKey,
									payload: currentPayload,
									preflight: currentPreflight,
								}) ===
									computeDryRunApprovalKey({
										requestId: request.id,
										requestLocalProjectIds: request.localProjectIds,
										policy: policy!,
										targetSourceId: target.source.id,
										actionKey,
										payload,
										preflight,
									}) &&
								evaluateActionRunnerDecision({
									request: current,
									policies: currentPolicies,
									executions: currentExecutions,
									mode,
									actionKey,
									idempotencyKey,
									validationNotes: notes,
								}).status === "execute";
						}
						if (
							!valid ||
							!(await localPreviews.consume(
								request.id,
								latestDryRun?.idempotencyKey ?? "",
							))
						) {
							await api.updatePageProperties({
								pageId: draftExecution.id,
								maxAttempts: 1,
								properties: {
									Status: { select: { name: "Failed" } },
									"Response Classification": {
										select: { name: "Validation Failure" },
									},
									"Reconcile Status": { select: { name: "Not Needed" } },
									"Failure Notes": richTextValue(
										"Authorization changed before dispatch.",
									),
								},
							});
							try {
								await requireUnchangedRequest(
									api,
									request,
									config.phase6Governance!.actionRequests.dataSourceId,
								);
								await api.updatePageProperties({
									pageId: request.id,
									maxAttempts: 1,
									properties: {
										"Latest Execution": relationValue([draftExecution.id]),
										"Latest Execution Status": {
											select: { name: "Problem" },
										},
										"Execution Intent": { select: { name: "Dry Run" } },
										"Execution Notes": richTextValue(
											"Authorization changed before dispatch.",
										),
									},
								});
							} catch (requestError) {
								if (
									!(requestError instanceof RequestChangedAfterExecutionError)
								)
									throw requestError;
							}
							results.push({
								requestId: request.id,
								executionId: draftExecution.id,
								status: "Failed",
								notes: "Authorization changed before dispatch.",
							});
							return;
						}
					}
				} catch (error) {
					if (
						error instanceof ProviderRejectionError &&
						error.classification === "Rate Limited"
					)
						rateLimited = true;
					if (error instanceof LiveAuditOwnershipLostError) {
						retainClaim = true;
						results.push({
							requestId: request.id,
							executionId: draftExecution.id,
							status: "Failed",
							notes: error.message,
						});
						return;
					}
					try {
						await verifyCurrentStartedAudit({
							api,
							dataSourceId: phase7.executions.dataSourceId,
							expected: startedAuditIdentity,
						});
					} catch {
						retainClaim = true;
						results.push({
							requestId: request.id,
							executionId: draftExecution.id,
							status: "Failed",
							notes:
								"The live audit changed or could not be verified. Reconcile before retrying.",
						});
						return;
					}
					await api.updatePageProperties({
						pageId: draftExecution.id,
						maxAttempts: 1,
						properties: {
							Status: { select: { name: "Failed" } },
							"Response Classification": {
								select: {
									name: rateLimited ? "Rate Limited" : "Validation Failure",
								},
							},
							"Reconcile Status": { select: { name: "Not Needed" } },
							"Failure Notes": richTextValue(
								rateLimited
									? "Provider rate limit before dispatch. Batch stopped."
									: "Authorization revalidation failed before dispatch.",
							),
						},
					});
					results.push({
						requestId: request.id,
						executionId: draftExecution.id,
						status: "Failed",
						notes: rateLimited
							? "Provider rate limit before dispatch. Batch stopped."
							: "Authorization revalidation failed before dispatch.",
					});
					return;
				}
				const postDryRun =
					mode === "dry-run"
						? computePostDryRunReadiness({
								request,
								policies,
								target,
								config,
								actionKey,
								executedAt: now,
								preflightNotes: validationNotes,
								preflight,
							})
						: undefined;
				if (mode === "live") {
					retainClaim = true;
					attemptedProvider = true;
					liveProviderAttempts += 1;
				}
				const providerResult: GitHubExecutionResult =
					mode === "live"
						? payload.provider === "Vercel"
							? payload.actionKey === "vercel.rollback"
								? await executeVercelRollback({ payload })
								: payload.actionKey === "vercel.promote"
									? await executeVercelPromote({ payload })
									: await executeVercelRedeploy({ payload })
							: await executeGitHubAction({
									payload,
									preflight: preflight as GitHubActionPreflight,
								})
						: {
								executionStatus: "Succeeded",
								providerResultKey: "",
								providerUrl: "",
								issueNumber:
									payload.provider === "GitHub" ? request.targetNumber : 0,
								commentId: "",
								labelDeltaSummary:
									payload.provider === "GitHub"
										? summarizeGitHubLabelDelta({
												payload,
												preflight: preflight as GitHubActionPreflight,
											})
										: "",
								assigneeDeltaSummary:
									payload.provider === "GitHub"
										? summarizeGitHubAssigneeDelta({
												payload,
												preflight: preflight as GitHubActionPreflight,
											})
										: "",
								responseClassification:
									validationNotes.length > 0 ? "Validation Failure" : "Success",
								reconcileStatus: "Not Needed",
								responseSummary:
									validationNotes.length > 0
										? "Dry run found validation blockers."
										: payload.provider === "GitHub" &&
											  describeGitHubActionPreflight({
													actionKey,
													preflight: preflight as GitHubActionPreflight,
											  }).length > 0
											? `Dry run succeeded. ${describeGitHubActionPreflight({ actionKey, preflight: preflight as GitHubActionPreflight }).join(" ")}`
											: "Dry run succeeded.",
							};
				observedProviderResult = providerResult;
				if (providerResult.responseClassification === "Rate Limited")
					rateLimited = true;
				const finalStatus =
					mode === "live"
						? providerResult.executionStatus
						: validationNotes.length > 0
							? "Failed"
							: "Succeeded";
				try {
					await verifyCurrentStartedAudit({
						api,
						dataSourceId: phase7.executions.dataSourceId,
						expected: startedAuditIdentity,
					});
				} catch {
					if (mode === "live") {
						retainClaim = true;
						let recoveryId = "";
						try {
							const recovery = await persistUnattachedProviderReceipt({
								api,
								dataSourceId: phase7.executions.dataSourceId,
								titlePropertyName: executionSchema.titlePropertyName,
								executionTitle,
								identity: startedAuditIdentity,
								result: providerResult,
							});
							recoveryId = recovery.id;
						} catch {
							// Retain the local claim and surface the provider result for recovery.
						}
						results.push({
							requestId: request.id,
							executionId: recoveryId || draftExecution.id,
							status: "Failed",
							notes: `Provider result was observed, but the live audit changed before receipt recording. Reconcile before retrying.${providerResult.providerResultKey ? ` Provider result key ${providerResult.providerResultKey}.` : ""}${recoveryId ? ` Recovery receipt ${recoveryId}.` : " Recovery receipt could not be persisted."}`,
						});
						return;
					}
					throw new LiveAuditOwnershipLostError(
						"Dry-run audit changed before outcome recording.",
					);
				}
				if (mode === "live") {
					await api.updatePageProperties({
						pageId: draftExecution.id,
						maxAttempts: 1,
						properties: outcomeProperties(
							providerResult,
							finalStatus,
							validationNotes.join(" "),
						),
					});
					auditOutcomeRecorded = true;
					await verifyCurrentTerminalAudit({
						api,
						dataSourceId: phase7.executions.dataSourceId,
						expected: startedAuditIdentity,
						status: finalStatus,
						responseClassification: providerResult.responseClassification,
						reconcileStatus: providerResult.reconcileStatus,
						providerResultKey: providerResult.providerResultKey,
						issueNumber: providerResult.issueNumber,
						commentId: providerResult.commentId,
						providerUrl: providerResult.providerUrl,
					});
				}
				await requireUnchangedRequest(
					api,
					request,
					config.phase6Governance!.actionRequests.dataSourceId,
				);
				await updateActuationPacket({
					beforeWrite: () =>
						requireUnchangedRequest(
							api,
							request,
							config.phase6Governance!.actionRequests.dataSourceId,
						),
					api,
					request:
						mode === "live" && providerResult.executionStatus === "Succeeded"
							? {
									...request,
									executionIntent: "Dry Run",
									latestExecutionStatus: "Executed",
									providerRequestKey:
										payload.provider === "Vercel" &&
										payload.actionKey === "vercel.rollback"
											? request.providerRequestKey
											: payload.provider === "Vercel" &&
												  payload.actionKey === "vercel.promote"
												? request.providerRequestKey
												: providerResult.providerResultKey,
									executionNotes: providerResult.responseSummary,
								}
							: mode === "live"
								? {
										...request,
										executionIntent: "Dry Run",
										latestExecutionStatus:
											finalStatus === "Skipped" &&
											providerResult.reconcileStatus === "Not Needed"
												? "None"
												: "Problem",
										executionNotes: providerResult.responseSummary,
									}
								: {
										...request,
										executionIntent: "Dry Run",
										latestExecutionStatus: "Problem",
										providerRequestKey: postDryRun!.providerRequestKey,
										executionNotes: postDryRun!.notes.join(" "),
									},
					payload,
					preflight,
					target,
					latestExecution: {
						id: draftExecution.id,
						url: draftExecution.url,
						title: executionTitle,
						actionRequestIds: [request.id],
						localProjectIds: request.localProjectIds,
						policyIds: request.policyIds,
						targetSourceIds: [target.source.id],
						provider: payload.provider,
						actionKey,
						mode: modeLabel,
						status: mode === "dry-run" ? "Started" : finalStatus,
						idempotencyKey,
						executedAt: now.slice(0, 10),
						providerResultKey: providerResult.providerResultKey,
						providerUrl: providerResult.providerUrl,
						issueNumber:
							payload.provider === "GitHub" ? providerResult.issueNumber : 0,
						commentId: providerResult.commentId,
						labelDeltaSummary: providerResult.labelDeltaSummary,
						assigneeDeltaSummary: providerResult.assigneeDeltaSummary,
						responseClassification:
							mode === "dry-run"
								? "Transient Failure"
								: providerResult.responseClassification,
						reconcileStatus:
							mode === "dry-run" ? "Pending" : providerResult.reconcileStatus,
						responseSummary:
							mode === "dry-run"
								? "Dry-run packet is provisional. Check the current request and audit Status properties for the final result."
								: providerResult.responseSummary,
						failureNotes: validationNotes.join(" "),
						compensationPlan:
							payload.provider === "Vercel"
								? buildVercelCompensationPlan(payload.actionKey)
								: buildGitHubCompensationPlan(actionKey),
					},
					idempotencyKey,
					validationNotes:
						mode === "live"
							? providerResult.executionStatus === "Succeeded"
								? []
								: [providerResult.responseSummary]
							: [
									"Dry-run packet is provisional. Confirm the linked audit's current Status property before relying on readiness.",
								],
				});
				const terminalKey =
					mode === "dry-run" && finalStatus === "Succeeded"
						? bindDryRunReceipt(idempotencyKey, draftExecution.id)
						: idempotencyKey;
				if (mode === "dry-run") {
					await verifyCurrentStartedAudit({
						api,
						dataSourceId: phase7.executions.dataSourceId,
						expected: startedAuditIdentity,
					});
					await api.updatePageProperties({
						pageId: draftExecution.id,
						maxAttempts: 1,
						properties: {
							"Idempotency Key": richTextValue(terminalKey),
							...outcomeProperties(
								providerResult,
								finalStatus,
								validationNotes.join(" "),
							),
						},
					});
					auditOutcomeRecorded = true;
				}
				await verifyCurrentTerminalAudit({
					api,
					dataSourceId: phase7.executions.dataSourceId,
					expected: { ...startedAuditIdentity, idempotencyKey: terminalKey },
					status: finalStatus,
					responseClassification: providerResult.responseClassification,
					reconcileStatus: providerResult.reconcileStatus,
					providerResultKey: providerResult.providerResultKey,
					issueNumber: providerResult.issueNumber,
					commentId: providerResult.commentId,
					providerUrl: providerResult.providerUrl,
				});
				await requireUnchangedRequest(
					api,
					request,
					config.phase6Governance!.actionRequests.dataSourceId,
				);
				if (mode === "live" && providerResult.executionStatus === "Succeeded") {
					await api.updatePageProperties({
						pageId: request.id,
						maxAttempts: 1,
						properties: {
							Status: { select: { name: "Executed" } },
							"Latest Execution": relationValue([draftExecution.id]),
							"Latest Execution Status": { select: { name: "Executed" } },
							"Execution Intent": { select: { name: "Dry Run" } },
							"Execution Notes": richTextValue(providerResult.responseSummary),
							"Provider Request Key": richTextValue(
								payload.provider === "Vercel" &&
									payload.actionKey === "vercel.rollback"
									? request.providerRequestKey
									: payload.provider === "Vercel" &&
										  payload.actionKey === "vercel.promote"
										? request.providerRequestKey
										: providerResult.providerResultKey,
							),
						},
					});
				} else if (mode === "live") {
					await api.updatePageProperties({
						pageId: request.id,
						maxAttempts: 1,
						properties: {
							"Latest Execution": relationValue([draftExecution.id]),
							"Latest Execution Status": {
								select: {
									name:
										finalStatus === "Skipped" &&
										providerResult.reconcileStatus === "Not Needed"
											? "None"
											: "Problem",
								},
							},
							"Execution Intent": { select: { name: "Dry Run" } },
							"Execution Notes": richTextValue(providerResult.responseSummary),
						},
					});
				} else {
					await api.updatePageProperties({
						pageId: request.id,
						maxAttempts: 1,
						properties: {
							"Latest Execution": relationValue([draftExecution.id]),
							"Latest Execution Status": {
								select: { name: postDryRun!.latestExecutionStatus },
							},
							"Execution Intent": {
								select: { name: postDryRun!.executionIntent },
							},
							"Provider Request Key": richTextValue(
								postDryRun!.providerRequestKey,
							),
							"Execution Notes": richTextValue(postDryRun!.notes.join(" ")),
						},
					});
				}

				if (
					mode === "dry-run" &&
					finalStatus === "Succeeded" &&
					postDryRun!.executionIntent === "Ready for Live"
				) {
					await requireUnchangedRequest(
						api,
						{
							...request,
							latestExecutionIds: [draftExecution.id],
							latestExecutionStatus: postDryRun!.latestExecutionStatus,
							executionIntent: postDryRun!.executionIntent,
							providerRequestKey: postDryRun!.providerRequestKey,
							executionNotes: postDryRun!.notes.join(" "),
						},
						config.phase6Governance!.actionRequests.dataSourceId,
					);
					await localPreviews.finalize(request.id, terminalKey, generation!);
				}
				results.push({
					requestId: request.id,
					executionId: draftExecution.id,
					status:
						finalStatus === "Succeeded"
							? "Succeeded"
							: finalStatus === "Skipped"
								? "Skipped"
								: "Failed",
					notes:
						finalStatus === "Succeeded"
							? undefined
							: providerResult.responseSummary,
				});
				if (
					mode === "live" &&
					(finalStatus === "Succeeded" ||
						(finalStatus === "Skipped" &&
							providerResult.reconcileStatus === "Not Needed"))
				)
					retainClaim = false;
			} catch (error) {
				if (
					mode === "live" &&
					retainClaim &&
					(error instanceof ProviderSetupError ||
						error instanceof ProviderRejectionError)
				) {
					if (
						error instanceof ProviderRejectionError &&
						error.classification === "Rate Limited"
					)
						rateLimited = true;
					try {
						await verifyCurrentStartedAudit({
							api,
							dataSourceId: phase7.executions.dataSourceId,
							expected: startedAuditIdentity,
						});
					} catch {
						retainClaim = true;
						results.push({
							requestId: request.id,
							executionId: draftExecution.id,
							status: "Failed",
							notes:
								"The live audit changed before recording the provider rejection. Reconcile before retrying.",
						});
						return;
					}
					await api.updatePageProperties({
						pageId: draftExecution.id,
						maxAttempts: 1,
						properties: {
							Status: { select: { name: "Failed" } },
							"Response Classification": {
								select: {
									name:
										error instanceof ProviderRejectionError
											? error.classification
											: classifyActionRunnerFailure(error)
													.failureClassification,
								},
							},
							"Reconcile Status": { select: { name: "Not Needed" } },
							"Failure Notes": richTextValue(error.message),
						},
					});
					try {
						await requireUnchangedRequest(
							api,
							request,
							config.phase6Governance!.actionRequests.dataSourceId,
						);
						const failedRequest = {
							...request,
							latestExecutionIds: [draftExecution.id],
							latestExecutionStatus: "Problem" as const,
							executionIntent: "Dry Run" as const,
							providerRequestKey: request.providerRequestKey ?? "",
							executionNotes: `Latest live execution failed: ${error.message}`,
						};
						await api.updatePageProperties({
							pageId: request.id,
							maxAttempts: 1,
							properties: {
								"Latest Execution": relationValue([draftExecution.id]),
								"Latest Execution Status": {
									select: { name: "Problem" },
								},
								"Execution Intent": { select: { name: "Dry Run" } },
								"Execution Notes": richTextValue(failedRequest.executionNotes),
							},
						});
						await updateActuationPacket({
							beforeWrite: () =>
								requireUnchangedRequest(
									api,
									failedRequest,
									config.phase6Governance!.actionRequests.dataSourceId,
								),
							api,
							request: failedRequest,
							payload,
							preflight,
							target,
							latestExecution: {
								id: draftExecution.id,
								url: draftExecution.url,
								title: executionTitle,
								actionRequestIds: [request.id],
								localProjectIds: request.localProjectIds,
								policyIds: request.policyIds,
								targetSourceIds: [target.source.id],
								provider: payload?.provider ?? "GitHub",
								actionKey,
								mode: modeLabel,
								status: "Failed",
								idempotencyKey,
								executedAt: now.slice(0, 10),
								providerResultKey: "",
								providerUrl: "",
								issueNumber:
									payload?.provider === "GitHub" ? request.targetNumber : 0,
								commentId: "",
								labelDeltaSummary:
									payload?.provider === "GitHub"
										? summarizeGitHubLabelDelta({
												payload,
												preflight: preflight as GitHubActionPreflight,
											})
										: "",
								assigneeDeltaSummary:
									payload?.provider === "GitHub"
										? summarizeGitHubAssigneeDelta({
												payload,
												preflight: preflight as GitHubActionPreflight,
											})
										: "",
								responseClassification:
									error instanceof ProviderRejectionError
										? error.classification
										: classifyActionRunnerFailure(error).failureClassification,
								reconcileStatus: "Not Needed" as GitHubReconcileStatus,
								responseSummary: "",
								failureNotes: error.message,
								compensationPlan:
									payload?.provider === "Vercel"
										? buildVercelCompensationPlan(payload.actionKey)
										: buildGitHubCompensationPlan(actionKey),
							},
							idempotencyKey,
							validationNotes: [error.message],
						});
						await requireUnchangedRequest(
							api,
							failedRequest,
							config.phase6Governance!.actionRequests.dataSourceId,
						);
						await verifyCurrentTerminalAudit({
							api,
							dataSourceId: phase7.executions.dataSourceId,
							expected: startedAuditIdentity,
							status: "Failed",
							responseClassification:
								error instanceof ProviderRejectionError
									? error.classification
									: classifyActionRunnerFailure(error).failureClassification,
							reconcileStatus: "Not Needed",
							providerResultKey: "",
							issueNumber: startedAuditIdentity.issueNumber,
							commentId: "",
							providerUrl: "",
						});
					} catch {
						results.push({
							requestId: request.id,
							executionId: draftExecution.id,
							status: "Failed",
							notes:
								"Failed execution or request could not be verified. Reconcile the recorded audit before retrying.",
						});
						return;
					}
					retainClaim = false;
					results.push({
						requestId: request.id,
						executionId: draftExecution.id,
						status: "Failed",
						notes: error.message,
					});
					return;
				}
				if (mode === "live" && retainClaim) {
					// Preserve the provider outcome even if recording it failed. Keep the
					// claim until the operator reconciles any incomplete writes.
					let currentAudit: ExternalActionExecutionRecord | undefined;
					try {
						currentAudit = await readCurrentOwnedAudit({
							api,
							dataSourceId: phase7.executions.dataSourceId,
							expected: startedAuditIdentity,
						});
						const stillOwned = observedProviderResult
							? matchesUnchangedStartedAudit(
									currentAudit,
									startedAuditIdentity,
								) ||
								matchesProviderReceipt(
									currentAudit,
									{
										status: observedProviderResult.executionStatus,
										responseClassification:
											observedProviderResult.responseClassification,
										reconcileStatus: observedProviderResult.reconcileStatus,
										providerResultKey: observedProviderResult.providerResultKey,
										issueNumber: observedProviderResult.issueNumber,
										commentId: observedProviderResult.commentId,
										providerUrl: observedProviderResult.providerUrl,
									},
									startedAuditIdentity.provider,
								)
							: matchesUnchangedStartedAudit(
									currentAudit,
									startedAuditIdentity,
								);
						if (!stillOwned) throw new LiveAuditOwnershipLostError();
					} catch {
						if (observedProviderResult) {
							try {
								const recovery = await persistUnattachedProviderReceipt({
									api,
									dataSourceId: phase7.executions.dataSourceId,
									titlePropertyName: executionSchema.titlePropertyName,
									executionTitle,
									identity: startedAuditIdentity,
									result: observedProviderResult,
								});
								results.push({
									requestId: request.id,
									executionId: recovery.id,
									status: "Failed",
									notes:
										"Provider receipt preserved in a separate recovery audit because the original audit changed. Reconcile before retrying.",
								});
							} catch {
								results.push({
									requestId: request.id,
									executionId: draftExecution.id,
									status: "Failed",
									notes: `Provider result key ${observedProviderResult.providerResultKey || "unknown"} could not be persisted after the audit changed. Reconcile before retrying.`,
								});
							}
						} else {
							results.push({
								requestId: request.id,
								executionId: draftExecution.id,
								status: "Failed",
								notes:
									"The live audit changed. Its outcome was preserved and requires reconciliation.",
							});
						}
						return;
					}
					try {
						if (currentAudit && currentAudit.status !== "Started") {
							results.push({
								requestId: request.id,
								executionId: draftExecution.id,
								status: "Failed",
								notes:
									"The provider receipt was recorded. Request finalization failed. Preserve the audit and reconcile before retrying.",
							});
							return;
						}
						const recoveryResult = observedProviderResult;
						await api.updatePageProperties({
							pageId: draftExecution.id,
							maxAttempts: 1,
							properties: recoveryResult
								? outcomeProperties(
										recoveryResult,
										recoveryResult.executionStatus,
										"Provider outcome or subsequent recording requires reconciliation.",
									)
								: {
										Status: { select: { name: "Compensation Needed" } },
										"Response Classification": {
											select: { name: "Transient Failure" },
										},
										"Reconcile Status": { select: { name: "Pending" } },
										"Failure Notes": richTextValue(
											"Provider outcome requires reconciliation.",
										),
									},
						});
					} catch {
						results.push({
							requestId: request.id,
							executionId: draftExecution.id,
							status: "Failed",
							notes: `Provider receipt persistence failed. Audit ${draftExecution.id}; provider result key ${observedProviderResult?.providerResultKey || "unknown"}. Reconcile before retrying.`,
						});
						return;
					}
					if (!observedProviderResult) {
						try {
							await requireUnchangedRequest(
								api,
								request,
								config.phase6Governance!.actionRequests.dataSourceId,
							);
							await api.updatePageProperties({
								pageId: request.id,
								maxAttempts: 1,
								properties: {
									"Latest Execution": relationValue([draftExecution.id]),
									"Latest Execution Status": { select: { name: "Problem" } },
									"Execution Intent": { select: { name: "Dry Run" } },
									"Execution Notes": richTextValue(
										"Provider outcome is uncertain. Reconcile the linked execution before retrying.",
									),
								},
							});
						} catch (recordError) {
							if (!(recordError instanceof RequestChangedAfterExecutionError))
								throw recordError;
						}
					}
					results.push({
						requestId: request.id,
						executionId: draftExecution.id,
						status: "Failed",
						notes:
							"Provider outcome or subsequent recording requires reconciliation. Inspect the audit and request updates before retrying.",
					});
					return;
				}
				const { failureNotes, failureClassification } =
					classifyActionRunnerFailure(error);
				if (
					mode === "dry-run" &&
					error instanceof LiveAuditOwnershipLostError
				) {
					const demotion = await disableRequestForReconciliation();
					results.push({
						requestId: request.id,
						executionId: draftExecution.id,
						status: "Failed",
						notes:
							"The dry-run audit changed and was left untouched. Reconcile before retrying." +
							" " +
							demotion,
					});
					return;
				}
				if (mode === "dry-run" && auditOutcomeRecorded) {
					const demotion = await disableRequestForReconciliation();
					results.push({
						requestId: request.id,
						executionId: draftExecution.id,
						status: "Failed",
						notes:
							"Dry-run audit outcome is preserved. Request or packet finalization needs reconciliation." +
							" " +
							demotion,
					});
					return;
				}
				if (mode === "dry-run") {
					try {
						await verifyCurrentStartedAudit({
							api,
							dataSourceId: phase7.executions.dataSourceId,
							expected: startedAuditIdentity,
						});
					} catch {
						const demotion = await disableRequestForReconciliation();
						results.push({
							requestId: request.id,
							executionId: draftExecution.id,
							status: "Failed",
							notes:
								"The dry-run audit changed before failure recording and was left untouched." +
								" " +
								demotion,
						});
						return;
					}
				}
				if (mode === "live") {
					try {
						await verifyCurrentStartedAudit({
							api,
							dataSourceId: phase7.executions.dataSourceId,
							expected: startedAuditIdentity,
						});
					} catch {
						retainClaim = true;
						results.push({
							requestId: request.id,
							executionId: draftExecution.id,
							status: "Failed",
							notes:
								"The live audit changed before failure recording. Reconcile before retrying.",
						});
						return;
					}
				}
				await api.updatePageProperties({
					pageId: draftExecution.id,
					maxAttempts: 1,
					properties: {
						Status: { select: { name: "Failed" } },
						"Response Classification": {
							select: { name: failureClassification },
						},
						"Failure Notes": richTextValue(failureNotes),
					},
				});
				try {
					await requireUnchangedRequest(
						api,
						request,
						config.phase6Governance!.actionRequests.dataSourceId,
					);
				} catch (recordError) {
					if (!(recordError instanceof RequestChangedAfterExecutionError))
						throw recordError;
					results.push({
						requestId: request.id,
						executionId: draftExecution.id,
						status: "Failed",
						notes:
							"Request changed during execution. Its newer state was preserved.",
					});
					return;
				}
				const failedRequest = {
					...request,
					latestExecutionIds: [draftExecution.id],
					latestExecutionStatus: "Problem" as const,
					executionIntent: "Dry Run" as const,
					providerRequestKey: request.providerRequestKey ?? "",
					executionNotes: `Latest ${mode === "live" ? "live" : "dry run"} execution failed: ${failureNotes}`,
				};
				await api.updatePageProperties({
					pageId: request.id,
					maxAttempts: 1,
					properties: {
						"Latest Execution": relationValue([draftExecution.id]),
						"Latest Execution Status": { select: { name: "Problem" } },
						"Execution Intent": { select: { name: "Dry Run" } },
						"Execution Notes": richTextValue(
							`Latest ${mode === "live" ? "live" : "dry run"} execution failed: ${failureNotes}`,
						),
					},
				});

				await updateActuationPacket({
					beforeWrite: () =>
						requireUnchangedRequest(
							api,
							failedRequest,
							config.phase6Governance!.actionRequests.dataSourceId,
						),
					api,
					request: failedRequest,
					payload,
					preflight,
					target,
					latestExecution: {
						id: draftExecution.id,
						url: draftExecution.url,
						title: executionTitle,
						actionRequestIds: [request.id],
						localProjectIds: request.localProjectIds,
						policyIds: request.policyIds,
						targetSourceIds: [target.source.id],
						provider: payload?.provider ?? "GitHub",
						actionKey,
						mode: modeLabel,
						status: "Failed",
						idempotencyKey,
						executedAt: now.slice(0, 10),
						providerResultKey: "",
						providerUrl: "",
						issueNumber:
							payload?.provider === "GitHub" ? request.targetNumber : 0,
						commentId: "",
						labelDeltaSummary:
							payload?.provider === "GitHub"
								? summarizeGitHubLabelDelta({
										payload,
										preflight: preflight as GitHubActionPreflight,
									})
								: "",
						assigneeDeltaSummary:
							payload?.provider === "GitHub"
								? summarizeGitHubAssigneeDelta({
										payload,
										preflight: preflight as GitHubActionPreflight,
									})
								: "",
						responseClassification: failureClassification,
						reconcileStatus: "Mismatch" as GitHubReconcileStatus,
						responseSummary: "",
						failureNotes,
						compensationPlan:
							payload?.provider === "Vercel"
								? buildVercelCompensationPlan(payload.actionKey)
								: buildGitHubCompensationPlan(actionKey),
					},
					idempotencyKey,
					validationNotes: [failureNotes],
				});
				results.push({
					requestId: request.id,
					executionId: draftExecution.id,
					status: "Failed",
					notes: failureNotes,
				});
			}
		} finally {
			try {
				if (claim && !retainClaim) await claim.release();
			} finally {
				if (mode === "live" && attemptedProvider) {
					await delay(phase7.runnerLimits.minSecondsBetweenWrites * 1000);
				}
			}
		}
	};
	for (const candidate of requests) {
		if (
			rateLimited ||
			(mode === "live" && liveProviderAttempts >= liveAttemptLimit)
		)
			break;
		try {
			await processCandidate(candidate);
		} catch {
			const existing = results.find(
				(result) => result.requestId === candidate.id,
			);
			if (existing) {
				existing.status = "Failed";
				existing.notes =
					"Request processing or claim cleanup failed. Inspect the execution before retrying.";
			} else {
				results.push({
					requestId: candidate.id,
					status: "Failed",
					notes:
						"Request processing failed. Inspect any execution record before retrying.",
				});
			}
		}
	}

	const output = { ok: true, mode, results };
	recordCommandOutputSummary(
		{
			...output,
			...summarizeActionRunnerResults(results),
		},
		{
			mode,
			status: deriveActionRunnerSummaryStatus(results),
			warningCategories: deriveActionRunnerWarningCategories(results),
			failureCategories: deriveActionRunnerFailureCategories(results),
			metadata: {
				resultCount: results.length,
			},
		},
	);
	console.log(JSON.stringify(output, null, 2));
}

async function updateActuationPacket(input: {
	beforeWrite: () => Promise<void>;
	api: DirectNotionClient;
	request: ReturnType<typeof toActionRequestRecord>;
	payload:
		| ReturnType<typeof buildGitHubExecutionPayload>
		| ReturnType<typeof buildVercelRedeployExecutionPayload>
		| ReturnType<typeof buildVercelRollbackExecutionPayload>
		| ReturnType<typeof buildVercelPromoteExecutionPayload>;
	preflight?:
		| GitHubActionPreflight
		| VercelRedeployPreflight
		| VercelPromotePreflight
		| VercelRollbackPreflight;
	target: ReturnType<typeof resolveActuationTarget>;
	latestExecution: ExternalActionExecutionRecord;
	idempotencyKey: string;
	validationNotes: string[];
}): Promise<void> {
	const section = renderActuationPacketSection({
		request: {
			...input.request,
			executionIntent:
				input.latestExecution.mode === "Dry Run" &&
				input.latestExecution.status === "Succeeded"
					? "Ready for Live"
					: input.request.executionIntent,
		},
		payload: input.payload,
		preflight: input.preflight,
		target: input.target,
		latestExecution: input.latestExecution,
		validationNotes: input.validationNotes,
		idempotencyKey: input.idempotencyKey,
	});
	await writeManagedActuationPacket({
		api: input.api,
		pageId: input.request.id,
		section,
		beforeWrite: input.beforeWrite,
	});
}

function delay(ms: number): Promise<void> {
	return new Promise((resolve) => setTimeout(resolve, ms));
}

if (isDirectExecution(import.meta.url)) {
	void runLegacyCliPath(["governance", "action-runner"]);
}

export function deriveActionRunnerSummaryStatus(
	results: ActionRunnerResult[],
): "completed" | "partial" | "failed" {
	const hasFailures = results.some((result) => result.status === "Failed");
	const hasNonFailure = results.some((result) => result.status !== "Failed");
	if (hasFailures && hasNonFailure) {
		return "partial";
	}
	return hasFailures ? "failed" : "completed";
}

export function deriveActionRunnerWarningCategories(
	results: ActionRunnerResult[],
): Array<"partial_success" | "validation_gap"> | undefined {
	const categories = new Set<"partial_success" | "validation_gap">();
	const hasFailures = results.some((result) => result.status === "Failed");
	const hasNonFailure = results.some((result) => result.status !== "Failed");
	if (hasFailures && hasNonFailure) {
		categories.add("partial_success");
	}
	if (
		results.some(
			(result) =>
				result.status === "Skipped" &&
				/validation|policy|approval/i.test(result.notes ?? ""),
		)
	) {
		categories.add("validation_gap");
	}
	return categories.size > 0 ? [...categories] : undefined;
}

export function deriveActionRunnerFailureCategories(
	results: ActionRunnerResult[],
): Array<"provider_error"> | undefined {
	return results.some((result) => result.status === "Failed")
		? ["provider_error"]
		: undefined;
}
