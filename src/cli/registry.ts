import { runActionDryRunCommand } from "../notion/action-dry-run.js";
import { runActionRequestSyncCommand } from "../notion/action-request-sync.js";
import { runActionRunnerCommand } from "../notion/action-runner.js";
import { runActivityRefreshCommand } from "../notion/activity-refresh.js";
import { runActuationAuditCommand } from "../notion/actuation-audit.js";
import {
	runBridgeDbStatusCommand,
	runBridgeDbSyncCommand,
} from "../notion/bridge-db-sync.js";
import { runCohortRolloutCommand } from "../notion/cohort-rollout.js";
import { runControlTowerSyncCommand } from "../notion/control-tower-sync.js";
import { runCoordinationSnapshotIngestionPlanCommand } from "../notion/coordination-snapshot-ingest.js";
import { runExecutionSyncCommand } from "../notion/execution-sync.js";
import { runExportProjectSnapshotCommand } from "../notion/export-project-snapshot.js";
import { runExternalSignalSeedMappingsCommand } from "../notion/external-signal-seed-mappings.js";
import { runExternalSignalSyncCommand } from "../notion/external-signal-sync.js";
import { runGovernanceAuditCommand } from "../notion/governance-audit.js";
import { runGovernanceHealthReportCommand } from "../notion/governance-health-report.js";
import { runIntelligenceSyncCommand } from "../notion/intelligence-sync.js";
import { runLinkSuggestionsSyncCommand } from "../notion/link-suggestions-sync.js";
import { runManagedSectionBlockAuditCommand } from "../notion/managed-section-block-audit.js";
import { runMorningBriefCommand } from "../notion/morning-brief.js";
import { runOperationalRolloutCommand } from "../notion/operational-rollout.js";
import { runOperatorBriefCommand } from "../notion/operator-brief.js";
import { runPacketFollowThroughCommand } from "../notion/packet-follow-through.js";
import { runPacketPrioritizerCommand } from "../notion/packet-prioritizer.js";
import { runOrphanClassificationCommand } from "../notion/orphan-classification.js";
import { runPhaseCloseoutCommand } from "../notion/phase-closeout.js";
import { runLocalPortfolioViewsPlanCommand } from "../notion/plan-local-portfolio-views.js";
import { runProviderExpansionAuditCommand } from "../notion/provider-expansion-audit.js";
import { runRecommendationRunCommand } from "../notion/recommendation-run.js";
import { runRepoMappingAuditCommand } from "../notion/repo-mapping-audit.js";
import { runReviewRecoveryCommand } from "../notion/review-recovery.js";
import { runReviewPacketCommand } from "../notion/review-packet.js";
import { runSchemaReportCommand } from "../notion/schema-report.js";
import { runStaleActiveRescueCommand } from "../notion/stale-active-rescue.js";
import { runTodayFocusCommand } from "../notion/today-focus.js";
import { runTrendAnalysisCommand } from "../notion/snapshot-history.js";
import { runVercelRolloutReadinessCommand } from "../notion/vercel-rollout-readiness.js";
import { runExecutionViewsValidateCommand } from "../notion/validate-local-portfolio-execution-views.js";
import { runExternalSignalViewsValidateCommand } from "../notion/validate-local-portfolio-external-signal-views.js";
import { runGovernanceViewsValidateCommand } from "../notion/validate-local-portfolio-governance-views.js";
import { runIntelligenceViewsValidateCommand } from "../notion/validate-local-portfolio-intelligence-views.js";
import { runLocalPortfolioViewsValidateCommand } from "../notion/validate-local-portfolio-views.js";
import { runWebhookReconcileCommand } from "../notion/webhook-reconcile.js";
import { runWebhookShadowDrainCommand } from "../notion/webhook-shadow-drain.js";
import { runWeeklyPlanCommand } from "../notion/weekly-plan.js";
import { runWeeklyRefreshCommand } from "../notion/weekly-refresh.js";
import { resolveOptionalControlTowerConfigPath } from "./context.js";
import {
	runDestinationsCheckCommand,
	runDestinationsResolveCommand,
	runDoctorCommand,
	runPublishCommand,
} from "./core-commands.js";
import {
	type CliCommandDefinition,
	type CliInvocation,
	renderCommandHelp,
} from "./framework.js";
import { runLogsRecentCommand } from "./log-commands.js";
import {
	runProfilesBootstrapCommand,
	runProfilesCloneCommand,
	runProfilesDiffCommand,
	runProfilesExportCommand,
	runProfilesImportCommand,
	runProfilesListCommand,
	runProfilesMigrateCommand,
	runProfilesShowCommand,
	runProfilesUpgradeCommand,
} from "./profile-commands.js";

const commonOptions = {
	live: {
		name: "live",
		description:
			"Run against live Notion instead of staying in a safe planning mode.",
		type: "boolean",
	},
	today: {
		name: "today",
		description: "Override the command date anchor in YYYY-MM-DD format.",
		type: "string",
		valueName: "date",
	},
	config: {
		name: "config",
		description: "Path to the control-tower config file.",
		type: "string",
		valueName: "path",
	},
	configSha256: {
		name: "configSha256",
		aliases: ["config-sha256"] as string[],
		description:
			"Require the control-tower config bytes to match this SHA-256.",
		type: "string",
		valueName: "sha256",
	},
	output: {
		name: "output",
		description: "Write command output to this exact path.",
		type: "string",
		valueName: "path",
	},
} as const;

const localPortfolioViewsConfigOption = {
	name: "config",
	description: "Path to the saved-view plan file.",
	type: "string",
	valueName: "path",
} as const;

