import { afterEach, describe, expect, test, vi } from "vitest";
import {
	computeActuationExecutionKey,
	ProviderRejectionError,
	ProviderSetupError,
} from "../src/notion/local-portfolio-actuation.js";
import {
	bindDryRunReceipt,
	computeDryRunApprovalKey,
} from "../src/notion/actuation-approval.js";
import { runActionDryRunCommand } from "../src/notion/action-dry-run.js";
import {
	matchesApprovedDryRun,
	runActionRunnerCommand,
} from "../src/notion/action-runner.js";

const state = vi.hoisted(() => ({
	createAudit: vi.fn(),
	patches: vi.fn(),
	queries: vi.fn(),
	revoked: false,
	changedPreflight: false,
	lateRevoked: false,
	problem: false,
	configChanged: false,
	readError: false,
	audited: false,
	request: {} as Record<string, unknown>,
	policy: {} as Record<string, unknown>,
	source: {} as Record<string, unknown>,
	dryRun: {} as Record<string, unknown>,
	dispatch: vi.fn(),
	auditUpdate: vi.fn(),
	summary: vi.fn(),
	outcomeFailed: false,
	claims: new Set<string>(),
	otherExecution: {} as Record<string, unknown>,
	request2: {} as Record<string, unknown>,
	dryRun2: {} as Record<string, unknown>,
	times: [] as number[],
	scenario: "",
	preflight: vi.fn(),
	packet: vi.fn(),
	patch: vi.fn(),
	markdown: "",
	auditMarkdown: "",
	draftRecord: {} as Record<string, unknown>,
	draftRecords: {} as Record<string, Record<string, unknown>>,
	currentAuditId: "audit",
	auditCount: 0,
	auditStatusWrites: 0,
	packetWritten: false,
}));

