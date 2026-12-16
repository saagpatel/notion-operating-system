import { describe, expect, test } from "vitest";
import { toExternalActionExecutionRecord } from "../src/notion/local-portfolio-actuation-live.js";
import {
	bindDryRunReceipt,
	computeDryRunApprovalKey,
} from "../src/notion/actuation-approval.js";

import {
	classifyActionRunnerFailure,
	deriveActionRunnerFailureCategories,
	deriveActionRunnerSummaryStatus,
	deriveActionRunnerWarningCategories,
	evaluateActionRunnerDecision,
	matchesApprovedDryRun,
	latestLinkedDryRun,
	selectCurrentRequest,
	summarizeActionRunnerResults,
	type ActionRunnerResult,
} from "../src/notion/action-runner.js";
import {
	isFreshDryRun,
	type ExternalActionExecutionRecord,
	type GitHubExecutionPayload,
	type GitHubActionPreflight,
	type VercelRedeployExecutionPayload,
} from "../src/notion/local-portfolio-actuation.js";
import type {
	ActionPolicyRecord,
	ActionRequestRecord,
} from "../src/notion/local-portfolio-governance.js";

describe("current live request selection", () => {
	test("rejects revoked and missing approvals after discovery", () => {
		const candidate = baseRequest({
			status: "Approved",
			executionIntent: "Ready for Live",
			latestExecutionStatus: "Dry Run Passed",
		});
		expect(selectCurrentRequest(candidate, [candidate])).toEqual(candidate);
		expect(
			selectCurrentRequest(candidate, [{ ...candidate, status: "Rejected" }]),
		).toBeUndefined();
		expect(selectCurrentRequest(candidate, [])).toBeUndefined();
	});
});

describe("dry run freshness", () => {
	test("uses elapsed time and rejects future or invalid evidence", () => {
		const now = "2026-12-15T23:00:00Z";
		expect(
			isFreshDryRun("2026-12-14T01:00:00Z", "2026-12-14T01:00:00Z", now, 24),
		).toBe(false);
		expect(
			isFreshDryRun("2026-12-14T23:00:00Z", "2026-12-14T23:00:00Z", now, 24),
		).toBe(true);
		expect(
			isFreshDryRun("2026-12-16T00:00:00Z", "2026-12-15T00:00:00Z", now, 24),
		).toBe(false);
		expect(isFreshDryRun("", "2026-12-15T00:00:00Z", now, 24)).toBe(false);
		expect(
			isFreshDryRun("2026-12-15T22:00:00Z", "2026-12-14T00:00:00Z", now, 24),
		).toBe(false);
	});
});

describe("latest linked execution", () => {
	test("preserves same-day provider timestamps during conversion", () => {
		const page = {
			id: "one",
			url: "",
			title: "",
			createdTime: "2026-01-01T13:00:00Z",
			properties: {
				"Executed At": {
					type: "date",
					date: { start: "2026-01-01T12:34:56Z" },
				},
			},
		};
		expect(toExternalActionExecutionRecord(page).executedAt).toBe(
			"2026-01-01T12:34:56Z",
		);
		expect(toExternalActionExecutionRecord(page).createdAt).toBe(
			"2026-01-01T13:00:00Z",
		);
	});

	test("requires exactly one linked latest execution", () => {
		const old = baseExecution({
			id: "old",
			mode: "Dry Run",
			executedAt: "2026-01-01T00:00:00Z",
		});
		const failed = baseExecution({
			id: "new",
			mode: "Dry Run",
			status: "Failed",
			executedAt: "2026-01-02T00:00:00Z",
		});
		const request = { latestExecutionIds: ["old", "new"] };
		expect(latestLinkedDryRun(request, [old, failed])).toBeUndefined();
		expect(latestLinkedDryRun(request, [failed, old])).toBeUndefined();
		expect(latestLinkedDryRun(request, [old])).toBeUndefined();
		expect(
			latestLinkedDryRun(request, [
				old,
				{ ...failed, executedAt: "2025-12-31T00:00:00Z" },
			]),
		).toBeUndefined();
		expect(
			latestLinkedDryRun({ latestExecutionIds: ["old"] }, [old, failed]),
		).toEqual(old);
	});
});

