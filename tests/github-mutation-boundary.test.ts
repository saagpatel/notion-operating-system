import { generateKeyPairSync } from "node:crypto";
import { afterEach, expect, test, vi } from "vitest";
import {
	executeGitHubAction,
	ProviderRejectionError,
	ProviderSetupError,
	type GitHubActionPreflight,
	type GitHubExecutionPayload,
} from "../src/notion/local-portfolio-actuation.js";

afterEach(() => {
	vi.unstubAllEnvs();
	vi.unstubAllGlobals();
});

function setupTransport(mutation: () => Response | Promise<Response>) {
	const { privateKey } = generateKeyPairSync("rsa", {
		modulusLength: 1024,
		privateKeyEncoding: { type: "pkcs1", format: "pem" },
	});
	vi.stubEnv("GITHUB_APP_ID", "123");
	vi.stubEnv("GITHUB_APP_PRIVATE_KEY_PEM", privateKey);
	const writes: string[] = [];
	vi.stubGlobal(
		"fetch",
		vi.fn(async (url: string, options?: RequestInit) => {
			if (url.endsWith("/installation")) return Response.json({ id: 1 });
			if (url.endsWith("/access_tokens"))
				return Response.json({ token: "synthetic" });
			if (!options?.method || options.method === "GET") {
				return Response.json({
					number: 1,
					title: "old",
					body: "edited",
					labels: [],
					assignees: [],
				});
			}
			writes.push(options.method);
			return mutation();
		}),
	);
	return writes;
}

const payload: GitHubExecutionPayload = {
	provider: "GitHub",
	actionKey: "github.create_issue",
	owner: "example",
	repo: "project",
	title: "new",
	body: "new",
	labels: [],
	assignees: [],
};

test("distinguishes a rejected first mutation from a lost response", async () => {
	const writes = setupTransport(() =>
		Response.json({ message: "rejected" }, { status: 401 }),
	);
	await expect(executeGitHubAction({ payload })).rejects.toBeInstanceOf(
		ProviderRejectionError,
	);
	expect(writes).toEqual(["POST"]);
	setupTransport(() => {
		throw new Error("lost response");
	});
	const error = await executeGitHubAction({ payload }).catch(
		(caught: unknown) => caught,
	);
	expect(error).not.toBeInstanceOf(ProviderRejectionError);
	expect(error).not.toBeInstanceOf(ProviderSetupError);
	const emptyRejected = setupTransport(
		() => new Response(null, { status: 403 }),
	);
	await expect(executeGitHubAction({ payload })).rejects.toMatchObject({
		name: "ProviderRejectionError",
		classification: "Permission Failure",
	});
	expect(emptyRejected).toEqual(["POST"]);
});

test("classifies token lookup authentication separately from transient failure", async () => {
	const { privateKey } = generateKeyPairSync("rsa", {
		modulusLength: 1024,
		privateKeyEncoding: { type: "pkcs1", format: "pem" },
	});
	vi.stubEnv("GITHUB_APP_ID", "synthetic");
	vi.stubEnv("GITHUB_APP_PRIVATE_KEY_PEM", privateKey);
	vi.stubGlobal(
		"fetch",
		vi.fn(async () => new Response(null, { status: 401 })),
	);
	await expect(executeGitHubAction({ payload })).rejects.toMatchObject({
		name: "ProviderSetupError",
		message: "Auth Failure: GitHub authentication failed before the mutation.",
	});
	vi.stubGlobal(
		"fetch",
		vi.fn(async () => {
			throw new Error("synthetic timeout");
		}),
	);
	await expect(executeGitHubAction({ payload })).rejects.toMatchObject({
		name: "ProviderSetupError",
		message:
			"Transient Failure: GitHub installation token lookup failed before the mutation.",
	});
});

test("blocks a PATCH when the overwritten body changed after approval", async () => {
	const writes = setupTransport(() => Response.json({}));
	const preflight: GitHubActionPreflight = {
		titleWillChange: false,
		bodyWillChange: true,
		labelsToAdd: [],
		assigneesToAdd: [],
		blockedLabelRemovals: [],
		blockedAssigneeRemovals: [],
		unassignableAssignees: [],
		missingPullRequestPermission: false,
		noMaterialChange: false,
		issueSnapshot: {
			issueNumber: 1,
			title: "old",
			body: "approved old body",
			labels: [],
			assignees: [],
			isPullRequest: false,
			providerUrl: "",
		},
	};
	await expect(
		executeGitHubAction({
			payload: {
				...payload,
				title: "old",
				actionKey: "github.update_issue",
				issueNumber: 1,
			},
			preflight,
		}),
	).rejects.toBeInstanceOf(ProviderSetupError);
	expect(writes).toEqual([]);
	preflight.issueSnapshot!.body = "edited";
	await executeGitHubAction({
		payload: {
			...payload,
			title: "old",
			actionKey: "github.update_issue",
			issueNumber: 1,
		},
		preflight,
	});
	expect(writes).toEqual(["PATCH"]);
});

test.each([
	new Response("non-JSON", { status: 429 }),
	new Response(null, { status: 403, headers: { "retry-after": "15" } }),
	new Response(null, {
		status: 403,
		headers: { "x-ratelimit-remaining": "0" },
	}),
	Response.json(
		{ message: "You have exceeded a secondary rate limit." },
		{ status: 403 },
	),
])("records a definite first-write rate limit", async (response) => {
	const writes = setupTransport(() => response);
	await expect(executeGitHubAction({ payload })).rejects.toMatchObject({
		name: "ProviderRejectionError",
		classification: "Rate Limited",
	});
	expect(writes).toEqual(["POST"]);
});

test.each([
	"github.create_issue",
	"github.add_issue_comment",
	"github.comment_pull_request",
] as const)("holds an incomplete %s receipt", async (actionKey) => {
	const writes = setupTransport(() => Response.json({}, { status: 201 }));
	await expect(
		executeGitHubAction({
			payload: {
				...payload,
				actionKey,
				issueNumber: actionKey === "github.create_issue" ? undefined : 1,
			},
		}),
	).resolves.toMatchObject({
		executionStatus: "Compensation Needed",
		responseClassification: "Verification Failure",
		reconcileStatus: "Pending",
		providerResultKey: "",
	});
	expect(writes).toEqual(["POST"]);
});

test.each([404, 410])(
	"missing comment target %s is a definite rejection",
	async (status) => {
		const writes = setupTransport(() => new Response("missing", { status }));
		await expect(
			executeGitHubAction({
				payload: {
					...payload,
					actionKey: "github.add_issue_comment",
					issueNumber: 5,
				},
			}),
		).rejects.toMatchObject({
			name: "ProviderRejectionError",
			classification: "Not Found",
		});
		expect(writes).toEqual(["POST"]);
	},
);

test("propagates setup throttling before any mutation", async () => {
	setupTransport(() => Response.json({}));
	const fetcher = vi.fn(async () => new Response(null, { status: 429 }));
	vi.stubGlobal("fetch", fetcher);
	await expect(executeGitHubAction({ payload })).rejects.toMatchObject({
		name: "ProviderRejectionError",
		classification: "Rate Limited",
	});
	expect(fetcher).toHaveBeenCalledTimes(1);
});
