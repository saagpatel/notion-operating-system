import { afterEach, expect, test, vi } from "vitest";
import {
	executeVercelRedeploy,
	executeVercelRollback,
	executeVercelPromote,
	type VercelRedeployExecutionPayload,
	type VercelRollbackExecutionPayload,
	type VercelPromoteExecutionPayload,
} from "../src/notion/local-portfolio-actuation.js";

const redeploy: VercelRedeployExecutionPayload = {
	provider: "Vercel",
	actionKey: "vercel.redeploy",
	projectId: "project",
	projectName: "example",
	scopeType: "Team",
	targetEnvironment: "Production",
	deploymentId: "original",
	deploymentUrl: "https://example.invalid",
	deploymentReadyState: "READY",
};

afterEach(() => {
	vi.unstubAllEnvs();
	vi.unstubAllGlobals();
});

test("classifies an explicit first-write rejection", async () => {
	vi.stubEnv("VERCEL_TOKEN", "synthetic");
	const transport = vi.fn(async () =>
		Response.json({ message: "denied" }, { status: 401 }),
	);
	vi.stubGlobal("fetch", transport);
	await expect(
		executeVercelRedeploy({ payload: redeploy }),
	).rejects.toMatchObject({
		name: "ProviderRejectionError",
		classification: "Auth Failure",
	});
	expect(transport).toHaveBeenCalledTimes(1);
});

test.each([400, 401, 403, 404, 410, 422, 429])(
	"classifies non-JSON first-write rejection %s",
	async (status) => {
		vi.stubEnv("VERCEL_TOKEN", "synthetic");
		const transport = vi.fn(async () => new Response("not-json", { status }));
		vi.stubGlobal("fetch", transport);
		await expect(
			executeVercelRedeploy({ payload: redeploy }),
		).rejects.toMatchObject({
			name: "ProviderRejectionError",
		});
		const rollbackPayload: VercelRollbackExecutionPayload = {
			provider: "Vercel",
			actionKey: "vercel.rollback",
			projectId: "project",
			projectName: "example",
			scopeType: "Team",
			targetEnvironment: "Production",
			currentDeploymentId: "current",
			currentDeploymentUrl: "https://example.invalid",
			rollbackDeploymentId: "previous",
			rollbackDeploymentUrl: "https://previous.invalid",
			rollbackDeploymentReadyState: "READY",
			rollbackDescription: "synthetic",
		};
		await expect(
			executeVercelRollback({ payload: rollbackPayload }),
		).rejects.toMatchObject({
			name: "ProviderRejectionError",
		});
		const promotePayload: VercelPromoteExecutionPayload = {
			provider: "Vercel",
			actionKey: "vercel.promote",
			projectId: "project",
			projectName: "example",
			scopeType: "Team",
			targetEnvironment: "Production",
			currentDeploymentId: "current",
			currentDeploymentUrl: "https://example.invalid",
			promoteDeploymentId: "candidate",
			promoteDeploymentUrl: "https://candidate.invalid",
			promoteDeploymentReadyState: "READY",
		};
		await expect(
			executeVercelPromote({ payload: promotePayload }),
		).rejects.toMatchObject({
			name: "ProviderRejectionError",
		});
		expect(transport).toHaveBeenCalledTimes(3);
	},
);

test("retains accepted redeploy receipt when verification fails", async () => {
	vi.stubEnv("VERCEL_TOKEN", "synthetic");
	const transport = vi
		.fn()
		.mockResolvedValueOnce(
			Response.json({ id: "accepted", url: "example.invalid" }),
		)
		.mockRejectedValueOnce(new Error("synthetic transport failure"));
	vi.stubGlobal("fetch", transport);
	await expect(
		executeVercelRedeploy({ payload: redeploy }),
	).resolves.toMatchObject({
		executionStatus: "Compensation Needed",
		providerResultKey: "accepted",
		providerUrl: "https://example.invalid",
		reconcileStatus: "Pending",
	});
	expect(transport).toHaveBeenCalledTimes(2);
});

test("does not attach the original deployment URL to a new receipt", async () => {
	vi.stubEnv("VERCEL_TOKEN", "synthetic");
	vi.stubGlobal(
		"fetch",
		vi
			.fn()
			.mockResolvedValueOnce(Response.json({ id: "accepted" }))
			.mockRejectedValueOnce(new Error("synthetic transport failure")),
	);
	await expect(
		executeVercelRedeploy({ payload: redeploy }),
	).resolves.toMatchObject({
		providerResultKey: "accepted",
		providerUrl: "",
		reconcileStatus: "Pending",
	});
});