describe("approved dry run binding", () => {
	const payload: GitHubExecutionPayload = {
		provider: "GitHub",
		actionKey: "github.create_issue",
		owner: "example",
		repo: "project",
		title: "Approved title",
		body: "Approved body",
		labels: ["one", "two"],
		assignees: [],
	};
	const preflight: GitHubActionPreflight = {
		titleWillChange: true,
		bodyWillChange: false,
		labelsToAdd: [],
		blockedLabelRemovals: [],
		assigneesToAdd: [],
		blockedAssigneeRemovals: [],
		unassignableAssignees: [],
		missingPullRequestPermission: false,
		noMaterialChange: false,
	};
	const input = {
		requestId: "request-1",
		requestPolicyIds: ["policy-1"],
		requestLocalProjectIds: ["project-1"],
		requestTargetSourceIds: ["source-1"],
		policy: basePolicy(),
		targetSourceId: "source-1",
		actionKey: "github.create_issue",
		payload,
		preflight,
	};
	const dryRun = baseExecution({
		mode: "Dry Run",
		responseClassification: "Success",
		reconcileStatus: "Not Needed",
		idempotencyKey: bindDryRunReceipt(
			computeDryRunApprovalKey(input),
			"execution-1",
		),
	});

	test("allows an approved unchanged action and blocks revoked approval", () => {
		const request = baseRequest({
			status: "Approved",
			executionIntent: "Ready for Live",
			latestExecutionStatus: "Dry Run Passed",
		});
		const selected = selectCurrentRequest(request, [request]);
		expect(selected).toBeDefined();
		const matches = matchesApprovedDryRun({ ...input, dryRun });
		expect(matches).toBe(true);
		expect(
			evaluateActionRunnerDecision({
				request: selected!,
				policies: [input.policy],
				executions: [],
				mode: "live",
				actionKey: input.actionKey,
				validationNotes: matches ? [] : ["Dry run mismatch"],
			}),
		).toEqual({ status: "execute" });
		expect(
			selectCurrentRequest(request, [{ ...request, status: "Rejected" }]),
		).toBeUndefined();
		const changed = matchesApprovedDryRun({
			...input,
			dryRun,
			payload: { ...payload, body: "changed" },
		});
		expect(
			evaluateActionRunnerDecision({
				request,
				policies: [input.policy],
				executions: [],
				mode: "live",
				actionKey: input.actionKey,
				validationNotes: changed ? [] : ["Dry run mismatch"],
			}),
		).toEqual({ status: "Skipped", notes: "Dry run mismatch" });
	});

	test("accepts issue creation without a preflight", () => {
		const noPreflight = { ...input, preflight: undefined };
		const run = {
			...dryRun,
			idempotencyKey: bindDryRunReceipt(
				computeDryRunApprovalKey(noPreflight),
				"execution-1",
			),
		};
		expect(matchesApprovedDryRun({ ...noPreflight, dryRun: run })).toBe(true);
	});

	test("accepts the matching successful dry run", () => {
		expect(matchesApprovedDryRun({ ...input, dryRun })).toBe(true);
	});

	test("rejects an approval after a second governing policy is added", () => {
		expect(
			matchesApprovedDryRun({
				...input,
				requestPolicyIds: ["policy-1", "no-write-policy"],
				dryRun: {
					...dryRun,
					policyIds: ["policy-1", "no-write-policy"],
				},
			}),
		).toBe(false);
	});

	test.each<[string, Partial<ExternalActionExecutionRecord>]>([
		["extra request relation", { actionRequestIds: ["request-1", "other"] }],
		["extra target relation", { targetSourceIds: ["source-1", "other"] }],
		["extra project relation", { localProjectIds: ["project-1", "other"] }],
		["pending reconciliation", { reconcileStatus: "Pending" }],
		["mismatched reconciliation", { reconcileStatus: "Mismatch" }],
		["provider result key", { providerResultKey: "issue:42" }],
		[
			"verification failure",
			{ responseClassification: "Verification Failure" },
		],
	])("rejects dry-run receipt with %s", (_name, change) => {
		expect(
			matchesApprovedDryRun({
				...input,
				dryRun: { ...dryRun, ...change },
			}),
		).toBe(false);
	});

	test("rejects changed payloads, destinations and missing evidence", () => {
		expect(
			matchesApprovedDryRun({
				...input,
				requestTargetSourceIds: ["source-1", "other"],
				dryRun,
			}),
		).toBe(false);
		expect(matchesApprovedDryRun({ ...input })).toBe(false);
		expect(
			matchesApprovedDryRun({
				...input,
				dryRun: { ...dryRun, status: "Failed" },
			}),
		).toBe(false);
		expect(
			matchesApprovedDryRun({ ...input, dryRun, targetSourceId: "other" }),
		).toBe(false);
		expect(
			matchesApprovedDryRun({
				...input,
				dryRun,
				policy: basePolicy({ id: "other" }),
			}),
		).toBe(false);
		expect(
			matchesApprovedDryRun({ ...input, dryRun, requestId: "other" }),
		).toBe(false);
		expect(
			matchesApprovedDryRun({
				...input,
				dryRun,
				policy: { ...input.policy, approvalRule: "Dual Approval" },
			}),
		).toBe(false);
		expect(
			matchesApprovedDryRun({
				...input,
				dryRun,
				preflight: { ...preflight, bodyWillChange: true },
			}),
		).toBe(false);
		const snapshot = {
			issueNumber: 1,
			title: "old title",
			body: "old body",
			labels: [],
			assignees: [],
			isPullRequest: false,
			providerUrl: "",
		};
		const observed = {
			...preflight,
			bodyWillChange: true,
			issueSnapshot: snapshot,
		};
		const observedRun = {
			...dryRun,
			idempotencyKey: bindDryRunReceipt(
				computeDryRunApprovalKey({
					...input,
					preflight: observed,
				}),
				"execution-1",
			),
		};
		expect(
			matchesApprovedDryRun({
				...input,
				dryRun: observedRun,
				preflight: observed,
			}),
		).toBe(true);
		expect(
			matchesApprovedDryRun({
				...input,
				dryRun: observedRun,
				preflight: {
					...observed,
					issueSnapshot: { ...snapshot, body: "edited body" },
				},
			}),
		).toBe(false);
		expect(
			matchesApprovedDryRun({
				...input,
				dryRun: observedRun,
				preflight: {
					...observed,
					issueSnapshot: { ...snapshot, title: "edited title" },
				},
			}),
		).toBe(false);

		expect(
			matchesApprovedDryRun({
				...input,
				dryRun,
				policy: basePolicy({ id: "policy-2" }),
			}),
		).toBe(false);
		for (const changed of [
			{ ...payload, owner: "other" },
			{ ...payload, repo: "other" },
			{ ...payload, body: "Changed" },
			{ ...payload, labels: ["other"] },
		]) {
			expect(
				matchesApprovedDryRun({ ...input, dryRun, payload: changed }),
			).toBe(false);
		}
	});
	test("rejects a changed Vercel project name", () => {
		const vercel: VercelRedeployExecutionPayload = {
			provider: "Vercel",
			actionKey: "vercel.redeploy",
			projectId: "project-1",
			projectName: "approved",
			scopeType: "Team",
			targetEnvironment: "Production",
			deploymentId: "deployment-1",
			deploymentUrl: "https://example.com",
			deploymentReadyState: "READY",
		};
		const original = {
			...input,
			actionKey: "vercel.redeploy",
			payload: vercel,
			preflight: undefined,
		};
		const run = baseExecution({
			mode: "Dry Run",
			provider: "Vercel",
			actionKey: "vercel.redeploy",
			reconcileStatus: "Not Needed",
			idempotencyKey: bindDryRunReceipt(
				computeDryRunApprovalKey(original),
				"execution-1",
			),
		});
		expect(matchesApprovedDryRun({ ...original, dryRun: run })).toBe(true);
		expect(
			matchesApprovedDryRun({
				...original,
				dryRun: run,
				payload: { ...vercel, deploymentUrl: "https://changed.example" },
			}),
		).toBe(false);
		expect(
			matchesApprovedDryRun({
				...original,
				dryRun: run,
				payload: { ...vercel, projectName: "changed" },
			}),
		).toBe(false);
	});
});