vi.mock("../src/notion/preview-receipt.js", () => ({
	localPreviews: {
		matches: async () => state.scenario !== "forged approval",
		consume: async () => state.scenario !== "forged approval",
		invalidate: async () => "generation",
		finalize: vi.fn(),
	},
}));
vi.mock("../src/notion/live-action-claim.js", () => ({
	claimLiveAction: async (key: string) => {
		if (state.claims.has(key)) return undefined;
		state.claims.add(key);
		return {
			release: async () => {
				if (
					state.scenario === "batch release fails" &&
					state.dispatch.mock.calls.length === 1
				) {
					throw new Error("synthetic claim release failure");
				}
				state.claims.delete(key);
			},
		};
	},
}));
vi.mock("../src/cli/context.js", () => ({
	resolveRequiredNotionToken: () => "synthetic",
}));
vi.mock("../src/cli/command-summary.js", () => ({
	recordCommandOutputSummary: state.summary,
}));
vi.mock("../src/notion/notion-sdk.js", () => ({
	createNotionSdkClient: () => ({}),
}));
vi.mock("../src/notion/direct-notion-client.js", () => ({
	DirectNotionClient: class {
		async retrievePagePropertyItems() {
			return {
				relationIds: [
					"11111111111141118111111111111111",
					"22222222222242228222222222222222",
				],
				hasMore: false,
			};
		}
		async retrieveDataSource() {
			return { titlePropertyName: "Name" };
		}
		async createPageWithMarkdown(input: {
			markdown: string;
			properties: Record<string, unknown>;
		}) {
			state.createAudit(input);
			state.auditMarkdown = input.markdown;
			state.auditCount += 1;
			state.currentAuditId =
				(state.scenario === "audit changed during dispatch" ||
					state.scenario === "started audit mismatch during dispatch" ||
					state.scenario === "audit changed during packet" ||
					state.scenario.startsWith("receipt ") ||
					state.scenario === "started URL edit during dispatch" ||
					state.scenario === "audit reconcile changed during packet") &&
				state.auditCount > 1
					? "recovery"
					: state.scenario.startsWith("batch")
						? `audit-${state.auditCount}`
						: "audit";
			if (state.scenario === "batch dry incomplete" && !state.audited) {
				state.request = {
					...state.request,
					properties: {
						"Requested By": {
							type: "people",
							people: Array.from({ length: 25 }, (_, i) => ({ id: String(i) })),
						},
						Approver: { type: "people", people: [{ id: "approver" }] },
					},
				};
			}
			if (state.scenario === "batch dry edit" && !state.audited) {
				state.request = { ...state.request, approvalReason: "edited" };
			}
			state.audited = true;
			if (state.currentAuditId !== "recovery")
				this.applyRecord({
					pageId: state.currentAuditId,
					properties: input.properties,
				});
			return { id: state.currentAuditId, url: "synthetic" };
		}
		async retrievePageState(id: string) {
			if (
				id === "request-2" &&
				state.scenario === "batch second read fails" &&
				state.dispatch.mock.calls.length
			)
				throw new Error("synthetic refresh failure");
			if (id === "request-2")
				return { ...state.request2, parentDataSourceId: "requests" };
			if (id === "dry-2")
				return { ...state.dryRun2, parentDataSourceId: "executions" };
			if (id.startsWith("audit")) {
				const record = state.draftRecords[id] ?? state.draftRecord;
				const relation = (ids: unknown) => ({
					type: "relation",
					relation: ((ids as string[] | undefined) ?? []).map((relatedId) => ({
						id: relatedId,
					})),
				});
				const select = (name: unknown) => ({
					type: "select",
					select: name ? { name } : null,
				});
				const richText = (content: unknown) => ({
					type: "rich_text",
					rich_text: content
						? [{ type: "text", text: { content: String(content) } }]
						: [],
				});
				return {
					parentDataSourceId:
						["standalone audit changed", "refresh audit conflict"].includes(
							state.scenario,
						) && state.audited
							? "moved"
							: "executions",
					properties: {
						"Action Request": relation(record.actionRequestIds),
						"Local Project": relation(record.localProjectIds),
						Policy: relation(record.policyIds),
						"Target Source": relation(record.targetSourceIds),
						Provider: select(record.provider),
						Mode: select(record.mode),
						Status: select(record.status),
						"Action Key": richText(record.actionKey),
						"Idempotency Key": richText(record.idempotencyKey),
						"Provider Result Key": richText(record.providerResultKey),
						"Issue Number": {
							type: "number",
							number: record.issueNumber || null,
						},
						"Comment ID": richText(record.commentId),
						"Response Classification": select(record.responseClassification),
						"Reconcile Status": select(record.reconcileStatus),
					},
					archived: state.scenario === "archived draft" && state.audited,
					...record,
					...(state.scenario === "started URL edit"
						? { providerUrl: "https://edited.invalid" }
						: {}),
					...(state.scenario === "started comment edit"
						? { commentId: "edited" }
						: {}),
					...(state.scenario === "started issue edit"
						? { issueNumber: 314 }
						: {}),
					...(state.scenario === "started URL edit during dispatch" &&
					state.dispatch.mock.calls.length
						? { providerUrl: "https://edited.invalid" }
						: {}),
					...(state.scenario === "changed draft" && state.audited
						? { status: "Failed" }
						: {}),
					...(["batch dry audit changed", "refresh audit conflict"].includes(
						state.scenario,
					) && state.audited
						? { status: "Failed" }
						: {}),
					...(state.scenario === "batch dry terminal audit changed" &&
					id === "audit-1" &&
					state.auditStatusWrites > 1
						? { status: "Failed" }
						: {}),
					...(state.scenario === "completed draft" && state.audited
						? { status: "Compensation Needed" }
						: {}),
					...(state.scenario === "audit changed and read failed" &&
					state.audited
						? { status: "Compensation Needed" }
						: {}),
					...(state.scenario === "target changed draft" && state.audited
						? { targetSourceIds: ["other-source"] }
						: {}),
					...(state.scenario === "started audit mismatch before dispatch" &&
					state.audited
						? { reconcileStatus: "Mismatch" }
						: {}),
					...(state.scenario ===
						"standalone audit project changed during packet" && state.audited
						? { localProjectIds: ["other-project"] }
						: {}),
					...((state.scenario === "audit changed during dispatch" ||
						state.scenario === "audit changed during packet") &&
					state.dispatch.mock.calls.length > 0
						? { status: "Compensation Needed" }
						: {}),
				};
			}
			if (
				(id === state.request.id ||
					id === state.request2.id ||
					id === "request-1") &&
				state.audited &&
				state.readError
			)
				throw new Error("synthetic read failure");
			if (id === state.request.id || id === "request-1")
				return {
					parentDataSourceId:
						state.scenario === "wrong parent" && state.audited
							? "wrong"
							: "requests",
					archived: state.scenario === "archived" && state.audited,
					...state.request,
					...(state.scenario === "whitespace title"
						? { title: "Release " }
						: {}),
					...(state.audited && state.scenario === "approval reason changed"
						? { approvalReason: "new reason" }
						: {}),
					...(state.audited && state.scenario === "incomplete requester"
						? {
								properties: {
									"Requested By": {
										type: "people",
										people: Array.from({ length: 25 }, (_, i) => ({
											id: String(i),
										})),
									},
									Approver: {
										type: "people",
										people: [{ id: "later-approver" }],
									},
								},
							}
						: {}),
					...(state.audited &&
					(state.revoked ||
						(state.lateRevoked && state.preflight.mock.calls.length >= 2) ||
						(state.scenario === "packet request changed" &&
							state.packetWritten))
						? { status: "Rejected" }
						: {}),
					...(state.audited && state.problem
						? { latestExecutionStatus: "Problem" }
						: {}),
					...(state.audited &&
					state.scenario === "target appended after dry run"
						? { targetSourceIds: ["source-1", "other-source"] }
						: {}),
				};
			if (id === state.request2.id)
				return { parentDataSourceId: "requests", ...state.request2 };
			if (id === state.policy.id || id === "policy-1")
				return { ...state.policy, parentDataSourceId: "policies" };
			if (id === "policy-2")
				return {
					...state.policy,
					id: "policy-2",
					parentDataSourceId: "policies",
				};
			if (id === state.source.id || id === "source-1")
				return { ...state.source, parentDataSourceId: "sources" };
			if (id === "dry-1")
				return { ...state.dryRun, parentDataSourceId: "executions" };
			throw new Error("unexpected synthetic page");
		}
		async readPageMarkdown(id: string) {
			if (state.scenario.startsWith("ambiguous") && id === "request-1")
				return {
					markdown:
						"<!-- codex:notion-actuation-packet:start -->\none\n<!-- codex:notion-actuation-packet:start -->\ntwo\n<!-- codex:notion-actuation-packet:end -->",
				};
			if (
				state.scenario.includes("packet interleave") ||
				state.scenario === "packet request changed"
			)
				return { markdown: state.markdown };
			if (
				(state.scenario === "batch packet failure" ||
					state.scenario === "batch dry packet failure") &&
				id === "request-1"
			)
				throw new Error("synthetic packet failure");
			if (state.scenario === "packet failed")
				throw new Error("synthetic packet failure");
			return { markdown: "" };
		}
		async patchPageMarkdown(input: {
			pageId: string;
			command: string;
			newMarkdown?: string;
			contentUpdates?: Array<{ oldStr: string; newStr: string }>;
		}) {
			state.patch(input);
			if (
				input.pageId === "request-1" &&
				(input.command === "update_content" ||
					input.command === "insert_content")
			) {
				state.packetWritten = true;
				if (state.scenario === "batch dry audit changed during packet") {
					state.draftRecords["audit-1"] = {
						...state.draftRecords["audit-1"],
						status: "Failed",
					};
				}
				if (state.scenario === "audit reconcile changed during packet") {
					state.draftRecord = {
						...state.draftRecord,
						reconcileStatus: "Mismatch",
					};
					state.draftRecords.audit = state.draftRecord;
				}
				if (state.scenario === "rejection race")
					state.draftRecords.audit = {
						...state.draftRecord,
						reconcileStatus: "Mismatch",
					};
				if (state.scenario === "webhook confirms during packet") {
					state.draftRecord = {
						...state.draftRecord,
						reconcileStatus: "Confirmed",
					};
					state.draftRecords.audit = state.draftRecord;
				}
				if (
					state.scenario === "receipt issue number changed during packet" ||
					state.scenario === "receipt comment id changed during packet" ||
					state.scenario.startsWith("receipt provider URL")
				) {
					state.draftRecord = {
						...state.draftRecord,
						...(state.scenario === "receipt issue number changed during packet"
							? { issueNumber: 99 }
							: state.scenario === "receipt comment id changed during packet"
								? { commentId: "changed-comment" }
								: { providerUrl: "https://changed.invalid/resource" }),
					};
					state.draftRecords.audit = state.draftRecord;
					if (
						state.scenario === "receipt provider URL changed then packet failed"
					)
						throw new Error("packet failed");
				}
				if (
					state.scenario === "standalone audit project changed during packet"
				) {
					state.draftRecord = {
						...state.draftRecord,
						localProjectIds: ["other-project"],
					};
					state.draftRecords.audit = state.draftRecord;
				}
				if (state.scenario === "audit changed during packet") {
					state.draftRecord = {
						...state.draftRecord,
						status: "Compensation Needed",
					};
					state.draftRecords.audit = state.draftRecord;
				}
			}
			if (input.pageId === "audit" && input.command === "insert_content") {
				state.auditMarkdown = input.newMarkdown + "\n\n" + state.auditMarkdown;
			}
			if (
				!state.scenario.includes("packet interleave") &&
				state.scenario !== "packet request changed"
			)
				return;
			if (state.scenario.includes("packet interleave")) {
				state.markdown = state.markdown.replace(
					"Original paragraph",
					"Edited paragraph",
				);
			}
			if (input.command === "update_content") {
				for (const update of input.contentUpdates ?? []) {
					state.markdown = state.markdown.replace(update.oldStr, update.newStr);
				}
			} else if (input.command === "insert_content") {
				state.markdown += "\n\n" + input.newMarkdown;
			} else {
				throw new Error("Full-page replacement is forbidden.");
			}
		}
		async updatePageProperties(input: unknown) {
			state.patches(input);
			this.applyRecord(input);
		}
		applyRecord(input: unknown) {
			state.auditUpdate(input);
			const updateInput = input as {
				pageId?: string;
				properties?: Record<string, unknown>;
			};
			if (
				updateInput.pageId?.startsWith("audit") &&
				updateInput.properties?.Status
			) {
				state.auditStatusWrites += 1;
				if (
					state.scenario === "outcome failed twice" &&
					state.auditStatusWrites > 1
				)
					throw new Error("write refused");
				const previous = state.draftRecords[updateInput.pageId] ?? {};
				const draftRecord = {
					...previous,
					id: updateInput.pageId,
					mode:
						(
							updateInput.properties.Mode as
								{ select?: { name?: string } } | undefined
						)?.select?.name ??
						previous.mode ??
						"Live",
					status:
						(updateInput.properties.Status as { select?: { name?: string } })
							.select?.name ?? previous.status,
					actionRequestIds: (
						updateInput.properties["Action Request"] as
							{ relation?: Array<{ id: string }> } | undefined
					)?.relation?.map((item) => item.id) ??
						(previous.actionRequestIds as string[]) ?? ["request-1"],
					localProjectIds:
						(
							updateInput.properties["Local Project"] as
								{ relation?: Array<{ id: string }> } | undefined
						)?.relation?.map((item) => item.id) ??
						(previous.localProjectIds as string[]) ??
						[],
					policyIds:
						(
							updateInput.properties.Policy as
								{ relation?: Array<{ id: string }> } | undefined
						)?.relation?.map((item) => item.id) ??
						(previous.policyIds as string[]) ??
						[],
					targetSourceIds:
						(
							updateInput.properties["Target Source"] as
								{ relation?: Array<{ id: string }> } | undefined
						)?.relation?.map((item) => item.id) ??
						(previous.targetSourceIds as string[]) ??
						[],
					provider:
						(
							updateInput.properties.Provider as
								{ select?: { name?: string } } | undefined
						)?.select?.name ?? previous.provider,
					actionKey:
						(
							updateInput.properties["Action Key"] as
								| { rich_text?: Array<{ text?: { content?: string } }> }
								| undefined
						)?.rich_text?.[0]?.text?.content ?? previous.actionKey,
					idempotencyKey:
						(
							updateInput.properties["Idempotency Key"] as
								| { rich_text?: Array<{ text?: { content?: string } }> }
								| undefined
						)?.rich_text?.[0]?.text?.content ??
						(previous.idempotencyKey as string) ??
						"",
					providerResultKey:
						(
							updateInput.properties["Provider Result Key"] as
								| { rich_text?: Array<{ text?: { content?: string } }> }
								| undefined
						)?.rich_text?.[0]?.text?.content ??
						(previous.providerResultKey as string) ??
						"",
					responseClassification:
						(
							updateInput.properties["Response Classification"] as
								{ select?: { name?: string } } | undefined
						)?.select?.name ?? previous.responseClassification,
					issueNumber:
						(
							updateInput.properties["Issue Number"] as
								{ number?: number | null } | undefined
						)?.number ??
						previous.issueNumber ??
						0,
					commentId:
						(
							updateInput.properties["Comment ID"] as
								| { rich_text?: Array<{ text?: { content?: string } }> }
								| undefined
						)?.rich_text?.[0]?.text?.content ??
						previous.commentId ??
						"",
					providerUrl:
						"Provider URL" in updateInput.properties
							? ((updateInput.properties["Provider URL"] as { url?: string })
									.url ?? "")
							: (previous.providerUrl ?? ""),
					reconcileStatus:
						(
							updateInput.properties["Reconcile Status"] as
								{ select?: { name?: string } } | undefined
						)?.select?.name ?? previous.reconcileStatus,
				};
				state.draftRecord = draftRecord;
				state.draftRecords[updateInput.pageId] = draftRecord;
				if (
					(
						updateInput.properties.Mode as
							{ select?: { name?: string } } | undefined
					)?.select?.name === "Dry Run" ||
					state.dryRun.id === updateInput.pageId
				) {
					state.dryRun = {
						...state.dryRun,
						id: updateInput.pageId,
						mode: "Dry Run",
						status: draftRecord.status,
						idempotencyKey: draftRecord.idempotencyKey,
						url: "synthetic",
						executedAt: new Date().toISOString(),
						responseClassification: "Success",
						reconcileStatus: "Not Needed",
						providerResultKey: "",
						providerUrl: "",
						issueNumber: 0,
						commentId: "",
						labelDeltaSummary: "",
						assigneeDeltaSummary: "",
						responseSummary: "Synthetic dry-run receipt.",
						failureNotes: "",
					};
				}
			}
			if (
				(updateInput.pageId === state.request.id ||
					updateInput.pageId === state.request2.id ||
					updateInput.pageId === "request-1") &&
				updateInput.properties
			) {
				const isSecondRequest = updateInput.pageId === state.request2.id;
				const currentRequest = isSecondRequest ? state.request2 : state.request;
				const properties = updateInput.properties;
				if (
					state.scenario === "refresh audit conflict" &&
					"Latest Execution" in properties
				)
					throw new Error("foreign audit");
				const richTextContents = (name: string, fallback: string) => {
					if (!(name in properties)) return fallback;
					const value = properties[name] as {
						rich_text?: Array<{ text?: { content?: string } }>;
					};
					return value.rich_text?.[0]?.text?.content ?? "";
				};
				const updatedRequest = {
					...currentRequest,
					latestExecutionIds:
						(
							properties["Latest Execution"] as
								{ relation?: Array<{ id: string }> } | undefined
						)?.relation?.map((item) => item.id) ??
						currentRequest.latestExecutionIds,
					latestExecutionStatus:
						(
							properties["Latest Execution Status"] as
								{ select?: { name?: string } } | undefined
						)?.select?.name ?? currentRequest.latestExecutionStatus,
					executionIntent:
						(
							properties["Execution Intent"] as
								{ select?: { name?: string } } | undefined
						)?.select?.name ?? currentRequest.executionIntent,
					providerRequestKey: richTextContents(
						"Provider Request Key",
						(currentRequest.providerRequestKey as string | undefined) ?? "",
					),
					executionNotes: richTextContents(
						"Execution Notes",
						(currentRequest.executionNotes as string | undefined) ?? "",
					),
				};
				if (isSecondRequest) state.request2 = updatedRequest;
				else state.request = updatedRequest;
			}
			if (
				state.scenario === "rejection twice" &&
				(input as { pageId?: string }).pageId === "request-1"
			) {
				state.request = {
					...state.request,
					executionIntent: "Dry Run",
					latestExecutionStatus: "Problem",
					latestExecutionIds: ["audit"],
				};
			}
			const update = input as {
				pageId?: string;
				properties?: { Status?: { select?: { name?: string } } };
			};
			if (
				(state.scenario === "outcome failed" ||
					state.scenario === "outcome failed twice") &&
				(state.scenario === "outcome failed twice" || !state.outcomeFailed) &&
				update.pageId === "audit" &&
				(update.properties?.Status?.select?.name === "Succeeded" ||
					(state.scenario === "outcome failed twice" &&
						update.properties?.Status?.select?.name === "Compensation Needed"))
			) {
				state.outcomeFailed = true;
				throw new Error("synthetic audit failure");
			}
		}
	},
}));
vi.mock("../src/notion/local-portfolio-control-tower.js", async (original) => ({
	...(await original<
		typeof import("../src/notion/local-portfolio-control-tower.js")
	>()),
	loadLocalPortfolioControlTowerConfig: async () => ({
		phase6Governance: {
			actionRequests: { dataSourceId: "requests" },
			policies: { dataSourceId: "policies" },
		},
		phase5ExternalSignals: { sources: { dataSourceId: "sources" } },
		...(state.scenario.startsWith("batch")
			? {
					phase7Actuation: {
						runnerLimits: {
							maxLivePerRun:
								state.scenario === "batch limit change" &&
								state.dispatch.mock.calls.length
									? 1
									: 2,
							minSecondsBetweenWrites: 0.03,
						},
					},
				}
			: {}),
	}),
}));
vi.mock(
	"../src/notion/local-portfolio-control-tower-live.js",
	async (original) => ({
		...(await original<
			typeof import("../src/notion/local-portfolio-control-tower-live.js")
		>()),
		fetchAllPages: async (
			_sdk: unknown,
			id: string,
			_optionsName: string,
			options?: { filter?: unknown },
		) => {
			state.queries(id, options?.filter);
			if (id === "requests" && state.audited && state.readError)
				throw new Error("synthetic read failure");
			if (
				id === "requests" &&
				state.scenario.startsWith("batch") &&
				state.scenario !== "batch dry multiple targets"
			)
				return [state.request, state.request2];
			if (id === "requests")
				return [
					{
						...state.request,
						...(state.audited &&
						(state.revoked ||
							(state.lateRevoked && state.preflight.mock.calls.length >= 2))
							? { status: "Rejected" }
							: {}),
						...(state.audited && state.problem
							? { latestExecutionStatus: "Problem" }
							: {}),
						...(state.audited &&
						state.scenario === "target appended after dry run"
							? { targetSourceIds: ["source-1", "other-source"] }
							: {}),
					},
				];
			if (id === "policies")
				return state.scenario === "standalone two policies"
					? [state.policy, { ...state.policy, id: "policy-2" }]
					: [state.policy];
			if (id === "sources") return [state.source];
			if (id === "executions" && state.scenario.startsWith("batch"))
				return [state.dryRun, state.dryRun2];
			if (id === "executions")
				return (state.audited && state.scenario === "other success") ||
					[
						"unrelated audit relation read fails",
						"unresolved other payload",
					].includes(state.scenario)
					? [state.dryRun, state.otherExecution]
					: [state.dryRun];
			throw new Error("unexpected synthetic datasource");
		},
		hydrateCompleteRelationProperties: async (
			_api: unknown,
			pages: unknown[],
		) => {
			if (
				state.scenario === "unrelated audit relation read fails" &&
				pages.some((page) => (page as { id?: string }).id === "other")
			)
				throw new Error("synthetic unrelated relation read failure");
			return state.scenario.includes("paginated") ||
				state.scenario.includes("multi-page")
				? (
						await original<
							typeof import("../src/notion/local-portfolio-control-tower-live.js")
						>()
					).hydrateCompleteRelationProperties(_api as never, pages as never)
				: pages;
		},
	}),
);
vi.mock(
	"../src/notion/local-portfolio-governance-live.js",
	async (original) => ({
		...(await original<
			typeof import("../src/notion/local-portfolio-governance-live.js")
		>()),
		toActionRequestRecord: (page: Record<string, unknown>) => {
			const record = { ...page };
			delete record.parentDataSourceId;
			delete record.archived;
			return record;
		},
		toActionPolicyRecord: (page: unknown) => page,
	}),
);
vi.mock(
	"../src/notion/local-portfolio-external-signals-live.js",
	async (original) => ({
		...(await original<
			typeof import("../src/notion/local-portfolio-external-signals-live.js")
		>()),
		toExternalSignalSourceRecord: (page: unknown) => page,
	}),
);
vi.mock("../src/notion/local-portfolio-actuation-live.js", async (original) => {
	const module =
		await original<
			typeof import("../src/notion/local-portfolio-actuation-live.js")
		>();
	return {
		...module,
		toExternalActionExecutionRecord: (page: unknown) =>
			(page as { properties?: unknown; id?: string }).properties &&
			!String((page as { id?: string }).id).startsWith("audit")
				? module.toExternalActionExecutionRecord(page as never)
				: page,
	};
});
vi.mock("../src/notion/local-portfolio-actuation.js", async (original) => ({
	...(await original<
		typeof import("../src/notion/local-portfolio-actuation.js")
	>()),
	requirePhase7Actuation: () => ({
		executions: { dataSourceId: "executions" },
		runnerLimits: state.scenario.startsWith("batch")
			? {
					maxLivePerRun: ["batch stale first", "batch bounded"].includes(
						state.scenario,
					)
						? 1
						: 2,
					minSecondsBetweenWrites: 0.03,
				}
			: {
					maxLivePerRun: state.scenario === "fractional config" ? 0.5 : 1,
					minSecondsBetweenWrites: 0,
				},
	}),
	loadLocalPortfolioActuationTargetConfig: async () => ({
		removed: state.audited && state.configChanged,
	}),
	resolveActuationTarget: () => ({ source: state.source }),
	fetchVercelRollbackPreflight: async () => ({
		rollbackCandidate: { deploymentId: "vercel-deployment" },
	}),
	buildVercelRollbackExecutionPayload: () => ({
		provider: "Vercel",
		actionKey: "vercel.rollback",
		projectId: "vercel-project",
		deploymentId: "vercel-deployment",
	}),
	executeVercelRollback: async (...args: unknown[]) => {
		state.dispatch(...args);
		return {
			executionStatus: "Compensation Needed",
			providerResultKey: "vercel-project:vercel-deployment",
			providerUrl: "https://deployment.invalid",
			issueNumber: 0,
			commentId: "",
			labelDeltaSummary: "",
			assigneeDeltaSummary: "",
			responseClassification: "Verification Failure",
			reconcileStatus: "Mismatch",
			responseSummary: "Synthetic rollback mismatch.",
		};
	},
	buildGitHubExecutionPayload: () => ({
		provider: "GitHub",
		actionKey: "github.create_issue",
		owner: "example",
		repo: "project",
		title: "Title",
		body: "Body",
		labels: [],
		assignees: [],
	}),
	fetchGitHubActionPreflight: async () => {
		state.preflight();
		if (
			state.scenario === "batch preflight limit" ||
			(state.scenario === "batch late limit" && state.audited)
		)
			throw new ProviderRejectionError(429);
		if (state.scenario === "standalone withdrawn")
			state.request = { ...state.request, executionIntent: "Dry Run" };
		return {
			titleWillChange: false,
			bodyWillChange: false,
			labelsToAdd: state.audited && state.changedPreflight ? ["changed"] : [],
			assigneesToAdd: [],
		};
	},
	describeGitHubActionPreflight: () => ["synthetic preflight evidence"],
	evaluateActionRequestReadiness: (input: {
		request: { executionIntent: string };
	}) =>
		(state.scenario.endsWith(" refresh") &&
			input.request.executionIntent === "Ready for Live") ||
		state.scenario === "expired dry run timestamp changed"
			? ["A fresh successful dry run is required before live execution."]
			: [],
	computePostDryRunReadiness: (input: { preflightNotes: string[] }) =>
		input.preflightNotes.length > 0
			? {
					executionIntent: "Dry Run",
					latestExecutionStatus: "Problem",
					providerRequestKey: "",
					notes: input.preflightNotes,
				}
			: {
					executionIntent: "Ready for Live",
					latestExecutionStatus: "Dry Run Passed",
					providerRequestKey: "",
					notes: [],
				},
	executeGitHubAction: async (...args: unknown[]) => {
		if (state.scenario === "token failed") throw new ProviderSetupError();
		state.times.push(Date.now());
		state.dispatch(...args);
		if (state.scenario === "audit changed during dispatch") {
			state.draftRecord = {
				...state.draftRecord,
				status: "Compensation Needed",
			};
			state.draftRecords.audit = state.draftRecord;
		}
		if (state.scenario === "started audit mismatch during dispatch") {
			state.draftRecord = {
				...state.draftRecord,
				reconcileStatus: "Mismatch",
			};
			state.draftRecords.audit = state.draftRecord;
		}
		if (
			state.scenario === "partial receipt" ||
			state.scenario === "batch followup rate"
		) {
			return {
				executionStatus: "Compensation Needed",
				providerResultKey: "project:deployment",
				providerUrl: "https://deployment.invalid",
				issueNumber: 0,
				commentId: "",
				labelDeltaSummary: "",
				assigneeDeltaSummary: "",
				responseClassification:
					state.scenario === "batch followup rate"
						? "Rate Limited"
						: "Verification Failure",
				reconcileStatus: "Pending",
				responseSummary: "Follow-up failed.",
			};
		}
		if (state.scenario.startsWith("missing "))
			throw new ProviderRejectionError(Number(state.scenario.slice(-3)));
		if (state.scenario === "rejection race")
			throw new ProviderRejectionError(404);
		if (
			state.scenario === "batch rate limit" ||
			state.scenario === "rate limited twice"
		)
			throw new ProviderRejectionError(429);
		if (state.scenario === "rejection twice")
			throw new ProviderRejectionError(422);
		if (state.scenario === "changed during dispatch") state.revoked = true;
		if (state.scenario === "lost response")
			throw new Error("synthetic timeout");
		return {
			executionStatus:
				state.scenario === "no operation" ? "Skipped" : "Succeeded",
			providerResultKey: "synthetic",
			providerUrl: "",
			issueNumber: 1,
			commentId: "",
			labelDeltaSummary: "",
			assigneeDeltaSummary: "",
			responseClassification: "Success",
			reconcileStatus:
				state.scenario === "webhook confirms during packet"
					? "Pending"
					: "Not Needed",
			responseSummary: "synthetic success",
		};
	},
	renderActuationPacketSection: (...args: unknown[]) => {
		state.packet(...args);
		if (state.scenario === "vercel mismatch packet failure")
			throw new Error("synthetic packet failure after Vercel mismatch");
		return "<!-- codex:notion-actuation-packet:start -->\nsynthetic packet\n<!-- codex:notion-actuation-packet:end -->";
	},
}));