test("retains the rollback target when its follow-up is rejected", async () => {
	vi.stubEnv("VERCEL_TOKEN", "synthetic");
	const transport = vi
		.fn()
		.mockResolvedValueOnce(Response.json({}))
		.mockResolvedValueOnce(
			Response.json({ message: "denied" }, { status: 401 }),
		);
	vi.stubGlobal("fetch", transport);
	const payload: VercelRollbackExecutionPayload = {
		provider: "Vercel",
		actionKey: "vercel.rollback",
		projectId: "project",
		projectName: "example",
		scopeType: "Team",
		targetEnvironment: "Production",
		currentDeploymentId: "current",
		currentDeploymentUrl: "https://example.invalid",
		rollbackDeploymentId: "previous",
		rollbackDeploymentUrl: "https://previous.invalid",
		rollbackDeploymentReadyState: "READY",
		rollbackDescription: "synthetic",
	};
	await expect(executeVercelRollback({ payload })).resolves.toMatchObject({
		executionStatus: "Compensation Needed",
		providerResultKey: "vercel.rollback:project:previous",
		providerUrl: "https://previous.invalid",
		reconcileStatus: "Pending",
	});
	expect(transport).toHaveBeenCalledTimes(2);
});

test("retains rollback receipt when the accepted response body is unreadable", async () => {
	vi.stubEnv("VERCEL_TOKEN", "synthetic");
	const transport = vi
		.fn()
		.mockResolvedValueOnce(new Response("not-json", { status: 200 }))
		.mockRejectedValueOnce(new Error("synthetic verification failure"));
	vi.stubGlobal("fetch", transport);
	const payload: VercelRollbackExecutionPayload = {
		provider: "Vercel",
		actionKey: "vercel.rollback",
		projectId: "project",
		projectName: "example",
		scopeType: "Team",
		targetEnvironment: "Production",
		currentDeploymentId: "current",
		currentDeploymentUrl: "https://example.invalid",
		rollbackDeploymentId: "previous",
		rollbackDeploymentUrl: "https://previous.invalid",
		rollbackDeploymentReadyState: "READY",
		rollbackDescription: "",
	};
	await expect(executeVercelRollback({ payload })).resolves.toMatchObject({
		providerResultKey: "vercel.rollback:project:previous",
		executionStatus: "Compensation Needed",
	});
});

test("retains the promotion target when verification fails", async () => {
	vi.stubEnv("VERCEL_TOKEN", "synthetic");
	const transport = vi
		.fn()
		.mockResolvedValueOnce(Response.json({}))
		.mockRejectedValueOnce(new Error("synthetic verification failure"));
	vi.stubGlobal("fetch", transport);
	const payload: VercelPromoteExecutionPayload = {
		provider: "Vercel",
		actionKey: "vercel.promote",
		projectId: "project",
		projectName: "example",
		scopeType: "Team",
		targetEnvironment: "Production",
		currentDeploymentId: "current",
		currentDeploymentUrl: "https://example.invalid",
		promoteDeploymentId: "candidate",
		promoteDeploymentUrl: "https://candidate.invalid",
		promoteDeploymentReadyState: "READY",
	};
	await expect(executeVercelPromote({ payload })).resolves.toMatchObject({
		executionStatus: "Compensation Needed",
		providerResultKey: "vercel.promote:project:candidate",
		providerUrl: "https://candidate.invalid",
		reconcileStatus: "Pending",
	});
	expect(transport).toHaveBeenCalledTimes(2);
});

test("retains promotion receipt when the accepted response body is unreadable", async () => {
	vi.stubEnv("VERCEL_TOKEN", "synthetic");
	const transport = vi
		.fn()
		.mockResolvedValueOnce(new Response("not-json", { status: 200 }))
		.mockRejectedValueOnce(new Error("synthetic verification failure"));
	vi.stubGlobal("fetch", transport);
	const payload: VercelPromoteExecutionPayload = {
		provider: "Vercel",
		actionKey: "vercel.promote",
		projectId: "project",
		projectName: "example",
		scopeType: "Team",
		targetEnvironment: "Production",
		currentDeploymentId: "current",
		currentDeploymentUrl: "https://example.invalid",
		promoteDeploymentId: "candidate",
		promoteDeploymentUrl: "https://candidate.invalid",
		promoteDeploymentReadyState: "READY",
	};
	await expect(executeVercelPromote({ payload })).resolves.toMatchObject({
		providerResultKey: "vercel.promote:project:candidate",
		executionStatus: "Compensation Needed",
	});
});
test("keeps the accepted receipt when verification is throttled", async () => {
	vi.stubEnv("VERCEL_TOKEN", "synthetic");
	const transport = vi
		.fn()
		.mockResolvedValueOnce(
			Response.json({ id: "accepted", url: "example.invalid" }),
		)
		.mockResolvedValueOnce(new Response(null, { status: 429 }));
	vi.stubGlobal("fetch", transport);
	await expect(
		executeVercelRedeploy({ payload: redeploy }),
	).resolves.toMatchObject({
		executionStatus: "Compensation Needed",
		providerResultKey: "accepted",
		responseClassification: "Rate Limited",
		reconcileStatus: "Pending",
	});
	expect(transport).toHaveBeenCalledTimes(2);
});