describe("action runner hardening", () => {
	test("skips duplicate successful live executions", () => {
		const policy = basePolicy();
		const request = baseRequest({
			executionIntent: "Ready for Live",
		});
		const decision = evaluateActionRunnerDecision({
			request,
			policies: [policy],
			executions: [
				baseExecution({
					mode: "Live",
					status: "Succeeded",
					idempotencyKey: "dup-key",
				}),
			],
			mode: "live",
			actionKey: "github.create_issue",
			idempotencyKey: "dup-key",
		});

		expect(decision).toEqual({
			status: "Skipped",
			notes: "A successful live execution already exists.",
		});
	});

	test("skips live execution when validation blockers remain", () => {
		const decision = evaluateActionRunnerDecision({
			request: baseRequest({
				executionIntent: "Ready for Live",
			}),
			policies: [basePolicy()],
			executions: [],
			mode: "live",
			actionKey: "github.create_issue",
			validationNotes: ["Request is not approved."],
		});

		expect(decision).toEqual({
			status: "Skipped",
			notes: "Request is not approved.",
		});
	});

	test("skips live execution when the request is not marked ready for live", () => {
		const decision = evaluateActionRunnerDecision({
			request: baseRequest({
				executionIntent: "Dry Run",
			}),
			policies: [basePolicy()],
			executions: [],
			mode: "live",
			actionKey: "github.create_issue",
		});

		expect(decision).toEqual({
			status: "Skipped",
			notes: "Request is not marked Ready for Live.",
		});
	});

	test("skips requests missing a supported linked policy", () => {
		const unsupportedPolicy = basePolicy({
			title: "vercel.pause_deployment",
		});
		const decision = evaluateActionRunnerDecision({
			request: baseRequest(),
			policies: [unsupportedPolicy],
			executions: [],
			mode: "dry-run",
		});

		expect(decision).toEqual({
			status: "Skipped",
			notes: "Missing supported linked policy.",
		});
	});

	test("summarizes mixed batch results cleanly", () => {
		const results = [
			{ requestId: "request-1", status: "Succeeded" },
			{
				requestId: "request-2",
				status: "Skipped",
				notes: "Policy blocked until validation passes.",
			},
			{ requestId: "request-3", status: "Failed", notes: "boom" },
		] satisfies ActionRunnerResult[];
		const summary = summarizeActionRunnerResults(results);

		expect(summary).toEqual({
			recordsUpdated: 1,
			recordsSkipped: 1,
			failureCount: 1,
		});
		expect(deriveActionRunnerSummaryStatus(results)).toBe("partial");
		expect(deriveActionRunnerWarningCategories(results)).toEqual(
			expect.arrayContaining(["partial_success", "validation_gap"]),
		);
		expect(deriveActionRunnerFailureCategories(results)).toEqual([
			"provider_error",
		]);
	});

	test("classifies provider failures for stable operator output", () => {
		const failure = classifyActionRunnerFailure(
			new Error("Permission Failure: forbidden"),
		);

		expect(failure.failureNotes).toContain("Permission Failure");
		expect(failure.failureClassification).toBe("Permission Failure");
	});

	test("treats all-failed batches as failed without warning categories", () => {
		const results = [
			{ requestId: "request-1", status: "Failed", notes: "provider down" },
			{ requestId: "request-2", status: "Failed", notes: "provider down" },
		] satisfies ActionRunnerResult[];

		expect(deriveActionRunnerSummaryStatus(results)).toBe("failed");
		expect(deriveActionRunnerWarningCategories(results)).toBeUndefined();
		expect(deriveActionRunnerFailureCategories(results)).toEqual([
			"provider_error",
		]);
	});

	test("keeps duplicate suppression and policy blocks stable in the same batch", () => {
		const results = [
			{
				requestId: "request-1",
				status: "Skipped",
				notes: "A successful live execution already exists.",
			},
			{
				requestId: "request-2",
				status: "Skipped",
				notes: "Policy blocked until approval is refreshed.",
			},
		] satisfies ActionRunnerResult[];

		expect(summarizeActionRunnerResults(results)).toEqual({
			recordsUpdated: 0,
			recordsSkipped: 2,
			failureCount: 0,
		});
		expect(deriveActionRunnerSummaryStatus(results)).toBe("completed");
		expect(deriveActionRunnerWarningCategories(results)).toEqual([
			"validation_gap",
		]);
		expect(deriveActionRunnerFailureCategories(results)).toBeUndefined();
	});
});