afterEach(() => {
	vi.restoreAllMocks();
});
describe("outer action runner authorization revalidation", () => {
	test.each([
		["approved", false, false, false, false, false, false, 1],
		["live multi-page receipt", false, false, false, false, false, false, 1],
		["archived draft", false, false, false, false, false, false, 0],
		["changed draft", false, false, false, false, false, false, 0],
		["completed draft", false, false, false, false, false, false, 0],
		[
			"audit changed and read failed",
			false,
			false,
			false,
			false,
			false,
			true,
			0,
		],
		["target changed draft", false, false, false, false, false, false, 0],
		[
			"expired dry run timestamp changed",
			false,
			false,
			false,
			false,
			false,
			false,
			0,
		],
		[
			"target appended after dry run",
			false,
			false,
			false,
			false,
			false,
			false,
			0,
		],
		[
			"started audit mismatch before dispatch",
			false,
			false,
			false,
			false,
			false,
			false,
			0,
		],
		[
			"started audit mismatch during dispatch",
			false,
			false,
			false,
			false,
			false,
			false,
			1,
		],
		[
			"audit changed during dispatch",
			false,
			false,
			false,
			false,
			false,
			false,
			1,
		],
		[
			"audit changed during packet",
			false,
			false,
			false,
			false,
			false,
			false,
			1,
		],
		[
			"audit reconcile changed during packet",
			false,
			false,
			false,
			false,
			false,
			false,
			1,
		],
		[
			"webhook confirms during packet",
			false,
			false,
			false,
			false,
			false,
			false,
			1,
		],
		[
			"receipt issue number changed during packet",
			false,
			false,
			false,
			false,
			false,
			false,
			1,
		],
		[
			"receipt comment id changed during packet",
			false,
			false,
			false,
			false,
			false,
			false,
			1,
		],
		[
			"receipt provider URL changed then packet failed",
			false,
			false,
			false,
			false,
			false,
			false,
			1,
		],
		[
			"receipt provider URL changed during packet",
			false,
			false,
			false,
			false,
			false,
			false,
			1,
		],
		[
			"unrelated audit relation read fails",
			false,
			false,
			false,
			false,
			false,
			false,
			1,
		],
		[
			"vercel mismatch packet failure",
			false,
			false,
			false,
			false,
			false,
			false,
			1,
		],
		["whitespace title", false, false, false, false, false, false, 1],
		["approval reason changed", false, false, false, false, false, false, 0],
		["batch dry incomplete", false, false, false, false, false, false, 0],
		["batch dry multiple targets", false, false, false, false, false, false, 0],
		["batch stale first", false, false, false, false, false, false, 1],
		["batch dry packet failure", false, false, false, false, false, false, 0],
		[
			"batch dry audit changed during packet",
			false,
			false,
			false,
			false,
			false,
			false,
			0,
		],
		["batch dry audit changed", false, false, false, false, false, false, 0],
		[
			"batch dry terminal audit changed",
			false,
			false,
			false,
			false,
			false,
			false,
			0,
		],
		["standalone withdrawn", false, false, false, false, false, false, 0],
		["standalone audit changed", false, false, false, false, false, false, 0],
		[
			"standalone audit project changed during packet",
			false,
			false,
			false,
			false,
			false,
			false,
			0,
		],
		["standalone approved", false, false, false, false, false, false, 0],
		["standalone two policies", false, false, false, false, false, false, 0],
		["ambiguous packet", false, false, false, false, false, false, 0],
		["ambiguous runner packet", false, false, false, false, false, false, 0],
		["standalone paginated", false, false, false, false, false, false, 0],
		["dry paginated", false, false, false, false, false, false, 0],
		["batch second read fails", false, false, false, false, false, false, 1],
		["batch release fails", false, false, false, false, false, false, 2],
		["runner packet interleave", false, false, false, false, false, false, 1],
		[
			"standalone packet interleave",
			false,
			false,
			false,
			false,
			false,
			false,
			0,
		],
		["packet request changed", false, false, false, false, false, false, 0],
		["batch dry edit", false, false, false, false, false, false, 0],
		["incomplete requester", false, false, false, false, false, false, 0],
		["changed during dispatch", false, false, false, false, false, false, 1],
		["started URL edit", false, false, false, false, false, false, 0],
		["started issue edit", false, false, false, false, false, false, 0],
		["started comment edit", false, false, false, false, false, false, 0],
		[
			"started URL edit during dispatch",
			false,
			false,
			false,
			false,
			false,
			false,
			1,
		],
		["refresh audit conflict", false, false, false, false, false, false, 0],
		["rate limited twice", false, false, false, false, false, false, 1],
		["forged approval", false, false, false, false, false, false, 0],
		["batch preflight limit", false, false, false, false, false, false, 0],
		["batch late limit", false, false, false, false, false, false, 0],
		["edited projects", false, false, false, false, false, false, 0],
		["batch followup rate", false, false, false, false, false, false, 1],
		["unresolved other payload", false, false, false, false, false, false, 0],
		["batch rate limit", false, false, false, false, false, false, 1],
		["explicit refresh", false, false, false, false, false, false, 0],
		["standalone refresh", false, false, false, false, false, false, 0],
		["batch bounded", false, false, false, false, false, false, 1],
		["rejection race", false, false, false, false, false, false, 1],
		["copied receipt", false, false, false, false, false, false, 0],
		["fractional config", false, false, false, false, false, false, 0],
		["dry URL", false, false, false, false, false, false, 0],
		["dry comment", false, false, false, false, false, false, 0],
		["dry issue", false, false, false, false, false, false, 0],
		["missing 404", false, false, false, false, false, false, 1],
		["missing 410", false, false, false, false, false, false, 1],
		["rejection twice", false, false, false, false, false, false, 1],
		["partial receipt", false, false, false, false, false, false, 1],
		["outcome failed twice", false, false, false, false, false, false, 1],
		["revoked after audit", true, false, false, false, false, false, 0],
		[
			"preflight changed after audit",
			false,
			true,
			false,
			false,
			false,
			false,
			0,
		],
		["revoked during preflight", false, false, true, false, false, false, 0],
		["problem after audit", false, false, false, true, false, false, 0],
		["target config changed", false, false, false, false, true, false, 0],
		["read failed", false, false, false, false, false, true, 0],
		["other success", false, false, false, false, false, false, 0],
		["wrong parent", false, false, false, false, false, false, 0],
		["archived", false, false, false, false, false, false, 0],
		["packet failed", false, false, false, false, false, false, 1],
		["no operation", false, false, false, false, false, false, 1],
		["token failed", false, false, false, false, false, false, 0],
		["lost response", false, false, false, false, false, false, 1],
		["outcome failed", false, false, false, false, false, false, 1],
		["batch packet failure", false, false, false, false, false, false, 2],
		["batch limit change", false, false, false, false, false, false, 1],
	] as const)(
		"%s",
		async (
			_label,
			revoked,
			changedPreflight,
			lateRevoked,
			problem,
			configChanged,
			readError,
			expected,
		) => {
			state.scenario = _label;
			state.createAudit.mockClear();
			state.patches.mockClear();
			state.queries.mockClear();
			state.outcomeFailed = false;
			Object.assign(state, {
				revoked,
				changedPreflight,
				lateRevoked,
				problem,
				configChanged,
				readError,
			});
			state.audited = false;
			state.auditStatusWrites = 0;
			state.packetWritten = false;
			state.draftRecords = {};
			state.auditCount = 0;
			state.dispatch.mockClear();
			state.auditUpdate.mockClear();
			state.preflight.mockClear();
			state.summary.mockClear();
			state.packet.mockClear();
			state.patch.mockClear();
			state.markdown =
				"Original paragraph\n\n<!-- codex:notion-actuation-packet:start -->\nold packet\n<!-- codex:notion-actuation-packet:end -->";
			vi.spyOn(console, "log").mockImplementation(() => {});
			const request = {
				properties: {
					"Requested By": { type: "people", people: [{ id: "requester" }] },
					Approver: { type: "people", people: [{ id: "approver" }] },
					...(_label.includes("paginated")
						? {
								"Recommendation Run": {
									type: "relation",
									id: "recommendation",
									has_more: true,
									relation: [{ id: "11111111111141118111111111111111" }],
								},
							}
						: {}),
				},
				id: "request-1",
				title: _label === "whitespace title" ? "Release" : "Synthetic",
				url: "synthetic",
				status: "Approved",
				targetNumber: 0,
				executionIntent: _label.startsWith("batch dry")
					? "Dry Run"
					: "Ready for Live",
				latestExecutionStatus: "Dry Run Passed",
				policyIds:
					_label === "standalone two policies"
						? ["policy-1", "policy-2"]
						: [
								_label === "live multi-page receipt"
									? "44444444444444448444444444444444"
									: "policy-1",
							],
				localProjectIds:
					_label === "live multi-page receipt"
						? [
								"11111111111141118111111111111111",
								"22222222222242228222222222222222",
							]
						: ["project-1"],
				targetSourceIds:
					_label === "live multi-page receipt"
						? ["55555555555545558555555555555555"]
						: _label === "batch dry multiple targets"
							? ["source-1", "source-2"]
							: ["source-1"],
				latestExecutionIds: ["dry-1"],
			};
			const policy = {
				id:
					_label === "live multi-page receipt"
						? "44444444444444448444444444444444"
						: "policy-1",
				title:
					_label === "vercel mismatch packet failure"
						? "vercel.rollback"
						: "github.create_issue",
				allowedSources: [],
			};
			const payload = {
				provider: "GitHub",
				actionKey: "github.create_issue",
				owner: "example",
				repo: "project",
				title: "Title",
				body: "Body",
				labels: [],
				assignees: [],
			};
			const preflight = {
				titleWillChange: false,
				bodyWillChange: false,
				labelsToAdd: [],
				assigneesToAdd: [],
			};
			state.otherExecution = {
				id: "other",
				mode: "Live",
				status: "Succeeded",
				reconcileStatus: "Not Needed",
				idempotencyKey: computeActuationExecutionKey({
					requestId: request.id,
					actionKey: "github.create_issue",
					targetSourceId: request.targetSourceIds[0]!,
					mode: "Live",
					payload: payload as never,
				}),
			};
			if (_label === "unrelated audit relation read fails")
				state.otherExecution.idempotencyKey = "unrelated-live-key";
			state.request = request;
			state.policy = policy;
			state.source = { id: request.targetSourceIds[0] };
			state.dryRun = {
				id: "dry-1",
				issueNumber: 0,
				providerUrl: "",
				commentId: "",
				mode: "Dry Run",
				status: "Succeeded",
				executedAt: "2026-01-01T00:00:00Z",
				createdAt: "2026-01-01T00:00:00Z",
				actionRequestIds: [request.id],
				policyIds: [policy.id],
				localProjectIds: ["project-1"],
				targetSourceIds: request.targetSourceIds,
				responseClassification: "Success",
				reconcileStatus: "Not Needed",
				providerResultKey: "",
				provider: "GitHub",
				actionKey: "github.create_issue",
				idempotencyKey: bindDryRunReceipt(
					computeDryRunApprovalKey({
						requestId: request.id,
						requestLocalProjectIds: request.localProjectIds,
						actionKey: "github.create_issue",
						targetSourceId: request.targetSourceIds[0]!,
						policy: policy as never,
						payload: payload as never,
						preflight: preflight as never,
					}),
					"dry-1",
				),
			};
			if (_label === "vercel mismatch packet failure") {
				const vercelPayload = {
					provider: "Vercel",
					actionKey: "vercel.rollback",
					projectId: "vercel-project",
					deploymentId: "vercel-deployment",
				};
				const vercelPreflight = {
					rollbackCandidate: { deploymentId: "vercel-deployment" },
				};
				state.dryRun = {
					...state.dryRun,
					provider: "Vercel",
					actionKey: "vercel.rollback",
					idempotencyKey: bindDryRunReceipt(
						computeDryRunApprovalKey({
							requestId: request.id,
							requestLocalProjectIds: request.localProjectIds,
							actionKey: "vercel.rollback",
							targetSourceId: "source-1",
							policy: policy as never,
							payload: vercelPayload as never,
							preflight: vercelPreflight as never,
						}),
						"dry-1",
					),
				};
			}
			if (_label === "live multi-page receipt") {
				request.id = "33333333333343338333333333333333";
				state.policy = policy;
				request.localProjectIds = [
					"11111111111141118111111111111111",
					"22222222222242228222222222222222",
				];
				state.dryRun.actionRequestIds = [request.id];
				state.dryRun.policyIds = request.policyIds;
				state.dryRun.targetSourceIds = request.targetSourceIds;
				state.dryRun.localProjectIds = request.localProjectIds;
				state.dryRun.idempotencyKey = bindDryRunReceipt(
					computeDryRunApprovalKey({
						requestId: request.id,
						requestLocalProjectIds: request.localProjectIds,
						actionKey: "github.create_issue",
						targetSourceId: state.source.id as string,
						policy: policy as never,
						payload: payload as never,
						preflight: preflight as never,
					}),
					"dry-1",
				);
				state.dryRun.properties = {
					"Action Request": {
						type: "relation",
						relation: [{ id: request.id }],
					},
					"Local Project": {
						type: "relation",
						id: "local-project-relation",
						has_more: true,
						relation: [],
					},
					Policy: { type: "relation", relation: [{ id: policy.id }] },
					"Target Source": {
						type: "relation",
						relation: [{ id: state.source.id as string }],
					},
					Provider: { type: "select", select: { name: "GitHub" } },
					Mode: { type: "select", select: { name: "Dry Run" } },
					Status: { type: "select", select: { name: "Succeeded" } },
					"Action Key": {
						type: "rich_text",
						rich_text: [
							{
								type: "text",
								plain_text: "github.create_issue",
								text: { content: "github.create_issue" },
							},
						],
					},
					"Idempotency Key": {
						type: "rich_text",
						rich_text: [
							{
								type: "text",
								plain_text: state.dryRun.idempotencyKey as string,
								text: { content: state.dryRun.idempotencyKey as string },
							},
						],
					},
					"Executed At": {
						type: "date",
						date: { start: "2026-01-01T00:00:00Z" },
					},
					"Provider Result Key": { type: "rich_text", rich_text: [] },
					"Response Classification": {
						type: "select",
						select: { name: "Success" },
					},
					"Reconcile Status": {
						type: "select",
						select: { name: "Not Needed" },
					},
				};
				expect(
					matchesApprovedDryRun({
						requestId: request.id,
						requestPolicyIds: request.policyIds as string[],
						requestLocalProjectIds: request.localProjectIds as string[],
						requestTargetSourceIds: request.targetSourceIds as string[],
						policy: policy as never,
						targetSourceId: state.source.id as string,
						actionKey: "github.create_issue",
						payload: payload as never,
						preflight: preflight as never,
						dryRun: state.dryRun as never,
					}),
				).toBe(true);
			}
			state.claims.clear();
			state.times = [];
			state.request2 = {
				...request,
				id: "request-2",
				latestExecutionIds: ["dry-2"],
			};
			state.dryRun2 = {
				...state.dryRun,
				id: "dry-2",
				actionRequestIds: ["request-2"],
				idempotencyKey: bindDryRunReceipt(
					computeDryRunApprovalKey({
						requestId: "request-2",
						requestLocalProjectIds: request.localProjectIds,
						actionKey: "github.create_issue",
						targetSourceId: "source-1",
						policy: policy as never,
						payload: payload as never,
						preflight: preflight as never,
					}),
					"dry-2",
				),
			};
			if (_label === "forged approval") {
				await runActionRunnerCommand({ mode: "live" });
				expect(state.dispatch).not.toHaveBeenCalled();
				expect(state.createAudit).not.toHaveBeenCalled();
				return;
			}
			if (_label.endsWith(" refresh")) {
				if (_label === "standalone refresh")
					await runActionDryRunCommand({ request: request.id });
				else
					await runActionRunnerCommand({
						mode: "dry-run",
						request: request.id,
					});
				expect(state.request.latestExecutionStatus).toBe("Dry Run Passed");
				expect(state.request.executionIntent).toBe("Ready for Live");
				return;
			}
			if (_label === "edited projects") {
				state.request.localProjectIds = ["other"];
				state.dryRun.localProjectIds = ["other"];
				await runActionRunnerCommand({ mode: "live" });
				expect(state.dispatch).not.toHaveBeenCalled();
				expect(state.createAudit).not.toHaveBeenCalled();
				return;
			}
			if (_label === "batch preflight limit" || _label === "batch late limit") {
				await runActionRunnerCommand({ mode: "live" });
				expect(state.dispatch).not.toHaveBeenCalled();
				if (_label === "batch late limit") {
					expect(state.draftRecord.responseClassification).toBe("Rate Limited");
					expect(
						state.summary.mock.calls.at(-1)?.[0].results[0].notes,
					).toContain("rate limit");
				}
				expect(state.preflight).toHaveBeenCalledTimes(
					_label === "batch preflight limit" ? 1 : 2,
				);
				return;
			}
			if (_label === "batch followup rate") {
				await runActionRunnerCommand({ mode: "live" });
				expect(state.dispatch).toHaveBeenCalledTimes(1);
				expect(state.claims.has("request:request1")).toBe(true);
				expect(state.draftRecord).toMatchObject({
					status: "Compensation Needed",
					responseClassification: "Rate Limited",
					reconcileStatus: "Pending",
					providerResultKey: "project:deployment",
				});
				return;
			}
			if (_label === "unresolved other payload") {
				state.otherExecution = {
					...state.otherExecution,
					idempotencyKey: "previous-deployment",
					status: "Compensation Needed",
					reconcileStatus: "Pending",
					actionRequestIds: ["request-1"],
				};
				await runActionRunnerCommand({ mode: "live" });
				expect(state.dispatch).not.toHaveBeenCalled();
				return;
			}
			if (_label === "batch rate limit") {
				await runActionRunnerCommand({ mode: "live" });
				expect(state.dispatch).toHaveBeenCalledTimes(1);
				expect(state.claims.size).toBe(0);
				return;
			}
			if (_label === "batch bounded") {
				await runActionRunnerCommand({ mode: "live", limit: 2 });
				expect(state.dispatch).toHaveBeenCalledTimes(1);
				return;
			}
			if (_label === "rejection race") {
				await runActionRunnerCommand({ mode: "live" });
				expect(state.claims.size).toBe(1);
				expect(state.dispatch).toHaveBeenCalledTimes(1);
				expect(state.draftRecords.audit?.reconcileStatus).toBe("Mismatch");
				return;
			}
			if (_label === "copied receipt") {
				state.dryRun.idempotencyKey = bindDryRunReceipt(
					computeDryRunApprovalKey({
						requestId: request.id,
						requestLocalProjectIds: request.localProjectIds,
						actionKey: "github.create_issue",
						targetSourceId: "source-1",
						policy: policy as never,
						payload: payload as never,
						preflight: preflight as never,
					}),
					"expired-original",
				);
				state.dryRun.createdAt = state.dryRun.executedAt =
					new Date().toISOString();
				await runActionRunnerCommand({ mode: "live" });
				expect(state.dispatch).not.toHaveBeenCalled();
				expect(state.createAudit).not.toHaveBeenCalled();
				return;
			}
			if (_label === "fractional config") {
				await expect(runActionRunnerCommand({ mode: "live" })).rejects.toThrow(
					"positive safe integer",
				);
				expect(state.createAudit).not.toHaveBeenCalled();
				expect(state.dispatch).not.toHaveBeenCalled();
				return;
			}
			if (["dry URL", "dry comment", "dry issue"].includes(_label)) {
				if (_label === "dry URL")
					state.dryRun.providerUrl = "https://changed.invalid";
				if (_label === "dry comment") state.dryRun.commentId = "99";
				if (_label === "dry issue") state.dryRun.issueNumber = 13;
				await runActionRunnerCommand({ mode: "live", request: request.id });
				expect(state.dispatch).not.toHaveBeenCalled();
				expect(state.createAudit).not.toHaveBeenCalled();
				return;
			}
			if (_label === "expired dry run timestamp changed") {
				state.dryRun.executedAt = new Date().toISOString();
				state.dryRun.createdAt = "2026-01-01T00:00:00Z";
			}
			if (_label === "batch stale first")
				state.dryRun.idempotencyKey = "legacy-or-mismatched-key";
			if (
				_label === "standalone approved" ||
				_label === "standalone paginated" ||
				_label === "standalone packet interleave" ||
				_label === "packet request changed" ||
				_label === "ambiguous packet"
			) {
				if (_label === "ambiguous packet") {
					await expect(
						runActionDryRunCommand({ request: request.id }),
					).rejects.toThrow("ambiguous or incomplete");
					state.request.executionIntent = "Ready for Live";
					state.request.latestExecutionStatus = "Dry Run Passed";
					await runActionRunnerCommand({ mode: "live", request: request.id });
				} else {
					await runActionDryRunCommand({ request: request.id });
				}
			} else if (_label === "dry paginated") {
				await runActionRunnerCommand({ mode: "dry-run", request: request.id });
			} else if (_label === "ambiguous runner packet") {
				await runActionRunnerCommand({ mode: "dry-run", request: request.id });
				await runActionRunnerCommand({ mode: "live", request: request.id });
			} else if (
				_label === "standalone withdrawn" ||
				_label === "standalone audit changed" ||
				_label === "standalone audit project changed during packet" ||
				_label === "standalone two policies"
			) {
				await runActionDryRunCommand({ request: request.id });
				if (_label === "standalone withdrawn")
					await runActionRunnerCommand({ mode: "live", request: request.id });
			} else if (_label.startsWith("batch dry")) {
				await runActionRunnerCommand({ mode: "dry-run" });
				if (_label === "batch dry packet failure") {
					state.request.executionIntent = "Ready for Live";
					state.request.latestExecutionStatus = "Dry Run Passed";
					await runActionRunnerCommand({ mode: "live", request: request.id });
				}
			} else if (_label === "refresh audit conflict") {
				expect(state.request.executionIntent).toBe("Ready for Live");
				await runActionRunnerCommand({ mode: "dry-run", request: request.id });
				expect(state.request.executionIntent).toBe("Dry Run");
				expect(state.request.latestExecutionStatus).toBe("Problem");
				expect(
					state.auditUpdate.mock.calls.filter(
						([input]) => input.pageId === "audit",
					),
				).toHaveLength(1);
				state.scenario = "approved";
				await runActionRunnerCommand({ mode: "live", request: request.id });
				expect(state.dispatch).not.toHaveBeenCalled();
				return;
			} else if (
				_label === "rejection twice" ||
				_label === "rate limited twice"
			) {
				await runActionRunnerCommand({ mode: "live" });
				await runActionRunnerCommand({ mode: "live" });
			} else if (_label.startsWith("batch")) {
				await runActionRunnerCommand({ mode: "live" });
			} else if (_label === "approved") {
				await Promise.all([
					runActionRunnerCommand({ mode: "live", request: request.id }),
					runActionRunnerCommand({ mode: "live", request: request.id }),
				]);
			} else {
				await runActionRunnerCommand({ mode: "live", request: request.id });
			}
			if (
				_label === "batch dry multiple targets" ||
				_label === "expired dry run timestamp changed"
			) {
				expect(state.audited).toBe(false);
				expect(state.summary).toHaveBeenCalledWith(
					expect.objectContaining({
						results: [
							expect.objectContaining({
								status: "Skipped",
								notes: expect.stringContaining(
									_label === "expired dry run timestamp changed"
										? "fresh successful dry run is required"
										: "Exactly one target source",
								),
							}),
						],
					}),
					expect.anything(),
				);
			} else {
				expect(state.audited).toBe(true);
			}
			expect(state.dispatch).toHaveBeenCalledTimes(expected);
			if (_label.startsWith("missing ")) {
				expect(state.claims.size).toBe(0);
				expect(state.draftRecord).toMatchObject({
					status: "Failed",
					responseClassification: "Not Found",
					reconcileStatus: "Not Needed",
				});
			}
			if (_label.startsWith("started ") && _label.includes("edit")) {
				expect(state.createAudit.mock.calls[0]?.[0]).toMatchObject({
					maxAttempts: 1,
					properties: {
						Status: { select: { name: "Started" } },
						"Idempotency Key": expect.anything(),
						"Action Request": expect.anything(),
					},
				});
				expect(
					state.patches.mock.calls.filter(([x]) => x.pageId === "audit"),
				).toHaveLength(0);
			}

			if (_label.startsWith("started ") && _label.includes("edit")) {
				expect(state.claims.size).toBe(1);
				expect(
					state.auditUpdate.mock.calls.filter(
						([input]) => input.pageId === "audit",
					),
				).toHaveLength(1);
				if (expected)
					expect(state.createAudit).toHaveBeenLastCalledWith(
						expect.objectContaining({
							maxAttempts: 1,
							properties: expect.objectContaining({
								"Action Request": expect.anything(),
								"Idempotency Key": expect.anything(),
								"Provider Result Key": expect.anything(),
								Status: { select: { name: "Compensation Needed" } },
							}),
						}),
					);
				return;
			}

			if (
				[
					"archived draft",
					"changed draft",
					"completed draft",
					"audit changed and read failed",
					"target changed draft",
				].includes(_label)
			) {
				expect(state.claims.size).toBe(1);
				expect(
					state.auditUpdate.mock.calls.some(
						([update]) =>
							(update as { pageId?: string }).pageId === "audit" &&
							(
								update as {
									properties?: { Status?: { select?: { name?: string } } };
								}
							).properties?.Status?.select?.name === "Failed",
					),
				).toBe(false);
			}
			if (_label === "audit changed during dispatch") {
				expect(state.claims.size).toBe(1);
				expect(
					state.auditUpdate.mock.calls.some(
						([update]) =>
							(update as { pageId?: string }).pageId === "audit" &&
							(
								update as {
									properties?: { Status?: { select?: { name?: string } } };
								}
							).properties?.Status?.select?.name === "Succeeded",
					),
				).toBe(false);
				expect(state.createAudit).toHaveBeenCalledWith(
					expect.objectContaining({
						properties: expect.objectContaining({
							Status: { select: { name: "Compensation Needed" } },
						}),
					}),
				);
			}
			if (_label === "started audit mismatch during dispatch") {
				expect(state.claims.size).toBe(1);
				expect(state.createAudit).toHaveBeenCalledWith(
					expect.objectContaining({ maxAttempts: 1 }),
				);
				expect(
					state.auditUpdate.mock.calls.some(
						([input]) =>
							input.pageId === "audit" &&
							(input.properties as { Status?: { select?: { name?: string } } })
								?.Status?.select?.name !== "Started",
					),
				).toBe(false);
			}
			if (_label === "started audit mismatch before dispatch") {
				expect(state.claims.size).toBe(1);
				expect(
					state.auditUpdate.mock.calls.some(
						([input]) =>
							input.pageId === "audit" &&
							(input.properties as { Status?: { select?: { name?: string } } })
								?.Status?.select?.name !== "Started",
					),
				).toBe(false);
			}
			if (
				_label === "audit changed during packet" ||
				_label === "audit reconcile changed during packet"
			) {
				expect(state.claims.size).toBe(1);
				expect(state.createAudit).toHaveBeenCalledWith(
					expect.objectContaining({
						maxAttempts: 1,
						properties: expect.objectContaining({
							Status: { select: { name: "Compensation Needed" } },
							"Provider Result Key": {
								rich_text: [
									expect.objectContaining({
										text: { content: "synthetic" },
									}),
								],
							},
							"Reconcile Status": { select: { name: "Pending" } },
						}),
					}),
				);
				expect(
					state.auditUpdate.mock.calls.some(
						([input]) =>
							input.pageId === "request-1" &&
							(
								input.properties as {
									"Latest Execution Status"?: { select?: { name?: string } };
								}
							)?.["Latest Execution Status"]?.select?.name === "Executed",
					),
				).toBe(false);
			}
			if (_label.includes("packet interleave")) {
				expect(state.markdown).toContain("Edited paragraph");
				expect(state.markdown).toContain("synthetic packet");
				expect(state.patch).toHaveBeenCalledWith(
					expect.objectContaining({ command: "update_content" }),
				);
				return;
			}
			if (_label === "packet request changed") {
				expect(state.markdown).toContain("synthetic packet");
				expect(state.markdown).toContain("Original paragraph");
				expect(state.markdown).not.toContain("Historical evidence only.");
				const rendered = state.packet.mock.calls.at(-1)?.[0] as {
					request: { executionIntent: string; latestExecutionStatus: string };
					latestExecution: { status: string; responseSummary: string };
				};
				expect(rendered.request.executionIntent).toBe("Dry Run");
				expect(rendered.request.latestExecutionStatus).toBe("Problem");
				expect(rendered.latestExecution.status).toBe("Started");
				expect(rendered.latestExecution.responseSummary).toContain(
					"provisional",
				);
				return;
			}
			if (_label === "ambiguous packet") {
				expect(state.request.executionIntent).toBe("Ready for Live");
				expect(state.summary).toHaveBeenCalledWith(
					expect.objectContaining({
						results: [expect.objectContaining({ status: "Skipped" })],
					}),
					expect.anything(),
				);
				return;
			}
			if (_label === "ambiguous runner packet") {
				expect(state.request.executionIntent).toBe("Dry Run");
				expect(state.request.latestExecutionStatus).toBe("Problem");
				expect(
					state.summary.mock.calls.some(([output]) =>
						(output as { results?: Array<{ status?: string }> }).results?.some(
							(result) => result.status === "Skipped",
						),
					),
				).toBe(true);
				return;
			}
			if (_label === "standalone approved") {
				expect(state.auditMarkdown).toContain("provisional");
				expect(state.auditMarkdown).not.toContain(
					"ready for governed live execution",
				);
				const rendered = state.packet.mock.calls.at(-1)?.[0] as {
					request: { executionIntent: string; latestExecutionStatus: string };
					latestExecution: { status: string; responseSummary: string };
				};
				expect(rendered.request.executionIntent).toBe("Dry Run");
				expect(rendered.request.latestExecutionStatus).toBe("Problem");
				expect(rendered.latestExecution.status).toBe("Started");
				expect(rendered.latestExecution.responseSummary).toContain(
					"provisional",
				);
			}
			if (_label.startsWith("batch dry")) {
				if (_label === "batch dry multiple targets") {
					expect(state.audited).toBe(false);
					return;
				}
				if (_label === "batch dry audit changed during packet") {
					expect(state.request.executionIntent).toBe("Dry Run");
					expect(state.request.latestExecutionStatus).toBe("Problem");
					expect(
						state.auditUpdate.mock.calls
							.filter(([input]) => input.pageId === "audit-1")
							.map(
								([input]) =>
									(
										input as {
											properties: { Status?: { select?: { name?: string } } };
										}
									).properties.Status?.select?.name,
							),
					).toEqual(["Started"]);
					return;
				}
				if (_label === "batch dry packet failure") {
					expect(state.request.executionIntent).toBe("Ready for Live");
					expect(state.request.latestExecutionStatus).toBe("Dry Run Passed");
					expect(state.summary.mock.calls.at(-1)?.[0]).toEqual(
						expect.objectContaining({
							results: [expect.objectContaining({ status: "Skipped" })],
						}),
					);
					return;
				}
				if (_label === "batch dry terminal audit changed") {
					expect(
						state.auditUpdate.mock.calls
							.filter(([input]) => input.pageId === "audit-1")
							.map(
								([input]) =>
									(
										input as {
											properties: { Status?: { select?: { name?: string } } };
										}
									).properties.Status?.select?.name,
							),
					).toEqual(["Started", "Succeeded"]);
					return;
				}
				const secondStatus =
					_label === "batch dry audit changed" ? "Failed" : "Succeeded";
				expect(state.summary).toHaveBeenCalledWith(
					expect.objectContaining({
						results: [
							expect.objectContaining({
								requestId: "request-1",
								status: "Failed",
							}),
							expect.objectContaining({
								requestId: "request-2",
								status: secondStatus,
							}),
						],
					}),
					expect.anything(),
				);
				return;
			}
			if (_label === "webhook confirms during packet") {
				expect(state.claims.size).toBe(0);
				expect(state.request.latestExecutionStatus).toBe("Executed");
				expect(state.draftRecord.reconcileStatus).toBe("Confirmed");
				expect(
					state.auditUpdate.mock.calls.filter(
						([input]) => input.pageId === "recovery",
					),
				).toHaveLength(0);
			}
			if (
				_label === "receipt issue number changed during packet" ||
				_label === "receipt comment id changed during packet" ||
				_label.startsWith("receipt provider URL")
			) {
				if (_label.startsWith("receipt provider URL"))
					expect(state.draftRecords.audit?.providerUrl).toBe(
						"https://changed.invalid/resource",
					);
				expect(state.claims.size).toBe(1);
				expect(state.request.latestExecutionStatus).toBe("Dry Run Passed");
				expect(state.summary.mock.calls.at(-1)?.[0]).toEqual(
					expect.objectContaining({
						results: [expect.objectContaining({ status: "Failed" })],
					}),
				);
			}
			if (_label === "vercel mismatch packet failure") {
				expect(state.draftRecord.reconcileStatus).toBe("Mismatch");
				expect(state.draftRecord.status).toBe("Compensation Needed");
				const reconcileWrites = state.auditUpdate.mock.calls
					.filter(([input]) => input.pageId === "audit")
					.map(
						([input]) =>
							(
								input.properties as {
									"Reconcile Status"?: { select?: { name?: string } };
								}
							)["Reconcile Status"]?.select?.name,
					);
				expect(reconcileWrites.slice(1)).not.toContain("Pending");
			}
			if (_label === "batch stale first") {
				expect(
					state.queries.mock.calls.filter(([, filter]) => !filter),
				).toHaveLength(4);
				const filtered = state.queries.mock.calls.filter(
					([, filter]) => filter,
				);
				expect(filtered.length).toBeGreaterThanOrEqual(2);
				for (const [source, filter] of filtered) {
					expect(source).toBe("executions");
					expect(filter).toEqual({
						or: [
							{
								property: "Idempotency Key",
								rich_text: { equals: expect.any(String) },
							},
							{
								property: "Action Request",
								relation: { contains: expect.any(String) },
							},
						],
					});
				}

				expect(state.summary).toHaveBeenCalledWith(
					expect.objectContaining({
						results: [
							expect.objectContaining({
								requestId: "request-1",
								status: "Skipped",
							}),
							expect.objectContaining({
								requestId: "request-2",
								status: "Succeeded",
							}),
						],
					}),
					expect.anything(),
				);
			}
			if (_label === "standalone withdrawn") {
				expect(state.request.executionIntent).toBe("Dry Run");
				expect(
					state.auditUpdate.mock.calls.filter(
						([update]) => update.pageId === "request-1",
					),
				).toHaveLength(0);
				expect(state.summary).toHaveBeenCalledWith(
					expect.objectContaining({ readyForLive: false }),
					expect.anything(),
				);
				expect(state.auditUpdate).toHaveBeenCalledWith(
					expect.objectContaining({
						pageId: "audit",
						maxAttempts: 1,
						properties: expect.objectContaining({
							Status: { select: { name: "Failed" } },
							"Failure Notes": {
								rich_text: [
									expect.objectContaining({
										text: expect.objectContaining({
											content: expect.stringContaining(
												"authorization remains disabled",
											),
										}),
									}),
								],
							},
						}),
					}),
				);
				expect(
					state.patch.mock.calls.some(([input]) => input.pageId === "audit"),
				).toBe(false);
				expect(state.auditMarkdown).toContain("Payload Preview");
				expect(state.auditMarkdown).toContain("synthetic preflight evidence");
				expect(state.auditMarkdown).toContain("current Status property");
				return;
			}
			if (_label === "standalone audit changed") {
				expect(
					state.auditUpdate.mock.calls.filter(
						([input]) => input.pageId === "audit",
					),
				).toHaveLength(1);
				expect(
					state.patch.mock.calls.some(([input]) => input.pageId === "audit"),
				).toBe(false);
				expect(state.summary).toHaveBeenCalledWith(
					expect.objectContaining({
						readyForLive: false,
						validationNotes: expect.arrayContaining([
							expect.stringContaining("Audit ownership changed"),
						]),
					}),
					expect.anything(),
				);
				return;
			}
			if (_label === "standalone audit project changed during packet") {
				expect(state.request.executionIntent).toBe("Dry Run");
				expect(state.request.latestExecutionStatus).toBe("Problem");
				expect(
					state.auditUpdate.mock.calls.filter(
						([input]) => input.pageId === "audit",
					),
				).toHaveLength(1);
				return;
			}
			if (_label === "standalone two policies") {
				expect(
					state.request.executionIntent,
					JSON.stringify(state.summary.mock.calls),
				).toBe("Dry Run");
				expect(state.request.latestExecutionStatus).toBe("Problem");
				expect(state.summary).toHaveBeenCalledWith(
					expect.objectContaining({
						readyForLive: false,
						validationNotes: expect.arrayContaining([
							expect.stringContaining("Exactly one governing action policy"),
						]),
						operatorSummary: expect.objectContaining({
							status: "needs_operator_action",
						}),
					}),
					expect.anything(),
				);
				expect(state.auditUpdate).toHaveBeenCalledWith(
					expect.objectContaining({
						pageId: "audit",
						properties: expect.objectContaining({
							Status: { select: { name: "Failed" } },
						}),
					}),
				);
				return;
			}
			if (_label === "standalone approved") {
				expect(state.summary).toHaveBeenCalledWith(
					expect.objectContaining({
						readyForLive: true,
						operatorSummary: expect.objectContaining({
							status: "ready_for_live",
						}),
					}),
					expect.anything(),
				);
				expect(state.auditUpdate).toHaveBeenCalledWith(
					expect.objectContaining({
						pageId: "request-1",
						maxAttempts: 1,
						properties: expect.objectContaining({
							"Execution Intent": { select: { name: "Ready for Live" } },
						}),
					}),
				);
				return;
			}
			if (_label === "standalone paginated" || _label === "dry paginated") {
				expect(state.auditUpdate).toHaveBeenCalledWith(
					expect.objectContaining({
						pageId: "request-1",
						properties: expect.objectContaining({
							"Execution Intent": { select: { name: "Ready for Live" } },
						}),
					}),
				);
				return;
			}
			if (_label === "batch second read fails") {
				expect(state.summary).toHaveBeenCalledWith(
					expect.objectContaining({
						results: [
							expect.objectContaining({
								requestId: "request-1",
								status: "Succeeded",
							}),
							expect.objectContaining({
								requestId: "request-2",
								status: "Failed",
							}),
						],
					}),
					expect.anything(),
				);
			}
			if (_label === "whitespace title") {
				expect(state.claims.size).toBe(0);
				expect(state.auditUpdate).toHaveBeenCalledWith(
					expect.objectContaining({
						pageId: "request-1",
						properties: expect.objectContaining({
							Status: { select: { name: "Executed" } },
						}),
					}),
				);
			}
			if (_label === "approved") {
				expect(state.auditUpdate).toHaveBeenCalledWith(
					expect.objectContaining({
						pageId: "request-1",
						maxAttempts: 1,
					}),
				);
			}
			if (_label === "batch packet failure" || _label === "batch release fails")
				expect(state.times[1]! - state.times[0]!).toBeGreaterThanOrEqual(25);
			if (_label === "token failed") {
				expect(state.claims.size).toBe(0);
				expect(state.auditUpdate).toHaveBeenCalledWith(
					expect.objectContaining({
						pageId: "audit",
						properties: expect.objectContaining({
							Status: { select: { name: "Failed" } },
							"Response Classification": { select: { name: "Auth Failure" } },
						}),
					}),
				);
			}
			if (_label === "rejection twice" || _label === "rate limited twice") {
				expect(state.claims.size).toBe(0);
				expect(state.packet).toHaveBeenCalledWith(
					expect.objectContaining({
						request: expect.objectContaining({
							executionIntent: "Dry Run",
							latestExecutionStatus: "Problem",
						}),
						latestExecution: expect.objectContaining({
							id: "audit",
							status: "Failed",
							responseClassification:
								_label === "rate limited twice"
									? "Rate Limited"
									: "Validation Failure",
						}),
					}),
				);
			}
			if (_label === "partial receipt") {
				expect(state.auditUpdate).toHaveBeenCalledWith(
					expect.objectContaining({
						pageId: "audit",
						maxAttempts: 1,
						properties: expect.objectContaining({
							Status: { select: { name: "Compensation Needed" } },
							"Provider Result Key": {
								rich_text: [
									expect.objectContaining({
										text: { content: "project:deployment" },
									}),
								],
							},
							"Provider URL": { url: "https://deployment.invalid" },
						}),
					}),
				);
				expect(state.claims.size).toBe(1);
			}
			if (_label === "outcome failed twice") {
				expect(state.claims.size).toBe(1);
				expect(state.summary).toHaveBeenCalledWith(
					expect.objectContaining({
						results: [
							expect.objectContaining({
								requestId: "request-1",
								executionId: "audit",
								status: "Failed",
								notes: expect.stringContaining("provider result key synthetic"),
							}),
						],
					}),
					expect.anything(),
				);
			}
			if (_label === "lost response") {
				expect(state.claims.has("request:request1")).toBe(true);
				expect(state.claims.size).toBe(1);
				expect(state.auditUpdate).toHaveBeenCalledWith(
					expect.objectContaining({
						pageId: "audit",
						properties: expect.objectContaining({
							Status: { select: { name: "Compensation Needed" } },
							"Response Classification": {
								select: { name: "Transient Failure" },
							},
						}),
					}),
				);
			}
			if (_label === "changed during dispatch") {
				expect(state.claims.size).toBe(1);
				expect(state.auditUpdate).toHaveBeenLastCalledWith(
					expect.objectContaining({
						pageId: "audit",
						properties: expect.objectContaining({
							"Reconcile Status": { select: { name: "Not Needed" } },
						}),
					}),
				);
				expect(
					state.auditUpdate.mock.calls.filter(
						([update]) => update.pageId === "request-1",
					),
				).toHaveLength(0);
			}
			if (_label === "token failed") {
				expect(state.auditUpdate).toHaveBeenCalledWith(
					expect.objectContaining({
						pageId: "request-1",
						properties: expect.objectContaining({
							"Execution Intent": { select: { name: "Dry Run" } },
						}),
					}),
				);
			}
			if (_label === "outcome failed") {
				expect(state.claims.size).toBe(1);
				expect(state.auditUpdate).toHaveBeenLastCalledWith(
					expect.objectContaining({
						pageId: "audit",
						properties: expect.objectContaining({
							Status: { select: { name: "Succeeded" } },
							"Issue Number": { number: 1 },
							"Response Summary": expect.objectContaining({
								rich_text: expect.any(Array),
							}),
						}),
					}),
				);
			}
			if (_label === "packet failed") {
				expect(
					state.patches.mock.calls.filter(([x]) => x.pageId === "audit"),
				).toHaveLength(1);
				expect(state.claims.size).toBe(1);
				expect(state.auditUpdate).toHaveBeenLastCalledWith(
					expect.objectContaining({
						pageId: "audit",
						properties: expect.objectContaining({
							Status: { select: { name: "Succeeded" } },
						}),
					}),
				);
			}
			if (_label === "no operation") {
				expect(state.claims.size).toBe(0);
				expect(state.summary).toHaveBeenCalledWith(
					expect.objectContaining({
						results: [expect.objectContaining({ status: "Skipped" })],
					}),
					expect.anything(),
				);
			}
			if (
				!expected &&
				![
					"archived draft",
					"changed draft",
					"completed draft",
					"audit changed and read failed",
					"target changed draft",
					"started audit mismatch before dispatch",
					"target appended after dry run",
					"expired dry run timestamp changed",
				].includes(_label)
			) {
				expect(state.summary).toHaveBeenCalledWith(
					expect.objectContaining({
						results: [
							expect.objectContaining({
								status: "Failed",
								executionId: "audit",
							}),
						],
					}),
					expect.objectContaining({ status: "failed" }),
				);
			}
			if (
				!expected &&
				![
					"archived draft",
					"changed draft",
					"completed draft",
					"audit changed and read failed",
					"target changed draft",
					"started audit mismatch before dispatch",
					"target appended after dry run",
					"expired dry run timestamp changed",
				].includes(_label)
			) {
				expect(state.auditUpdate).toHaveBeenCalledWith(
					expect.objectContaining({
						pageId: "audit",
						properties: expect.objectContaining({
							Status: { select: { name: "Failed" } },
						}),
					}),
				);
			}
		},
	);
});

test.each([0.5, -1, Number.MAX_SAFE_INTEGER + 1])(
	"rejects invalid limit %s before dispatch",
	async (limit) => {
		state.dispatch.mockClear();
		await expect(
			runActionRunnerCommand({ mode: "live", limit }),
		).rejects.toThrow("nonnegative safe integer");
		expect(state.dispatch).not.toHaveBeenCalled();
	},
);