export const cliRegistry: CliCommandDefinition[] = [
	{
		name: "publish",
		description: "Publish local content into Notion using a destination alias.",
		options: [
			{
				name: "request",
				description: "Path to a publish request JSON file.",
				type: "string",
				valueName: "path",
			},
			{
				name: "destination",
				description: "Destination alias to publish into.",
				type: "string",
				valueName: "alias",
			},
			{
				name: "file",
				description: "Path to the input markdown or text file.",
				type: "string",
				valueName: "path",
			},
			{
				name: "dryRun",
				aliases: ["dry-run"],
				description:
					"Force dry-run mode, including request files; conflicts with --live. The default without a request file.",
				type: "boolean",
			},
			{
				name: "live",
				description:
					"Required for every write to Notion; conflicts with --dry-run. With a request file it confirms a live request and never turns a dry run into one.",
				type: "boolean",
			},
			{
				name: "title",
				description: "Override the destination title.",
				type: "string",
				valueName: "text",
			},
			{
				name: "property",
				description: "Repeatable property override in key=value form.",
				type: "string-array",
				valueName: "key=value",
			},
		],
		examples: [
			"tsx src/cli.ts publish --request examples/requests/weekly_review.dry-run.json --dry-run",
			"tsx src/cli.ts publish --destination weekly_reviews --file ./notes/weekly.md --live",
		],
		run: async ({ parsed }: CliInvocation) =>
			runPublishCommand({
				request: asString(parsed.options.request),
				destination: asString(parsed.options.destination),
				file: asString(parsed.options.file),
				dryRun: asBoolean(parsed.options.dryRun),
				live: asBoolean(parsed.options.live),
				title: asString(parsed.options.title),
				property: asStringArray(parsed.options.property),
			}),
	},
	{
		name: "doctor",
		description:
			"Verify local setup, Notion connectivity, and destination config.",
		options: [
			{
				name: "json",
				description: "Emit the doctor report as JSON.",
				type: "boolean",
			},
		],
		run: async ({ parsed }) =>
			runDoctorCommand({ json: asBoolean(parsed.options.json) }),
	},
	{
		name: "destinations",
		description: "Inspect and resolve destination aliases.",
		subcommands: [
			{
				name: "check",
				description: "List configured destination aliases.",
				run: async () => runDestinationsCheckCommand(),
			},
			{
				name: "resolve",
				description: "Resolve and persist live destination IDs.",
				options: [
					{
						name: "write",
						description: "Legacy compatibility flag; ignored.",
						type: "boolean",
					},
				],
				run: async () => runDestinationsResolveCommand(),
			},
		],
	},
	{
		name: "profiles",
		description: "Manage workspace profiles and profile bundles.",
		subcommands: [
			{
				name: "list",
				description: "List available workspace profiles.",
				run: async () => runProfilesListCommand(),
			},
			{
				name: "show",
				description: "Show the active workspace profile and resolved paths.",
				run: async () => runProfilesShowCommand(),
			},
			{
				name: "migrate",
				description:
					"Materialize the legacy single-workspace layout into an explicit default profile.",
				options: [
					{
						name: "write",
						description: "Persist the registry and descriptor files.",
						type: "boolean",
					},
				],
				run: async ({ parsed }) =>
					runProfilesMigrateCommand({ write: asBoolean(parsed.options.write) }),
			},
			{
				name: "export",
				description:
					"Export the active profile into a portable non-secret bundle.",
				options: [
					{
						name: "output",
						description: "Path to the bundle JSON file.",
						type: "string",
						valueName: "path",
						required: true,
					},
				],
				run: async ({ parsed }) =>
					runProfilesExportCommand({ output: asString(parsed.options.output) }),
			},
			{
				name: "diff",
				description:
					"Compare the active profile against another profile or profile bundle.",
				options: [
					{
						name: "against-profile",
						description: "Profile name to compare against.",
						type: "string",
						valueName: "name",
					},
					{
						name: "against-bundle",
						description: "Path to a profile bundle JSON file.",
						type: "string",
						valueName: "path",
					},
					{
						name: "json",
						description: "Emit the diff as JSON.",
						type: "boolean",
					},
				],
				run: async ({ parsed }) =>
					runProfilesDiffCommand({
						againstProfile: asString(parsed.options["against-profile"]),
						againstBundle: asString(parsed.options["against-bundle"]),
						json: asBoolean(parsed.options.json),
					}),
			},
			{
				name: "clone",
				description:
					"Create or refresh a profile from another profile's portable config state.",
				options: [
					{
						name: "source",
						description: "Source profile name.",
						type: "string",
						valueName: "name",
						required: true,
					},
					{
						name: "target",
						description: "Target profile name.",
						type: "string",
						valueName: "name",
						required: true,
					},
					{
						name: "label",
						description: "Optional label for the target profile.",
						type: "string",
						valueName: "text",
					},
					{
						name: "kind",
						description: "Optional profile kind for the target profile.",
						type: "enum",
						valueName: "kind",
						choices: ["primary", "sandbox"],
					},
					{
						name: "write",
						description: "Persist the cloned profile files.",
						type: "boolean",
					},
					{
						name: "json",
						description: "Emit the clone plan as JSON.",
						type: "boolean",
					},
				],
				run: async ({ parsed }) =>
					runProfilesCloneCommand({
						source: asString(parsed.options.source),
						target: asString(parsed.options.target),
						label: asString(parsed.options.label),
						kind: asEnum(parsed.options.kind, ["primary", "sandbox"]),
						write: asBoolean(parsed.options.write),
						json: asBoolean(parsed.options.json),
					}),
			},
			{
				name: "bootstrap",
				description:
					"Initialize a profile safely from the active setup or a non-secret bundle.",
				options: [
					{
						name: "target",
						description: "Target profile name.",
						type: "string",
						valueName: "name",
						required: true,
					},
					{
						name: "from-bundle",
						description: "Optional bundle JSON path to bootstrap from.",
						type: "string",
						valueName: "path",
					},
					{
						name: "kind",
						description: "Optional profile kind for the target profile.",
						type: "enum",
						valueName: "kind",
						choices: ["primary", "sandbox"],
					},
					{
						name: "write",
						description: "Persist only the missing profile files.",
						type: "boolean",
					},
					{
						name: "json",
						description: "Emit the bootstrap plan as JSON.",
						type: "boolean",
					},
				],
				run: async ({ parsed }) =>
					runProfilesBootstrapCommand({
						target: asString(parsed.options.target),
						fromBundle: asString(parsed.options["from-bundle"]),
						kind: asEnum(parsed.options.kind, ["primary", "sandbox"]),
						write: asBoolean(parsed.options.write),
						json: asBoolean(parsed.options.json),
					}),
			},
			{
				name: "upgrade",
				description:
					"Preview or apply profile config-version migrations for the active profile.",
				options: [
					{
						name: "write",
						description: "Persist the migrated profile descriptor.",
						type: "boolean",
					},
					{
						name: "json",
						description: "Emit the upgrade plan as JSON.",
						type: "boolean",
					},
				],
				run: async ({ parsed }) =>
					runProfilesUpgradeCommand({
						write: asBoolean(parsed.options.write),
						json: asBoolean(parsed.options.json),
					}),
			},
			{
				name: "import",
				description:
					"Preview or restore a bundle into a named workspace profile.",
				options: [
					{
						name: "bundle",
						description: "Path to the bundle JSON file.",
						type: "string",
						valueName: "path",
						required: true,
					},
					{
						name: "target",
						description:
							"Target profile name. Defaults to the bundle profile name.",
						type: "string",
						valueName: "name",
					},
					{
						name: "write",
						description: "Persist the imported profile files.",
						type: "boolean",
					},
				],
				run: async ({ parsed }) =>
					runProfilesImportCommand({
						bundle: asString(parsed.options.bundle),
						target: asString(parsed.options.target),
						write: asBoolean(parsed.options.write),
					}),
			},
		],
	},
	{
		name: "logs",
		description: "Inspect recent command run logs and summaries.",
		subcommands: [
			{
				name: "recent",
				description:
					"Show recent completed or failed command runs from the active log directory.",
				options: [
					{
						name: "json",
						description: "Emit recent runs as JSON.",
						type: "boolean",
					},
					{
						name: "limit",
						description: "Maximum number of runs to show.",
						type: "number",
						valueName: "count",
						defaultValue: 10,
					},
				],
				run: async ({ parsed }) =>
					runLogsRecentCommand({
						json: asBoolean(parsed.options.json),
						limit: asNumber(parsed.options.limit) ?? 10,
					}),
			},
		],
	},
	buildFamily("control-tower", "Operate the project control tower.", [
		buildConfigCommand(
			"sync",
			"Refresh control-tower derived fields and command center.",
			[commonOptions.live, commonOptions.today, commonOptions.config],
			({ parsed }) =>
				runControlTowerSyncCommand({
					live: asBoolean(parsed.options.live),
					today: asString(parsed.options.today),
					config: resolveOptionalControlTowerConfigPath({
						config: asString(parsed.options.config),
						positionals: parsed.positionals,
					}),
				}),
		),
		buildConfigCommand(
			"review-packet",
			"Publish or preview the weekly review packet.",
			[
				commonOptions.live,
				commonOptions.today,
				commonOptions.config,
				{
					name: "include-next-phase",
					description: "Include the next-phase brief section.",
					type: "boolean",
				},
			],
			({ parsed }) =>
				runReviewPacketCommand({
					live: asBoolean(parsed.options.live),
					today: asString(parsed.options.today),
					includeNextPhase: asBoolean(parsed.options["include-next-phase"]),
					config: resolveOptionalControlTowerConfigPath({
						config: asString(parsed.options.config),
						positionals: parsed.positionals,
					}),
				}),
		),
		buildConfigCommand(
			"operator-brief",
			"Print the current daily operator brief across signals, review recovery, stale-active, and orphan follow-through.",
			[
				commonOptions.today,
				commonOptions.config,
				{
					name: "lookback-days",
					description: "Signal lookback window for priority risk ranking.",
					type: "number",
					valueName: "days",
				},
				{
					name: "packet-stale-days",
					description: "Task-activity age threshold for packet staleness.",
					type: "number",
					valueName: "days",
				},
			],
			({ parsed }) =>
				runOperatorBriefCommand({
					today: asString(parsed.options.today),
					config: resolveOptionalControlTowerConfigPath({
						config: asString(parsed.options.config),
						positionals: parsed.positionals,
					}),
					lookbackDays: asNumber(parsed.options["lookback-days"]),
					packetStaleDays: asNumber(parsed.options["packet-stale-days"]),
				}),
		),
		buildConfigCommand(
			"packet-follow-through",
			"Rank existing work packets that need operator follow-through.",
			[
				commonOptions.live,
				commonOptions.today,
				commonOptions.config,
				{
					name: "limit",
					description: "Maximum number of packet follow-through rows to show.",
					type: "number",
					valueName: "count",
				},
				{
					name: "include-all-open",
					description:
						"Include every open packet, not just follow-through attention rows.",
					type: "boolean",
				},
				{
					name: "create-signal-tasks",
					description:
						"Create one first task for signal-risk repair packets that have no open task (requires --live).",
					type: "boolean",
				},
			],
			({ parsed }) =>
				runPacketFollowThroughCommand({
					live: asBoolean(parsed.options.live),
					today: asString(parsed.options.today),
					config: resolveOptionalControlTowerConfigPath({
						config: asString(parsed.options.config),
						positionals: parsed.positionals,
					}),
					limit: asNumber(parsed.options.limit),
					includeAllOpen: asBoolean(parsed.options["include-all-open"]),
					createSignalTasks: asBoolean(parsed.options["create-signal-tasks"]),
				}),
		),
		buildConfigCommand(
			"packet-prioritizer",
			"Rank open work packets by recommendation, signal, freshness, and task-staleness signals.",
			[
				commonOptions.today,
				commonOptions.config,
				{
					name: "limit",
					description: "Maximum number of packet priority rows to show.",
					type: "number",
					valueName: "count",
				},
				{
					name: "lookback-days",
					description: "External signal lookback window for priority scoring.",
					type: "number",
					valueName: "days",
				},
			],
			({ parsed }) =>
				runPacketPrioritizerCommand({
					today: asString(parsed.options.today),
					config: resolveOptionalControlTowerConfigPath({
						config: asString(parsed.options.config),
						positionals: parsed.positionals,
					}),
					limit: asNumber(parsed.options.limit),
					lookbackDays: asNumber(parsed.options["lookback-days"]),
				}),
		),
		buildConfigCommand(
			"today",
			"Print or patch a ranked daily focus section from packet priority and follow-through signals.",
			[
				commonOptions.live,
				commonOptions.today,
				commonOptions.config,
				{
					name: "limit",
					description: "Maximum number of daily focus rows to show.",
					type: "number",
					valueName: "count",
				},
				{
					name: "lookback-days",
					description: "External signal lookback window for priority scoring.",
					type: "number",
					valueName: "days",
				},
			],
			({ parsed }) =>
				runTodayFocusCommand({
					live: asBoolean(parsed.options.live),
					today: asString(parsed.options.today),
					config: resolveOptionalControlTowerConfigPath({
						config: asString(parsed.options.config),
						positionals: parsed.positionals,
					}),
					limit: asNumber(parsed.options.limit),
					lookbackDays: asNumber(parsed.options["lookback-days"]),
				}),
		),
		buildConfigCommand(
			"managed-section-audit",
			"Inspect whether a managed weekly-review section is addressable through top-level Notion blocks.",
			[
				commonOptions.today,
				commonOptions.config,
				{
					name: "section",
					description: "Managed section to inspect.",
					type: "string",
					valueName: "name",
					defaultValue: "today-focus",
				},
			],
			({ parsed }) =>
				runManagedSectionBlockAuditCommand({
					today: asString(parsed.options.today),
					config: resolveOptionalControlTowerConfigPath({
						config: asString(parsed.options.config),
						positionals: parsed.positionals,
					}),
					section: asString(parsed.options.section),
				}),
		),
		buildConfigCommand(
			"phase-closeout",
			"Close a roadmap phase and persist repo memory artifacts.",
			[
				commonOptions.today,
				commonOptions.config,
				{
					name: "phase",
					description: "Specific phase number to close.",
					type: "number",
					valueName: "number",
				},
			],
			({ parsed }) =>
				runPhaseCloseoutCommand({
					phase: asNumber(parsed.options.phase),
					today: asString(parsed.options.today),
					config: resolveOptionalControlTowerConfigPath({
						config: asString(parsed.options.config),
						positionals: parsed.positionals,
					}),
				}),
		),
		buildConfigCommand(
			"views-plan",
			"Print the saved-view sync plan.",
			[localPortfolioViewsConfigOption],
			({ parsed }) =>
				runLocalPortfolioViewsPlanCommand({
					config: asString(parsed.options.config) ?? parsed.positionals[0],
				}),
		),
		buildConfigCommand(
			"views-validate",
			"Validate the saved-view plan against the live schema.",
			[localPortfolioViewsConfigOption],
			({ parsed }) =>
				runLocalPortfolioViewsValidateCommand({
					config: asString(parsed.options.config) ?? parsed.positionals[0],
				}),
		),
		buildConfigCommand(
			"trend-analysis",
			"Read historical project snapshots and report queue changes and stale evidence trends.",
			[commonOptions.live, commonOptions.today, commonOptions.config],
			({ parsed }) =>
				runTrendAnalysisCommand({
					live: asBoolean(parsed.options.live),
					today: asString(parsed.options.today),
					config: resolveOptionalControlTowerConfigPath({
						config: asString(parsed.options.config),
						positionals: parsed.positionals,
					}),
				}),
		),
		buildConfigCommand(
			"export-project-snapshot",
			"Atomically write a JSON snapshot of project state for personal-ops consumption.",
			[
				commonOptions.today,
				commonOptions.config,
				commonOptions.configSha256,
				commonOptions.output,
			],
			({ parsed }) =>
				runExportProjectSnapshotCommand({
					today: asString(parsed.options.today),
					output: asString(parsed.options.output),
					configSha256: asString(parsed.options.configSha256),
					config: resolveOptionalControlTowerConfigPath({
						config: asString(parsed.options.config),
						positionals: parsed.positionals,
					}),
				}),
		),
		buildConfigCommand(
			"schema-report",
			"Analyze Local Portfolio Projects property usage to guide schema pruning.",
			[commonOptions.config],
			({ parsed }) =>
				runSchemaReportCommand({
					config: resolveOptionalControlTowerConfigPath({
						config: asString(parsed.options.config),
						positionals: parsed.positionals,
					}),
				}),
		),
		buildConfigCommand(
			"review-recovery",
			"Refresh overdue review rows and patch small review metadata gaps.",
			[
				commonOptions.live,
				commonOptions.today,
				commonOptions.config,
				{
					name: "limit",
					description: "Maximum number of review recovery rows to update.",
					type: "number",
					valueName: "count",
				},
				{
					name: "include-metadata-gaps",
					description:
						"Also include rows missing Next Move or Last Active, even when they are not overdue.",
					type: "boolean",
				},
				{
					name: "project-title",
					description:
						"Repeatable exact Local Portfolio Project title filter for review-recovery dry-runs and live writes.",
					type: "string-array",
					valueName: "title",
				},
			],
			({ parsed }) =>
				runReviewRecoveryCommand({
					live: asBoolean(parsed.options.live),
					today: asString(parsed.options.today),
					config: resolveOptionalControlTowerConfigPath({
						config: asString(parsed.options.config),
						positionals: parsed.positionals,
					}),
					limit: asNumber(parsed.options.limit),
					includeMetadataGaps: asBoolean(
						parsed.options["include-metadata-gaps"],
					),
					projectTitles: asStringArray(parsed.options["project-title"]),
				}),
		),
		buildConfigCommand(
			"stale-active-rescue",
			"Report stale Active Build projects with reasons and next actions.",
			[
				commonOptions.live,
				commonOptions.today,
				commonOptions.config,
				{
					name: "limit",
					description:
						"Maximum number of stale active projects to include and update.",
					type: "number",
					valueName: "count",
				},
				{
					name: "missing-repos-only",
					description:
						"Only plan or apply updates for stale active projects without a matching local repo.",
					type: "boolean",
				},
			],
			({ parsed }) =>
				runStaleActiveRescueCommand({
					live: asBoolean(parsed.options.live),
					today: asString(parsed.options.today),
					config: resolveOptionalControlTowerConfigPath({
						config: asString(parsed.options.config),
						positionals: parsed.positionals,
					}),
					limit: asNumber(parsed.options.limit),
					missingReposOnly: asBoolean(parsed.options["missing-repos-only"]),
				}),
		),
		buildConfigCommand(
			"repo-mapping-audit",
			"Report decision queue and repo mapping cleanup rows.",
			[
				commonOptions.today,
				commonOptions.config,
				{
					name: "projects-root",
					description:
						"Local projects root to compare against Notion mappings.",
					type: "string",
					valueName: "path",
				},
				{
					name: "project-registry-path",
					description:
						"GithubRepoAuditor generated project-registry.json to load projection policy from.",
					type: "string",
					valueName: "path",
				},
				{
					name: "limit",
					description: "Maximum number of attention rows to include.",
					type: "number",
					valueName: "count",
				},
				{
					name: "include-all-gaps",
					description:
						"Include mapping gaps outside the active decision queues.",
					type: "boolean",
				},
				{
					name: "live-normalize-local-paths",
					description:
						"Apply safe Local Path normalizations found by the audit.",
					type: "boolean",
				},
			],
			({ parsed }) =>
				runRepoMappingAuditCommand({
					today: asString(parsed.options.today),
					config: resolveOptionalControlTowerConfigPath({
						config: asString(parsed.options.config),
						positionals: parsed.positionals,
					}),
					projectsRoot: asString(parsed.options["projects-root"]),
					projectRegistryPath: asString(
						parsed.options["project-registry-path"],
					),
					limit: asNumber(parsed.options.limit),
					includeAllGaps: asBoolean(parsed.options["include-all-gaps"]),
					liveNormalizeLocalPaths: asBoolean(
						parsed.options["live-normalize-local-paths"],
					),
				}),
		),
	]),
	buildFamily("execution", "Run execution-system workflows.", [
		buildConfigCommand(
			"sync",
			"Refresh execution briefs, metrics, and command center content.",
			[
				commonOptions.live,
				commonOptions.today,
				commonOptions.config,
				{
					name: "project-limit",
					description:
						"Limit project-page brief writes for a scoped execution repair batch.",
					type: "number",
					valueName: "count",
				},
				{
					name: "project-offset",
					description:
						"Offset project-page brief writes for a scoped execution repair batch.",
					type: "number",
					valueName: "count",
				},
				{
					name: "project-concurrency",
					description: "Number of project brief writes to run in parallel.",
					type: "number",
					valueName: "count",
				},
				{
					name: "skip-known-blocked-markdown",
					description:
						"Skip project-page markdown writes listed in the blocked markdown registry.",
					type: "boolean",
				},
			],
			({ parsed }) =>
				runExecutionSyncCommand({
					live: asBoolean(parsed.options.live),
					today: asString(parsed.options.today),
					config: resolveOptionalControlTowerConfigPath({
						config: asString(parsed.options.config),
						positionals: parsed.positionals,
					}),
					projectLimit: asNumber(parsed.options["project-limit"]),
					projectOffset: asNumber(parsed.options["project-offset"]),
					projectConcurrency: asNumber(parsed.options["project-concurrency"]),
					skipKnownBlockedMarkdown: asBoolean(
						parsed.options["skip-known-blocked-markdown"],
					),
				}),
		),
		{
			name: "views-validate",
			description:
				"Validate the execution saved-view plan against the live schema.",
			run: async () => runExecutionViewsValidateCommand(),
		},
		buildConfigCommand(
			"weekly-plan",
			"Generate or publish the weekly execution planning packet.",
			[
				commonOptions.live,
				commonOptions.today,
				commonOptions.config,
				{
					name: "include-next-phase",
					description: "Include the next-phase brief in the weekly packet.",
					type: "boolean",
				},
			],
			({ parsed }) =>
				runWeeklyPlanCommand({
					live: asBoolean(parsed.options.live),
					today: asString(parsed.options.today),
					includeNextPhase: asBoolean(parsed.options["include-next-phase"]),
					config: resolveOptionalControlTowerConfigPath({
						config: asString(parsed.options.config),
						positionals: parsed.positionals,
					}),
				}),
		),
	]),
	buildFamily(
		"intelligence",
		"Run intelligence and recommendation workflows.",
		[
			buildConfigCommand(
				"sync",
				"Refresh recommendation briefs and intelligence command center content.",
				[
					commonOptions.live,
					commonOptions.today,
					commonOptions.config,
					{
						name: "project-limit",
						description:
							"Limit project-page brief writes for a scoped intelligence repair batch.",
						type: "number",
						valueName: "count",
					},
					{
						name: "project-offset",
						description:
							"Offset project-page brief writes for a scoped intelligence repair batch.",
						type: "number",
						valueName: "count",
					},
					{
						name: "project-concurrency",
						description: "Number of project brief writes to run in parallel.",
						type: "number",
						valueName: "count",
					},
					{
						name: "skip-known-blocked-markdown",
						description:
							"Skip project-page markdown writes listed in the blocked markdown registry.",
						type: "boolean",
					},
				],
				({ parsed }) =>
					runIntelligenceSyncCommand({
						live: asBoolean(parsed.options.live),
						today: asString(parsed.options.today),
						config: resolveOptionalControlTowerConfigPath({
							config: asString(parsed.options.config),
							positionals: parsed.positionals,
						}),
						projectLimit: asNumber(parsed.options["project-limit"]),
						projectOffset: asNumber(parsed.options["project-offset"]),
						projectConcurrency: asNumber(parsed.options["project-concurrency"]),
						skipKnownBlockedMarkdown: asBoolean(
							parsed.options["skip-known-blocked-markdown"],
						),
					}),
			),
			buildConfigCommand(
				"views-validate",
				"Validate the intelligence saved-view plan against the live schema.",
				[commonOptions.config],
				({ parsed }) =>
					runIntelligenceViewsValidateCommand({
						config: resolveOptionalControlTowerConfigPath({
							config: asString(parsed.options.config),
							positionals: parsed.positionals,
						}),
					}),
			),
			buildConfigCommand(
				"recommendation-run",
				"Create a recommendation run record and weekly intelligence summary.",
				[
					commonOptions.live,
					commonOptions.today,
					commonOptions.config,
					{
						name: "type",
						description: "Recommendation run type.",
						type: "enum",
						valueName: "type",
						choices: ["weekly", "daily", "adhoc"],
						defaultValue: "weekly",
					},
				],
				({ parsed }) =>
					runRecommendationRunCommand({
						live: asBoolean(parsed.options.live),
						today: asString(parsed.options.today),
						type:
							(asString(parsed.options.type) as
								"weekly" | "daily" | "adhoc" | undefined) ?? "weekly",
						config: resolveOptionalControlTowerConfigPath({
							config: asString(parsed.options.config),
							positionals: parsed.positionals,
						}),
					}),
			),
			buildConfigCommand(
				"link-suggestions-sync",
				"Generate or publish suggested project support links.",
				[commonOptions.live, commonOptions.config],
				({ parsed }) =>
					runLinkSuggestionsSyncCommand({
						live: asBoolean(parsed.options.live),
						config: resolveOptionalControlTowerConfigPath({
							config: asString(parsed.options.config),
							positionals: parsed.positionals,
						}),
					}),
			),
		],
	),
	buildFamily("signals", "Run external-signal and activity workflows.", [
		buildConfigCommand(
			"sync",
			"Sync external provider signals into the Notion system.",
			[
				commonOptions.live,
				commonOptions.today,
				commonOptions.config,
				{
					name: "provider",
					description: "Provider selection.",
					type: "enum",
					valueName: "provider",
					choices: [
						"github",
						"vercel",
						"notification_hub",
						"repo_auditor",
						"all",
					],
					defaultValue: "all",
				},
				{
					name: "source-limit",
					description: "Optional maximum number of active sources to sync.",
					type: "number",
					valueName: "count",
				},
				{
					name: "max-events-per-source",
					description: "Optional override for events fetched per source.",
					type: "number",
					valueName: "count",
				},
				{
					name: "write-scope",
					description: "Limit live writes to a resumable sync stage.",
					type: "enum",
					valueName: "scope",
					choices: ["full", "providers", "project-pages", "portfolio-sections"],
					defaultValue: "full",
				},
				{
					name: "project-limit",
					description:
						"Maximum number of project pages to refresh in project-pages scope.",
					type: "number",
					valueName: "count",
				},
				{
					name: "project-offset",
					description:
						"Stable project-page batch offset for project-pages scope.",
					type: "number",
					valueName: "count",
				},
				{
					name: "project-concurrency",
					description: "Number of project brief writes to run in parallel.",
					type: "number",
					valueName: "count",
				},
				{
					name: "skip-known-blocked-markdown",
					description:
						"Skip project-page markdown writes listed in the blocked markdown registry.",
					type: "boolean",
				},
			],
			({ parsed }) =>
				runExternalSignalSyncCommand({
					live: asBoolean(parsed.options.live),
					today: asString(parsed.options.today),
					provider:
						(asString(parsed.options.provider) as
							| "github"
							| "vercel"
							| "notification_hub"
							| "repo_auditor"
							| "all"
							| undefined) ?? "all",
					sourceLimit: asNumber(parsed.options["source-limit"]),
					maxEventsPerSource: asNumber(parsed.options["max-events-per-source"]),
					writeScope:
						(asString(parsed.options["write-scope"]) as
							| "full"
							| "providers"
							| "project-pages"
							| "portfolio-sections"
							| undefined) ?? "full",
					projectLimit: asNumber(parsed.options["project-limit"]),
					projectOffset: asNumber(parsed.options["project-offset"]),
					projectConcurrency: asNumber(parsed.options["project-concurrency"]),
					skipKnownBlockedMarkdown: asBoolean(
						parsed.options["skip-known-blocked-markdown"],
					),
					config: resolveOptionalControlTowerConfigPath({
						config: asString(parsed.options.config),
						positionals: parsed.positionals,
					}),
				}),
		),
		buildConfigCommand(
			"seed-mappings",
			"Seed external signal source mappings for priority projects.",
			[
				commonOptions.live,
				commonOptions.config,
				{
					name: "limit",
					description: "Maximum number of seed mappings to create.",
					type: "number",
					valueName: "count",
					defaultValue: 15,
				},
			],
			({ parsed }) =>
				runExternalSignalSeedMappingsCommand({
					live: asBoolean(parsed.options.live),
					limit: asNumber(parsed.options.limit) ?? 15,
					config: resolveOptionalControlTowerConfigPath({
						config: asString(parsed.options.config),
						positionals: parsed.positionals,
					}),
				}),
		),
		buildConfigCommand(
			"activity-refresh",
			"Refresh latest activity and build evidence on project rows.",
			[
				commonOptions.live,
				commonOptions.config,
				{
					name: "limit",
					description: "Limit the number of changed projects shown in output.",
					type: "number",
					valueName: "count",
					defaultValue: 10,
				},
			],
			({ parsed }) =>
				runActivityRefreshCommand({
					live: asBoolean(parsed.options.live),
					limit: asNumber(parsed.options.limit) ?? 10,
					config: resolveOptionalControlTowerConfigPath({
						config: asString(parsed.options.config),
						positionals: parsed.positionals,
					}),
				}),
		),
		buildConfigCommand(
			"views-validate",
			"Validate the external-signal saved-view plan against the live schema.",
			[commonOptions.config],
			({ parsed }) =>
				runExternalSignalViewsValidateCommand({
					config: resolveOptionalControlTowerConfigPath({
						config: asString(parsed.options.config),
						positionals: parsed.positionals,
					}),
				}),
		),
		buildConfigCommand(
			"provider-expansion-audit",
			"Audit whether non-GitHub provider expansion is ready for a bounded pilot.",
			[commonOptions.config],
			({ parsed }) =>
				runProviderExpansionAuditCommand({
					config: resolveOptionalControlTowerConfigPath({
						config: asString(parsed.options.config),
						positionals: parsed.positionals,
					}),
				}),
		),
		buildConfigCommand(
			"coordination-snapshot",
			"Dry-run or approved live ingestion of a Personal Ops coordination snapshot export.",
			[
				commonOptions.live,
				commonOptions.config,
				{
					name: "input",
					description: "Path to personal-ops coordination export JSON.",
					type: "string",
					valueName: "path",
					required: true,
				},
				{
					name: "write-scope",
					description:
						"Limit live writes to the approved coordination ingestion stage.",
					type: "enum",
					valueName: "scope",
					choices: ["none", "events"],
					defaultValue: "none",
				},
				{
					name: "confirm-live",
					description: "Confirm the approved External Signal Events write.",
					type: "boolean",
				},
				{
					name: "json",
					description: "Emit the ingestion plan as JSON.",
					type: "boolean",
				},
				{
					name: "display",
					description:
						"Include the read-only Notion display model for the coordination ledger pilot.",
					type: "boolean",
				},
				{
					name: "read-back",
					description:
						"Read back External Signal Events by dedupe key without writing.",
					type: "boolean",
				},
			],
			({ parsed }) =>
				runCoordinationSnapshotIngestionPlanCommand({
					input: asString(parsed.options.input),
					json: asBoolean(parsed.options.json),
					live: asBoolean(parsed.options.live),
					display: asBoolean(parsed.options.display),
					readBack: asBoolean(parsed.options["read-back"]),
					writeScope:
						(asString(parsed.options["write-scope"]) as
							"none" | "events" | undefined) ?? "none",
					confirmLive: asBoolean(parsed.options["confirm-live"]),
					config: resolveOptionalControlTowerConfigPath({
						config: asString(parsed.options.config),
						positionals: parsed.positionals,
					}),
				}),
		),
		buildConfigCommand(
			"morning-brief",
			"Aggregate recent signal events by severity and patch a morning brief section on the weekly review page.",
			[
				commonOptions.live,
				commonOptions.today,
				commonOptions.config,
				{
					name: "lookback-days",
					description: "Number of days of events to include (default: 1).",
					type: "number",
					valueName: "days",
				},
				{
					name: "synthesize",
					description:
						"Call Claude API (Haiku) to synthesize a 2-sentence action brief per top Risk project. Requires ANTHROPIC_API_KEY.",
					type: "boolean",
				},
			],
			({ parsed }) =>
				runMorningBriefCommand({
					live: asBoolean(parsed.options.live),
					today: asString(parsed.options.today),
					config: resolveOptionalControlTowerConfigPath({
						config: asString(parsed.options.config),
						positionals: parsed.positionals,
					}),
					lookbackDays: asNumber(parsed.options["lookback-days"]),
					synthesize: asBoolean(parsed.options.synthesize),
				}),
		),
	]),
	buildFamily("governance", "Run governance and actuation workflows.", [
		buildConfigCommand(
			"audit",
			"Audit the governance policy and webhook posture.",
			[commonOptions.config],
			({ parsed }) =>
				runGovernanceAuditCommand({
					config: resolveOptionalControlTowerConfigPath({
						config: asString(parsed.options.config),
						positionals: parsed.positionals,
					}),
				}),
		),
		buildConfigCommand(
			"health-report",
			"Print a compact governance and actuation health snapshot.",
			[commonOptions.config],
			({ parsed }) =>
				runGovernanceHealthReportCommand({
					config: resolveOptionalControlTowerConfigPath({
						config: asString(parsed.options.config),
						positionals: parsed.positionals,
					}),
				}),
		),
		buildConfigCommand(
			"views-validate",
			"Validate the governance saved-view plan against the live schema.",
			[commonOptions.config],
			({ parsed }) =>
				runGovernanceViewsValidateCommand({
					config: resolveOptionalControlTowerConfigPath({
						config: asString(parsed.options.config),
						positionals: parsed.positionals,
					}),
				}),
		),
		buildConfigCommand(
			"action-request-sync",
			"Refresh action-request, governance, and actuation summaries.",
			[commonOptions.live, commonOptions.today, commonOptions.config],
			({ parsed }) =>
				runActionRequestSyncCommand({
					live: asBoolean(parsed.options.live),
					today: asString(parsed.options.today),
					config: resolveOptionalControlTowerConfigPath({
						config: asString(parsed.options.config),
						positionals: parsed.positionals,
					}),
				}),
		),
		buildConfigCommand(
			"actuation-audit",
			"Audit the GitHub actuation lane and allowlisted target posture.",
			[commonOptions.config],
			({ parsed }) =>
				runActuationAuditCommand({
					config: resolveOptionalControlTowerConfigPath({
						config: asString(parsed.options.config),
						positionals: parsed.positionals,
					}),
				}),
		),
		buildConfigCommand(
			"action-dry-run",
			"Run a dry-run execution preview for one action request.",
			[
				commonOptions.config,
				{
					name: "request",
					description: "Action request page ID.",
					type: "string",
					valueName: "page-id",
					required: true,
				},
			],
			({ parsed }) =>
				runActionDryRunCommand({
					request: asString(parsed.options.request),
					config: resolveOptionalControlTowerConfigPath({
						config: asString(parsed.options.config),
						positionals: parsed.positionals,
					}),
				}),
		),
		buildConfigCommand(
			"action-runner",
			"Run approved action requests in dry-run or live mode.",
			[
				commonOptions.config,
				{
					name: "request",
					description: "Optional action request page ID override.",
					type: "string",
					valueName: "page-id",
				},
				{
					name: "mode",
					description: "Execution mode.",
					type: "enum",
					valueName: "mode",
					choices: ["dry-run", "live"],
					defaultValue: "dry-run",
				},
				{
					name: "limit",
					description: "Optional maximum number of requests to execute.",
					type: "number",
					valueName: "count",
				},
			],
			({ parsed }) =>
				runActionRunnerCommand({
					request: asString(parsed.options.request),
					mode:
						(asString(parsed.options.mode) as "dry-run" | "live" | undefined) ??
						"dry-run",
					limit: asNumber(parsed.options.limit),
					config: resolveOptionalControlTowerConfigPath({
						config: asString(parsed.options.config),
						positionals: parsed.positionals,
					}),
				}),
		),
		buildConfigCommand(
			"webhook-shadow-drain",
			"Drain captured webhook receipts into Notion governance records.",
			[commonOptions.config],
			({ parsed }) =>
				runWebhookShadowDrainCommand({
					config: resolveOptionalControlTowerConfigPath({
						config: asString(parsed.options.config),
						positionals: parsed.positionals,
					}),
				}),
		),
		buildConfigCommand(
			"webhook-reconcile",
			"List webhook deliveries that still need reconcile follow-up.",
			[
				commonOptions.config,
				{
					name: "provider",
					description: "Provider selection.",
					type: "enum",
					valueName: "provider",
					choices: ["github", "vercel", "google_calendar"],
					defaultValue: "github",
				},
			],
			({ parsed }) =>
				runWebhookReconcileCommand({
					provider:
						(asString(parsed.options.provider) as
							"github" | "vercel" | "google_calendar" | undefined) ?? "github",
					config: resolveOptionalControlTowerConfigPath({
						config: asString(parsed.options.config),
						positionals: parsed.positionals,
					}),
				}),
		),
		buildConfigCommand(
			"orphan-classify",
			"Classify orphan projects (no linked records) into deterministic disposition buckets.",
			[
				commonOptions.live,
				commonOptions.today,
				commonOptions.config,
				{
					name: "project-title",
					description:
						"Repeatable exact Local Portfolio Project title filter for orphan dry-runs and live writes.",
					type: "string-array",
					valueName: "title",
				},
				{
					name: "create-packets",
					description:
						"Create work_packets rows for viable_needs_kickoff projects (requires --live).",
					type: "boolean",
				},
				{
					name: "request-approval",
					description:
						"Create or refresh approval requests for orphan kickoff packets (requires --live).",
					type: "boolean",
				},
				{
					name: "approve",
					description:
						"Auto-approve orphan kickoff approval requests during live mode.",
					type: "boolean",
				},
				{
					name: "create-approved-packets",
					description:
						"Create kickoff packets only for already-approved orphan approval requests (requires --live).",
					type: "boolean",
				},
			],
			({ parsed }) =>
				runOrphanClassificationCommand({
					live: asBoolean(parsed.options.live),
					today: asString(parsed.options.today),
					config: resolveOptionalControlTowerConfigPath({
						config: asString(parsed.options.config),
						positionals: parsed.positionals,
					}),
					createPackets: asBoolean(parsed.options["create-packets"]),
					projectTitles: asStringArray(parsed.options["project-title"]),
					requestApproval: asBoolean(parsed.options["request-approval"]),
					approve: asBoolean(parsed.options.approve),
					createApprovedPackets: asBoolean(
						parsed.options["create-approved-packets"],
					),
				}),
		),
	]),
	buildFamily("rollout", "Run project rollout flows.", [
		buildConfigCommand(
			"operational",
			"Classify rollout candidates and optionally run the pilot flow.",
			[
				commonOptions.live,
				commonOptions.today,
				commonOptions.config,
				{
					name: "run-pilot-dry-run",
					description:
						"Run the pilot request in dry-run mode after classification.",
					type: "boolean",
				},
				{
					name: "run-pilot-live",
					description: "Run the pilot request live after classification.",
					type: "boolean",
				},
				{
					name: "approve-pilot",
					description: "Auto-approve the pilot request during live mode.",
					type: "boolean",
				},
			],
			({ parsed }) =>
				runOperationalRolloutCommand({
					live: asBoolean(parsed.options.live),
					today: asString(parsed.options.today),
					runPilotDryRun: asBoolean(parsed.options["run-pilot-dry-run"]),
					runPilotLive: asBoolean(parsed.options["run-pilot-live"]),
					approvePilot: asBoolean(parsed.options["approve-pilot"]),
					config: resolveOptionalControlTowerConfigPath({
						config: asString(parsed.options.config),
						positionals: parsed.positionals,
					}),
				}),
		),
		buildConfigCommand(
			"cohort",
			"Run the bounded cohort rollout for the selected projects.",
			[
				commonOptions.live,
				commonOptions.today,
				commonOptions.config,
				{
					name: "approve",
					description: "Auto-approve the created requests during live mode.",
					type: "boolean",
				},
				{
					name: "run-dry",
					description: "Run dry-run execution steps after creating requests.",
					type: "boolean",
				},
				{
					name: "run-live",
					description: "Run live execution steps after creating requests.",
					type: "boolean",
				},
				{
					name: "projects",
					description: "Comma-separated cohort project titles.",
					type: "string",
					valueName: "titles",
				},
			],
			({ parsed }) =>
				runCohortRolloutCommand({
					live: asBoolean(parsed.options.live),
					approve: asBoolean(parsed.options.approve),
					runDry: asBoolean(parsed.options["run-dry"]),
					runLive: asBoolean(parsed.options["run-live"]),
					today: asString(parsed.options.today),
					projects: asString(parsed.options.projects),
					config: resolveOptionalControlTowerConfigPath({
						config: asString(parsed.options.config),
						positionals: parsed.positionals,
					}),
				}),
		),
		{
			name: "vercel-readiness",
			description:
				"Audit whether the Vercel rollout manifest is ready for rollout execution.",
			options: [
				commonOptions.config,
				{
					name: "manifest",
					description: "Path to the Vercel rollout manifest file.",
					type: "string",
					valueName: "path",
				},
			],
			run: async ({ parsed }) =>
				runVercelRolloutReadinessCommand({
					config: resolveOptionalControlTowerConfigPath({
						config: asString(parsed.options.config),
						positionals: parsed.positionals,
					}),
					manifest: asString(parsed.options.manifest),
				}),
		},
	]),
	buildFamily("bridge-db", "Sync bridge-db activity log entries into Notion.", [
		buildConfigCommand(
			"sync",
			"Flush SHIPPED+unprocessed activity_log rows into the Notion Build Log.",
			[
				commonOptions.live,
				commonOptions.today,
				commonOptions.config,
				{
					name: "limit",
					description: "Maximum rows to process in one run (default: 50).",
					type: "number",
					valueName: "count",
				},
				{
					name: "db-path",
					description:
						"Override path to bridge.db (defaults to BRIDGE_DB_PATH env var or ~/.local/share/bridge-db/bridge.db).",
					type: "string",
					valueName: "path",
				},
				{
					name: "shipped-only",
					description:
						"Process only SHIPPED rows and skip personal-ops event rows.",
					type: "boolean",
				},
				{
					name: "ops-only",
					description:
						"Process only personal-ops event rows and skip SHIPPED rows.",
					type: "boolean",
				},
			],
			async ({ parsed }) => {
				// Result is returned for programmatic callers/tests (P1); the CLI
				// relies on the command's own console summary.
				await runBridgeDbSyncCommand({
					live: asBoolean(parsed.options.live),
					today: asString(parsed.options.today),
					config: resolveOptionalControlTowerConfigPath({
						config: asString(parsed.options.config),
						positionals: parsed.positionals,
					}),
					limit: asNumber(parsed.options.limit),
					dbPath: asString(parsed.options["db-path"]),
					shippedOnly: asBoolean(parsed.options["shipped-only"]),
					opsOnly: asBoolean(parsed.options["ops-only"]),
				});
			},
		),
		buildConfigCommand(
			"status",
			"Report bridge-db row counts and last processed row without making any writes.",
			[
				{
					name: "db-path",
					description:
						"Override path to bridge.db (defaults to BRIDGE_DB_PATH env var or ~/.local/share/bridge-db/bridge.db).",
					type: "string",
					valueName: "path",
				},
			],
			({ parsed }) =>
				Promise.resolve(
					runBridgeDbStatusCommand({
						dbPath: asString(parsed.options["db-path"]),
					}),
				),
		),
	]),
	buildFamily("maintenance", "Run recurring portfolio maintenance workflows.", [
		buildConfigCommand(
			"weekly-refresh",
			"Run the safe weekly refresh orchestrator.",
			[
				commonOptions.live,
				commonOptions.today,
				commonOptions.config,
				{
					name: "fast",
					description:
						"Use the fast weekly triage profile: scoped project batches, known-blocked markdown skipping, streamed child progress, and lower retry budget.",
					type: "boolean",
				},
				{
					name: "confirm-full-live",
					description:
						"Required with --live to confirm the full multi-lane weekly write sequence.",
					type: "boolean",
				},
				{
					name: "owner",
					description: "GitHub owner used for support maintenance.",
					type: "string",
					valueName: "owner",
				},
				{
					name: "signal-source-limit",
					description:
						"Optional cap for GitHub sources during the weekly external-signal step.",
					type: "number",
					valueName: "count",
				},
				{
					name: "signal-max-events-per-source",
					description:
						"Optional cap for events fetched per GitHub source during the weekly external-signal step.",
					type: "number",
					valueName: "count",
				},
				{
					name: "only",
					description:
						"Run only the named weekly step. Repeat or pass comma-separated values.",
					type: "string-array",
					valueName: "step",
				},
				{
					name: "skip",
					description:
						"Skip the named weekly step. Repeat or pass comma-separated values.",
					type: "string-array",
					valueName: "step",
				},
				{
					name: "max-project-pages",
					description:
						"Limit project-page writes during the external-signal step.",
					type: "number",
					valueName: "count",
				},
				{
					name: "project-offset",
					description:
						"Offset project-page writes during the external-signal step.",
					type: "number",
					valueName: "count",
				},
				{
					name: "project-concurrency",
					description:
						"Number of project brief writes to run in parallel during project-refresh steps.",
					type: "number",
					valueName: "count",
				},
				{
					name: "step-timeout-minutes",
					description:
						"Set a minimum child-command timeout while preserving longer lane defaults.",
					type: "number",
					valueName: "minutes",
				},
				{
					name: "max-step-attempts",
					description: "Override retry attempts for each weekly child command.",
					type: "number",
					valueName: "count",
				},
				{
					name: "summary-first",
					description:
						"Print a compact troubleshooting summary before the full JSON output.",
					type: "boolean",
				},
				{
					name: "skip-known-blocked-markdown",
					description:
						"Skip project-page markdown writes listed in the blocked markdown registry.",
					type: "boolean",
				},
				{
					name: "stream-child-output",
					description:
						"Stream weekly child-command progress logs to stderr while preserving JSON stdout.",
					type: "boolean",
				},
			],
			({ parsed }) =>
				runWeeklyRefreshCommand({
					fast: asBoolean(parsed.options.fast),
					live: asBoolean(parsed.options.live),
					confirmFullLive: asBoolean(parsed.options["confirm-full-live"]),
					today: asString(parsed.options.today),
					config: resolveOptionalControlTowerConfigPath({
						config: asString(parsed.options.config),
						positionals: parsed.positionals,
					}),
					owner: asString(parsed.options.owner),
					signalSourceLimit: asNumber(parsed.options["signal-source-limit"]),
					signalMaxEventsPerSource: asNumber(
						parsed.options["signal-max-events-per-source"],
					),
					only: asStringArray(parsed.options.only),
					skip: asStringArray(parsed.options.skip),
					maxProjectPages: asNumber(parsed.options["max-project-pages"]),
					projectOffset: asNumber(parsed.options["project-offset"]),
					projectConcurrency: asNumber(parsed.options["project-concurrency"]),
					stepTimeoutMinutes: asNumber(parsed.options["step-timeout-minutes"]),
					maxStepAttempts: asNumber(parsed.options["max-step-attempts"]),
					summaryFirst: asBoolean(parsed.options["summary-first"]),
					skipKnownBlockedMarkdown: asBoolean(
						parsed.options["skip-known-blocked-markdown"],
					),
					streamChildOutput: asBoolean(parsed.options["stream-child-output"]),
				}),
		),
	]),
];