function basePolicy(
	overrides: Partial<ActionPolicyRecord> = {},
): ActionPolicyRecord {
	return {
		id: overrides.id ?? "policy-1",
		url: overrides.url ?? "https://notion.so/policy-1",
		title: overrides.title ?? "github.create_issue",
		provider: overrides.provider ?? "GitHub",
		mutationClass: overrides.mutationClass ?? "Issue",
		executionMode: overrides.executionMode ?? "Approved Live",
		identityType: overrides.identityType ?? "GitHub App",
		approvalRule: overrides.approvalRule ?? "Single Approval",
		dryRunRequired: overrides.dryRunRequired ?? true,
		rollbackRequired: overrides.rollbackRequired ?? false,
		defaultExpiryHours: overrides.defaultExpiryHours ?? 72,
		allowedSources: overrides.allowedSources ?? ["Manual"],
		notes: overrides.notes ?? "",
	};
}

function baseRequest(
	overrides: Partial<ActionRequestRecord> = {},
): ActionRequestRecord {
	return {
		id: overrides.id ?? "request-1",
		url: overrides.url ?? "https://notion.so/request-1",
		title: overrides.title ?? "Create issue",
		localProjectIds: overrides.localProjectIds ?? ["project-1"],
		policyIds: overrides.policyIds ?? ["policy-1"],
		targetSourceIds: overrides.targetSourceIds ?? ["source-1"],
		status: overrides.status ?? "Approved",
		sourceType: overrides.sourceType ?? "Manual",
		recommendationRunIds: overrides.recommendationRunIds ?? [],
		weeklyReviewIds: overrides.weeklyReviewIds ?? [],
		requestedByIds: overrides.requestedByIds ?? [],
		approverIds: overrides.approverIds ?? [],
		requestedAt: overrides.requestedAt ?? "2026-03-25",
		decidedAt: overrides.decidedAt ?? "2026-03-25",
		expiresAt: overrides.expiresAt ?? "2026-04-01",
		plannedPayloadSummary: overrides.plannedPayloadSummary ?? "Create an issue",
		payloadTitle: overrides.payloadTitle ?? "Create issue",
		payloadBody: overrides.payloadBody ?? "Body",
		targetNumber: overrides.targetNumber ?? 0,
		targetLabels: overrides.targetLabels ?? [],
		targetAssignees: overrides.targetAssignees ?? [],
		executionIntent: overrides.executionIntent ?? "Dry Run",
		latestExecutionIds: overrides.latestExecutionIds ?? [],
		latestExecutionStatus: overrides.latestExecutionStatus ?? "None",
		providerRequestKey: overrides.providerRequestKey ?? "request-1",
		approvalReason: overrides.approvalReason ?? "",
		executionNotes: overrides.executionNotes ?? "",
	};
}

