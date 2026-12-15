import { afterEach, expect, test, vi } from "vitest";
import {
	executeVercelRedeploy,
	executeVercelRollback,
	ProviderRejectionError,
	type VercelRedeployExecutionPayload,
	type VercelRollbackExecutionPayload,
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

test("does not classify a rejected follow-up after an accepted rollback as no-write", async () => {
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
	const error = await executeVercelRollback({ payload }).catch(
		(caught: unknown) => caught,
	);
	expect(error).not.toBeInstanceOf(ProviderRejectionError);
	expect(transport).toHaveBeenCalledTimes(2);
});