export function getCommandHelp(commandPath: string[]): string | undefined {
	let currentCommands = cliRegistry;
	let current: CliCommandDefinition | undefined;

	for (const segment of commandPath) {
		current = currentCommands.find((command) => command.name === segment);
		if (!current) {
			return undefined;
		}
		currentCommands = current.subcommands ?? [];
	}

	return current
		? renderCommandHelp(current, commandPath.slice(0, -1))
		: undefined;
}

function buildFamily(
	name: string,
	description: string,
	subcommands: CliCommandDefinition[],
): CliCommandDefinition {
	return { name, description, subcommands };
}

function buildConfigCommand(
	name: string,
	description: string,
	options: CliCommandDefinition["options"],
	run: NonNullable<CliCommandDefinition["run"]>,
): CliCommandDefinition {
	return {
		name,
		description,
		options,
		legacyConfigPath: true,
		run,
	};
}

function asBoolean(
	value: boolean | string | number | string[] | undefined,
): boolean {
	return value === true;
}

function asString(
	value: boolean | string | number | string[] | undefined,
): string | undefined {
	return typeof value === "string" ? value : undefined;
}

function asStringArray(
	value: boolean | string | number | string[] | undefined,
): string[] | undefined {
	return Array.isArray(value) ? value : undefined;
}

function asNumber(
	value: boolean | string | number | string[] | undefined,
): number | undefined {
	return typeof value === "number" ? value : undefined;
}

function asEnum<T extends string>(
	value: boolean | string | number | string[] | undefined,
	choices: readonly T[],
): T | undefined {
	return typeof value === "string" && choices.includes(value as T)
		? (value as T)
		: undefined;
}