function baseExecution(
	overrides: Partial<ExternalActionExecutionRecord> = {},
): ExternalActionExecutionRecord {
	return {
		id: overrides.id ?? "execution-1",
		url: overrides.url ?? "https://notion.so/execution-1",
		title: overrides.title ?? "Execution",
		actionRequestIds: overrides.actionRequestIds ?? ["request-1"],
		localProjectIds: overrides.localProjectIds ?? ["project-1"],
		policyIds: overrides.policyIds ?? ["policy-1"],
		targetSourceIds: overrides.targetSourceIds ?? ["source-1"],
		provider: overrides.provider ?? "GitHub",
		actionKey: overrides.actionKey ?? "github.create_issue",
		mode: overrides.mode ?? "Live",
		status: overrides.status ?? "Succeeded",
		idempotencyKey: overrides.idempotencyKey ?? "key-1",
		executedAt: overrides.executedAt ?? "2026-03-25",
		createdAt: overrides.createdAt ?? "2026-03-25",
		providerResultKey: overrides.providerResultKey ?? "",
		providerUrl: overrides.providerUrl ?? "",
		issueNumber: overrides.issueNumber ?? 0,
		commentId: overrides.commentId ?? "",
		labelDeltaSummary: overrides.labelDeltaSummary ?? "",
		assigneeDeltaSummary: overrides.assigneeDeltaSummary ?? "",
		responseClassification: overrides.responseClassification ?? "Success",
		reconcileStatus: overrides.reconcileStatus ?? "Pending",
		responseSummary: overrides.responseSummary ?? "",
		failureNotes: overrides.failureNotes ?? "",
		compensationPlan: overrides.compensationPlan ?? "",
	};
}
