import "../../config/load-default-env.js";

import {
	readExplicitPortfolioTruth,
	readPortfolioTruth,
} from "../../portfolio-generation-reader.js";
import { APIResponseError } from "@notionhq/client";
import {
	lstat,
	unlink,
	rename,
	appendFile,
	mkdir,
	rmdir,
	readFile,
	writeFile,
} from "node:fs/promises";
import { setTimeout as sleep } from "node:timers/promises";
import { normalizedReferenceId } from "../../notion/identity-fragment.js";
import { normalizeNotionId } from "../../utils/notion-id.js";
import { homedir } from "node:os";
import { join } from "node:path";

import { isDirectExecution } from "../../cli/legacy.js";
import {
	type Identity,
	type TruthIndex,
	type TruthProject,
	activityDate,
	indexTruthProjects,
	resolveTruthProject,
	pageIdentity,
	joinProjectPages,
	projectPath,
} from "../../portfolio-audit/portfolio-truth.js";
import { recordCommandOutputSummary } from "../../cli/command-summary.js";
import { resolveRequiredNotionToken } from "../../cli/context.js";
import {
	DEFAULT_LOCAL_PORTFOLIO_CONTROL_TOWER_PATH,
	loadLocalPortfolioControlTowerConfig,
} from "../../notion/local-portfolio-control-tower.js";
import {
	datePropertyValue,
	type DataSourcePageRef,
	fetchProjectInventory,
	richTextValue,
	selectPropertyValue,
	titleValue,
} from "../../notion/local-portfolio-control-tower-live.js";
import { createNotionSdkClient } from "../../notion/notion-sdk.js";
import { losAngelesToday } from "../../utils/date.js";
import { AppError } from "../../utils/errors.js";
import { renderInternalScriptHelp, shouldShowHelp } from "./help.js";

const PROJECTS_ROOT =
	process.env["PROJECTS_ROOT"] ?? join(homedir(), "Projects");
const DEFAULT_TRUTH_PATH =
	process.env["PORTFOLIO_TRUTH_PATH"] ??
	join(
		PROJECTS_ROOT,
		"GithubRepoAuditor",
		"output",
		"portfolio-truth-latest.json",
	);

interface Flags {
	live: boolean;
	today: string;
	config: string;
	truthPath?: string;
	selectors: Identity[];
}

function parseFlags(argv: string[]): Flags {
	const flags: Flags = {
		live: false,
		today: losAngelesToday(),
		config: DEFAULT_LOCAL_PORTFOLIO_CONTROL_TOWER_PATH,
		truthPath: process.env["PORTFOLIO_TRUTH_PATH"],

		selectors: [],
	};

	for (let index = 0; index < argv.length; index += 1) {
		const current = argv[index];
		if (current === "--live") {
			flags.live = true;
			continue;
		}
		if (current === "--today") {
			flags.today = requireValue(argv, index, current);
			index += 1;
			continue;
		}
		if (current === "--config") {
			flags.config = requireValue(argv, index, current);
			index += 1;
			continue;
		}
		if (current === "--truth-path") {
			flags.truthPath = requireValue(argv, index, current);
			index += 1;
			continue;
		}
		if (
			current === "--project-title" ||
			current === "--project-key" ||
			current === "--project-path"
		) {
			const key =
				current === "--project-title"
					? "title"
					: current === "--project-key"
						? "key"
						: "path";
			const raw = requireValue(argv, index, current);
			flags.selectors.push({
				[key]: raw,
			});
			index += 1;
			continue;
		}
		throw new AppError(`Unknown flag "${current}"`);
	}

	if (flags.selectors.length === 0) {
		throw new AppError(
			"Provide --project-key, --project-path or a unique --project-title.",
		);
	}
	return flags;
}

function requireValue(argv: string[], index: number, flag: string): string {
	const value = argv[index + 1];
	if (!value || value.startsWith("--")) {
		throw new AppError(`Expected a value after ${flag}`);
	}
	return value;
}

export function planTruthRows(
	index: TruthIndex,
	selectors: Identity[],
	pages: DataSourcePageRef[],
	live: boolean,
) {
	const selected = new Set<TruthProject>();
	const joined = joinProjectPages(pages, index.lookup);
	return selectors.map((selector) => {
		const match = resolveTruthProject(index, selector);
		if (!match.row)
			throw new AppError(
				`Truth selection is ${match.state}. Check the project key or exact path.`,
			);
		const project = match.row;
		const { display_name: title, path, project_key: key } = project.identity;
		if (selected.has(project)) throw new AppError("Repeated project selection");
		selected.add(project);
		const existing = pages.filter((page, i) => {
			const id = pageIdentity(page);
			if (!id)
				throw new AppError("Existing project page has an unreadable identity");
			const match = joined[i];
			if (match?.row) return match.row === project;
			const local = projectPath(id.path ?? "");
			if (
				id.title === title ||
				(key && id.key === key) ||
				local === path ||
				local === path + "." ||
				resolveTruthProject(index, id).row === project
			)
				throw new AppError("Multiple or ambiguous existing project claims");
			return false;
		});
		if (existing.length > 1)
			throw new AppError("Multiple existing pages match the project");
		return {
			title,
			path,
			key,
			action: existing.length
				? "skip-existing"
				: live
					? "create"
					: "would-create",
			existingId: existing[0]?.id ?? null,
			existingUrl: existing[0]?.url ?? null,
			lastActive: project.derived.last_meaningful_activity_at,
			project,
		};
	});
}

