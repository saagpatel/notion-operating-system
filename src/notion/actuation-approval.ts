import { createHash } from "node:crypto";
import type { ActionPolicyRecord } from "./local-portfolio-governance.js";
import {
	computeActuationExecutionKey,
	type GitHubActionPreflight,
	type VercelRedeployPreflight,
	type VercelPromotePreflight,
	type VercelRollbackPreflight,
} from "./local-portfolio-actuation.js";

export function computeDryRunApprovalKey(input: {
	requestId: string;
	actionKey: string;
	targetSourceId: string;
	policy: ActionPolicyRecord;
	payload: Parameters<typeof computeActuationExecutionKey>[0]["payload"];
	preflight?:
		| GitHubActionPreflight
		| VercelRedeployPreflight
		| VercelPromotePreflight
		| VercelRollbackPreflight;
}): string {
	const policy = input.policy;
	const preflight = input.preflight;
	const mutation =
		input.payload.provider === "GitHub" &&
		preflight &&
		"titleWillChange" in preflight
			? {
					title: preflight.titleWillChange,
					body: preflight.bodyWillChange,
					previousTitle: preflight.titleWillChange
						? (preflight.issueSnapshot?.title ?? null)
						: null,
					previousBody: preflight.bodyWillChange
						? (preflight.issueSnapshot?.body ?? null)
						: null,
					labels: [...preflight.labelsToAdd].sort(),
					assignees: [...preflight.assigneesToAdd].sort(),
				}
			: null;
	return createHash("sha256")
		.update(
			JSON.stringify({
				version: 1,
				action: computeActuationExecutionKey({ ...input, mode: "Dry Run" }),
				policy: {
					id: policy.id,
					title: policy.title,
					provider: policy.provider,
					mutationClass: policy.mutationClass,
					executionMode: policy.executionMode,
					identityType: policy.identityType,
					approvalRule: policy.approvalRule,
					dryRunRequired: policy.dryRunRequired,
					rollbackRequired: policy.rollbackRequired,
					defaultExpiryHours: policy.defaultExpiryHours,
					allowedSources: [...policy.allowedSources].sort(),
				},
				vercelPayload:
					input.payload.provider === "Vercel" ? input.payload : null,
				mutation,
			}),
		)
		.digest("hex");
}