export function activityProperties(
	project: TruthProject,
	observed = losAngelesToday(),
) {
	const day = activityDate(
		project.derived.last_meaningful_activity_at,
		observed,
	);
	return day ? { "Last Active": datePropertyValue(day) } : {};
}

function collapseWhitespace(value: string | undefined): string {
	return (value ?? "").replace(/\s+/g, " ").trim();
}

function localPath(project: TruthProject): string {
	return join(
		process.env["PROJECTS_ROOT"] ?? join(homedir(), "Projects"),
		project.identity.path,
	);
}

function buildMarkdown(project: TruthProject, today: string): string {
	const repo = project.identity?.repo_full_name?.trim() || "none";
	const purpose = collapseWhitespace(project.declared?.purpose);
	const note = collapseWhitespace(project.declared?.notes) || purpose;
	const attention = project.derived.attention_state || "unknown";
	const criticality = project.declared.criticality || "unknown";
	return [
		`Created from GithubRepoAuditor portfolio truth on ${today} to close Local Portfolio projection drift.`,
		"",
		`- Repo: ${repo}`,
		`- Local path: ${localPath(project)}`,
		`- Attention state: ${attention}`,
		`- Criticality: ${criticality}`,
		"",
		note,
	].join("\n");
}

// Serialize this CLI across checkouts for the current local account. Never
// reclaim a lock left by an interrupted write without reconciliation.
function destinationLock(id: string) {
	return join(
		homedir(),
		".local",
		"state",
		"notion-os",
		"creation-locks",
		normalizeNotionId(id),
	);
}
// A query may lose visibility again after an initial confirmation. Keep
// successful acknowledgements until explicit reconciliation. Only a matching
// key or path reserves a claim, so unrelated projects can still proceed.
async function confirmAcknowledgements(
	file: string,
	plans: ReturnType<typeof planTruthRows>,
) {
	const raw = await readFile(file, "utf8").catch((e: NodeJS.ErrnoException) => {
		if (e.code !== "ENOENT") throw e;
		return undefined;
	});
	const known = new Set<string>();
	if (raw === undefined) return known;
	for (const line of raw.trimEnd().split("\n")) {
		const receipt = JSON.parse(line);
		if (
			typeof receipt.key !== "string" ||
			typeof receipt.path !== "string" ||
			!receipt.path ||
			typeof receipt.id !== "string" ||
			normalizedReferenceId(receipt.id) !== receipt.id
		)
			throw new AppError("Invalid project acknowledgement: " + file);
		known.add(JSON.stringify([receipt.id, receipt.key, receipt.path]));
		for (const plan of plans) {
			if (
				plan.existingId &&
				normalizedReferenceId(plan.existingId) === receipt.id &&
				receipt.key &&
				receipt.key !== plan.key
			)
				throw new AppError(
					"Reconcile conflicting acknowledged page key before retrying: " +
						file,
				);
			if (
				!(receipt.key && receipt.key === plan.key) &&
				receipt.path !== plan.path
			)
				continue;
			if (
				!plan.existingId ||
				normalizedReferenceId(plan.existingId) !== receipt.id
			)
				throw new AppError(
					"Reconcile acknowledged project creation by page ID " +
						receipt.id +
						" before retrying: " +
						file,
				);
		}
	}
	return known;
}
async function recordPage(
	file: string,
	plan: ReturnType<typeof planTruthRows>[number],
	pageId: string,
) {
	const id = normalizedReferenceId(pageId);
	if (!id) throw new AppError("Missing page identity");
	await appendFile(
		file,
		JSON.stringify({ id, key: plan.key, path: plan.path }) + "\n",
		{ mode: 0o600, flush: true },
	);
}
async function checkDryLock(id: string) {
	const path = destinationLock(id);
	const held = await lstat(path).catch((e: NodeJS.ErrnoException) => {
		if (e.code !== "ENOENT") throw e;
		return undefined;
	});
	if (held)
		throw new AppError(
			"Reconcile busy or uncertain project creation before planning: " + path,
		);
}
async function lockInventory(id: string) {
	const root = join(
		homedir(),
		".local",
		"state",
		"notion-os",
		"creation-locks",
	);
	await mkdir(root, { recursive: true, mode: 0o700 });
	const lock = destinationLock(id);
	for (let retry = 0; ; retry++) {
		try {
			await mkdir(lock, { mode: 0o700 });
			return lock;
		} catch (error) {
			if ((error as NodeJS.ErrnoException).code !== "EEXIST") throw error;
			const pending = await readFile(
				join(lock, retry >= 300 ? "pending.json" : "uncertain.json"),
				"utf8",
			).catch((e: NodeJS.ErrnoException) => {
				if (e.code !== "ENOENT") throw e;
				return undefined;
			});
			if (pending !== undefined)
				throw new AppError(
					"Reconcile uncertain project creation before retrying: " +
						pending +
						" in " +
						lock,
				);
			if (retry >= 300)
				throw new AppError(
					"Project creation is busy. Check for an interrupted write before clearing the destination lock.",
				);
			await sleep(100);
		}
	}
}
export async function main(argv = process.argv.slice(2)): Promise<void> {
	if (shouldShowHelp(argv)) {
		console.log(
			renderInternalScriptHelp({
				description:
					"Create approved Local Portfolio Project rows from GithubRepoAuditor truth.",
				command:
					"npm run portfolio-audit:create-local-project-rows-from-truth -- --project-key <key> [--live]",
				options: [
					{ flag: "--live", description: "Create missing rows in Notion." },
					{
						flag: "--today <date>",
						description: "Override the YYYY-MM-DD date anchor.",
					},
					{
						flag: "--config <path>",
						description: "Path to the control-tower config file.",
					},
					{
						flag: "--truth-path <path>",
						description:
							"Read only this JSON file, overriding the installed generation.",
					},
					{
						flag: "--project-key <key>",
						description: "Repeatable exact truth project key.",
					},
					{
						flag: "--project-path <path>",
						description: "Repeatable exact project path.",
					},
					{
						flag: "--project-title <title>",
						description: "Repeatable exact, unique truth display name.",
					},
				],
			}),
		);
		return;
	}

	const flags = parseFlags(argv);
	const today = losAngelesToday();
	if (
		!/^\d{4}-\d{2}-\d{2}$/.test(flags.today) ||
		!activityDate(flags.today, flags.today)
	)
		throw new AppError("Expected a valid YYYY-MM-DD date for --today");
	const observed = flags.today < today ? flags.today : today;
	if (flags.truthPath !== undefined && !flags.truthPath.trim())
		throw new AppError("Empty portfolio truth override");
	const readback = flags.truthPath
		? await readExplicitPortfolioTruth(flags.truthPath)
		: await readPortfolioTruth({ legacyPath: DEFAULT_TRUTH_PATH });
	const truthProjects = indexTruthProjects(readback.payload, observed);
	// Refuse an ambiguous or repeated selection before any provider call.
	planTruthRows(truthProjects, flags.selectors, [], flags.live);
	const token = resolveRequiredNotionToken(
		"NOTION_TOKEN is required for Local Portfolio row creation",
	);
	const config = await loadLocalPortfolioControlTowerConfig(flags.config);
	const sdk = createNotionSdkClient(token, { retry: false });
	const lock = flags.live
		? await lockInventory(config.database.dataSourceId)
		: undefined;
	if (!lock) await checkDryLock(config.database.dataSourceId);
	let uncertain = false;
	try {
		const schema = (await sdk.request({
			path: `data_sources/${config.database.dataSourceId}`,
			method: "get",
		})) as { id: string; properties: Record<string, { type: string }> };
		const existingPages = await fetchProjectInventory(
			sdk,
			config.database.dataSourceId,
			"Name",
			schema,
		);
		const journal =
			destinationLock(config.database.dataSourceId) + ".acknowledged.jsonl";

		const plans = planTruthRows(
			truthProjects,
			flags.selectors,
			existingPages,
			flags.live,
		);

		const known = await confirmAcknowledgements(journal, plans);
		if (!lock) await checkDryLock(config.database.dataSourceId);
		const created: Array<{ title: string; id: string; url: string }> = [];
		if (plans.some((plan) => !plan.existingId && plan.key)) {
			if (schema.properties?.["Project Key"]?.type !== "rich_text")
				throw new AppError(
					"Creation requires a rich-text Project Key property",
				);
		}
		const writes = plans
			.filter((plan) => !plan.existingId)
			.map((plan) => {
				const project = plan.project;
				const purpose = collapseWhitespace(project.declared?.purpose);
				const payload = {
					path: "pages",
					method: "post" as const,
					body: {
						parent: { data_source_id: config.database.dataSourceId },
						properties: {
							Name: titleValue(plan.title),
							...(["active-product", "active-infra"].includes(
								project.derived.attention_state,
							)
								? {
										"Current State": selectPropertyValue("Active Build"),
										"Portfolio Call": selectPropertyValue("Build Now"),
									}
								: {}),
							"One-Line Pitch": richTextValue(purpose),
							"Value / Outcome": richTextValue(purpose),
							"Next Move": richTextValue(
								"Confirm the Local Portfolio coverage row, then link supporting evidence and external signals in the normal portfolio maintenance lane.",
							),
							"Biggest Blocker": richTextValue(
								"New row created from GithubRepoAuditor truth to close Notion projection drift; support links and derived fields still need normal sync coverage.",
							),
							"Start Here": richTextValue(localPath(project)),
							"Local Path": richTextValue(localPath(project)),
							...(plan.key ? { "Project Key": richTextValue(plan.key) } : {}),
							...activityProperties(project, observed),
						},
						children: markdownToBlocks(buildMarkdown(project, flags.today)),
					},
				};

				for (const [name, value] of Object.entries(payload.body.properties)) {
					const expected = Object.keys(value);
					const column = schema.properties[name];
					if (
						!column ||
						expected.length !== 1 ||
						column.type !== expected[0] ||
						("name" in column && column.name !== name)
					)
						throw new AppError("Incompatible creation property: " + name);
				}
				return { plan, payload };
			});
		if (flags.live) {
			if (!lock) throw new AppError("Missing creation lock");
			for (const plan of plans)
				if (
					plan.existingId &&
					!known.has(
						JSON.stringify([
							normalizedReferenceId(plan.existingId),
							plan.key,
							plan.path,
						]),
					)
				)
					await recordPage(journal, plan, plan.existingId);
			for (const { plan, payload } of writes) {
				const pending = join(lock, "pending.json");
				const selector = JSON.stringify({ key: plan.key, path: plan.path });
				await writeFile(pending, selector, {
					flag: "wx",
					mode: 0o600,
					flush: true,
				});
				let createdPage: { id: string; url: string };
				try {
					createdPage = (await sdk.request(payload)) as {
						id: string;
						url: string;
					};
					if (!normalizedReferenceId(createdPage?.id))
						throw new Error("Missing created page ID");
					await recordPage(journal, plan, createdPage.id);
				} catch (error) {
					if (
						error instanceof APIResponseError &&
						((error.status === 400 &&
							[
								"validation_error",
								"invalid_json",
								"invalid_request",
								"invalid_request_url",
								"invalid_beta",
							].includes(error.code)) ||
							(error.status === 401 && error.code === "unauthorized") ||
							(error.status === 403 && error.code === "restricted_resource") ||
							(error.status === 404 && error.code === "object_not_found") ||
							(error.status === 429 && error.code === "rate_limited"))
					) {
						await unlink(pending);
						throw new AppError(
							"Notion rejected project creation: " + error.code,
						);
					}
					uncertain = true;
					await rename(pending, join(lock, "uncertain.json")).catch(() => {
						/* pending still holds the destination */
					});
					throw new AppError(
						"Reconcile uncertain project creation before retrying: " +
							selector +
							" in " +
							lock,
					);
				}
				await unlink(pending);
				created.push({
					title: plan.title,
					id: createdPage.id,
					url: createdPage.url,
				});
			}
		}

		const output = {
			ok: true,
			live: flags.live,
			today: flags.today,
			dataSourceId: config.database.dataSourceId,
			truthSource: flags.truthPath
				? "explicit"
				: readback.authoritative
					? "generation"
					: "legacy",
			truthCoverage: truthProjects.coverage,
			plans: plans.map(
				({
					title,
					path,
					key,
					action,
					existingId,
					existingUrl,
					lastActive,
				}) => ({
					title,
					path,
					key,
					action,
					existingId,
					existingUrl,
					lastActive,
				}),
			),
			created,
		};
		recordCommandOutputSummary(output);
		console.log(JSON.stringify(output, null, 2));
	} finally {
		if (lock && !uncertain) await rmdir(lock);
	}
}

function markdownToBlocks(markdown: string): Array<Record<string, unknown>> {
	return markdown
		.split("\n")
		.map((line) => line.trim())
		.filter(Boolean)
		.map((line) => {
			const content = line.length > 1900 ? `${line.slice(0, 1897)}...` : line;
			if (line.startsWith("- ")) {
				return {
					object: "block",
					type: "bulleted_list_item",
					bulleted_list_item: {
						rich_text: [{ type: "text", text: { content: content.slice(2) } }],
					},
				};
			}
			return {
				object: "block",
				type: "paragraph",
				paragraph: { rich_text: [{ type: "text", text: { content } }] },
			};
		});
}

if (isDirectExecution(import.meta.url))
	main().catch((error) => {
		console.error(error instanceof Error ? error.message : String(error));
		process.exit(1);
	});
