import {
	existsSync,
	mkdtempSync,
	readdirSync,
	readFileSync,
	rmSync,
	writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";

import ts from "typescript";
import { beforeAll, describe, expect, test } from "vitest";

import type { CliCommandDefinition } from "../src/cli/framework.js";
import { cliRegistry } from "../src/cli/registry.js";
import {
	CLIENT_WRITES,
	createAnalysisProgram,
	findUngatedWrites,
} from "./write-gate-analysis.js";

// README "Safety Defaults" promises that a command writes only with --live.
// These may write without it, and only what is named here: how many places,
// which write, and the function they stand in. Prefer a --live gate over a new line.
const EXCEPTIONS: Record<
	string,
	{ reason: string; writes: string[]; modeIsGate?: boolean }
> = {
	"governance action-dry-run": {
		reason:
			"Records the dry run in Notion; a live run is refused without that record.",
		writes: [
			'1 x "POST" request in mintGitHubInstallationAccess', // a short-lived token
			"1 x createPageWithMarkdown in runActionDryRunCommand",
			"1 x patchPageMarkdown in runActionDryRunCommand",
			"2 x updatePageProperties in runActionDryRunCommand",
		],
	},
	"governance action-runner": {
		reason:
			"Records its dry runs the same way; changes GitHub or Vercel only with --mode live.",
		modeIsGate: true,
		writes: [
			'1 x "POST" request in mintGitHubInstallationAccess', // a short-lived token
			"1 x createPageWithMarkdown in runActionRunnerCommand",
			"1 x patchPageMarkdown in updateActuationPacket",
			"5 x updatePageProperties in runActionRunnerCommand",
		],
	},
	"control-tower phase-closeout": {
		reason: "Its whole job is to record the closed phase; it has no preview.",
		writes: [
			"1 x createPageWithMarkdown in upsertPageByTitle",
			"1 x patchPageMarkdown in upsertPageByTitle",
			"2 x updatePageProperties in upsertPageByTitle",
		],
	},
	"control-tower repo-mapping-audit": {
		reason:
			"Changes Local Path values only with its own --live-normalize-local-paths.",
		writes: ["1 x updatePageProperties in runRepoMappingAuditCommand"],
	},
	"scripts/sandbox-smoke.mjs": {
		reason:
			"Live syncs against the sandbox profile, after doctor proves it is separate.",
		writes: ['4 x "--live" added to a command in run'],
	},
};

const packageScripts = (
	JSON.parse(readFileSync("package.json", "utf8")) as {
		scripts: Record<string, string>;
	}
).scripts;

// Every file that can be started directly, with or without an npm script.
const directFiles = [
	...["notion-maintenance", "portfolio-audit"].flatMap((directory) =>
		filesIn(`src/internal/${directory}`, ".ts"),
	),
	...filesIn("scripts", ".mjs"),
];

describe("writes need --live", () => {
	let program: ts.Program;
	let handlers: Map<string, ts.Expression>;

	beforeAll(() => {
		program = createAnalysisProgram(
			["src/cli.ts", ...directFiles].map((file) => path.resolve(file)),
		);
		handlers = readRegistryHandlers(sourceFile(program, "src/cli/registry.ts"));
	}, 300_000);

	test("the search sees every registered command", () => {
		expect([...handlers.keys()].sort()).toEqual(
			registeredCommands(cliRegistry)
				.map((command) => command.path)
				.sort(),
		);
	});

	test("the search knows every method of the Notion client that writes", () => {
		const client = sourceFile(
			program,
			"src/notion/direct-notion-client.ts",
		).statements.find(ts.isClassDeclaration);
		const writers = (client?.members ?? [])
			.filter(ts.isMethodDeclaration)
			.filter((method) => findUngatedWrites(program, method).length > 0)
			.map((method) => method.name?.getText());

		expect(writers.sort()).toEqual([...CLIENT_WRITES].sort());
	});

	test("a command writes without --live only when it is listed above", () => {
		const entries: Array<[string, ts.Node]> = [
			...handlers,
			...directFiles.map((file): [string, ts.Node] => [
				file,
				sourceFile(program, file),
			]),
		];
		const found: Record<string, string[]> = {};
		for (const [name, entry] of entries) {
			const places = new Map(
				findUngatedWrites(program, entry, EXCEPTIONS[name]?.modeIsGate).map(
					({ write, via }) => [
						write,
						`${write.split(" at ")[0]} in ${via.at(-1)}`,
					],
				),
			);
			const counts = new Map<string, number>();
			for (const place of places.values()) {
				counts.set(place, (counts.get(place) ?? 0) + 1);
			}
			if (counts.size > 0) {
				found[name] = [...counts]
					.map(([place, count]) => `${count} x ${place}`)
					.sort();
			}
		}

		// Both ways: an exception that no longer writes must leave the list.
		expect(found).toEqual(
			Object.fromEntries(
				Object.entries(EXCEPTIONS).map(([name, { writes }]) => [
					name,
					[...writes].sort(),
				]),
			),
		);
	}, 120_000);
});

test("--live is never on by default", () => {
	const onByDefault = registeredCommands(cliRegistry).filter(({ command }) =>
		command.options?.some(
			(option) =>
				option.defaultValue === true ||
				(option.name === "mode" && option.defaultValue !== "dry-run"),
		),
	);
	expect(onByDefault.map(({ path: name }) => name)).toEqual([]);
});

test("the README names every exception", () => {
	const safety = readFileSync("README.md", "utf8")
		.split("## Safety Defaults")[1]
		?.split("\n## ")[0];
	for (const name of Object.keys(EXCEPTIONS)) {
		const command = name.startsWith("scripts/") ? "sandbox:smoke" : name;
		expect(safety).toContain(`\`${command}\``);
	}
});

describe("npm scripts", () => {
	test.each(Object.entries(packageScripts))(
		"%s does not turn on live writing itself",
		(_name, command) => {
			expect(command).not.toMatch(/--live|--mode[ =]\S*live/);
		},
	);

	test("start only what the search above covers", () => {
		const commands = registeredCommands(cliRegistry).map(
			(command) => command.path,
		);
		const covered = (part: string): boolean => {
			const [runner, first = "", ...rest] = part.trim().split(/\s+/);
			if (runner === "npm") {
				return (
					first === "test" || (first === "run" && rest[0]! in packageScripts)
				);
			}
			if (runner === "tsx" && first === "src/cli.ts") {
				return commands.some((name) =>
					`${rest.join(" ")} `.startsWith(`${name} `),
				);
			}
			if (runner === "tsx" || runner === "node") {
				return directFiles.includes(first);
			}
			return ["eslint", "prettier", "tsc", "vitest"].includes(runner ?? "");
		};
		const unknown = Object.entries(packageScripts).filter(
			([, script]) => !script.split(/&&|\|\||[;|&\n]/).every(covered),
		);
		// A new file belongs in directFiles, so that its writes are searched too.
		expect(unknown).toEqual([]);
	});
});

describe("the search itself", () => {
	const fixture = `
class Api { async patchPageMarkdown(_input: object) {} }
const api = new Api();
declare function run(file: string, args: string[]): void;
async function write() { await api.patchPageMarkdown({}); }
async function sync(options: { live?: boolean }) {
	const live = options.live ?? false;
	if (!live) return;
	await write();
}
function mayWrite(input: { live: boolean; only?: string }) {
	return input.live && !input.only;
}
export const behindIf = async (live: boolean) => { if (live) await write(); };
export const behindElse = async (live: boolean) => { if (!live) { return; } else { await write(); } };
export const behindAnd = async (live: boolean, more: boolean) => { if (more && live) await write(); };
export const behindReturn = async (options: { live?: boolean }) => sync({ live: options.live });
async function byDryRun(options: { dryRun: boolean }) { if (options.dryRun) return; await write(); }
export const dryRunFromLive = async (live: boolean) => byDryRun({ dryRun: !live });
export const dryRunByName = async (live: boolean) => { const dryRun = !live; await byDryRun({ dryRun }); };
export const behindHelper = async (live: boolean) => { if (mayWrite({ live })) await write(); };
export const args = (live: boolean) => ["sync", ...(live ? ["--live"] : [])];
export const ghReads = () => { run("gh", ["repo", "list", "me"]); run("gh", ["api", "repos/a/b/readme", "-H", "x"]); };

export const plain = async () => { await write(); };
export const ignoresLive = async (live: boolean) => { console.log(live); await write(); };
export const wrongWay = async (live: boolean) => { if (!live) await write(); };
export const behindOr = async (live: boolean, more: boolean) => { if (more || live) await write(); };
export const warnsOnly = async (live: boolean) => { if (!live) { console.log("dry"); } await write(); };
export const onByDefault = async (options: { live?: boolean }) => {
	const live = options.live ?? true;
	if (live) await write();
};
export const alwaysLive = async () => sync({ live: true });
export const otherFlag = async (options: { createPackets: boolean }) => sync({ live: options.createPackets });
export const helperOpened = async () => { if (mayWrite({ live: true })) await write(); };
export const inCallback = async () => { await Promise.all([1].map(async () => write())); };
export const byName = async () => { await Promise.all([1].map(write)); };
export const rawRequest = async () => { await fetch("https://api.notion.com/v1/pages/x", { method: "PATCH" }); };
export const addsFlag = () => ["sync", "--live"];
export const positional = async () => behindIf(true);
export const namedOptions = async () => { const options = { live: true }; await sync(options); };
export const spreadOptions = async () => { const on = { live: true }; await sync({ ...on }); };
export const ghWrites = () => run("gh", ["issue", "create"]);
export const ghApiWrites = () => run("gh", ["api", "repos/a/b/issues", "-f", "title=x"]);
export const ghUnknown = (args: string[]) => run("gh", args);
export const putsFlagFirst = () => { const args = ["sync"]; args.unshift("--live"); return args; };
export const dryRunAlone = async (options: { dryRun?: boolean }) => { if (options.dryRun) return; await write(); };
export const dryRunPassedOn = async (options: { dryRun: boolean }) => byDryRun({ dryRun: options.dryRun });
export const dryRunHandedOver = async (options: { dryRun: boolean }) => byDryRun(options);
export const shorthandLive = async (options: { force?: boolean }) => { const live = options.force === true; await sync({ live }); };
export const shorthandDryRun = async (options: { force?: boolean }) => { const dryRun = !options.force; await byDryRun({ dryRun }); };
export const addsMode = () => ["runner", "--mode", "live"];
`;
	let found: Map<string, boolean>;

	beforeAll(() => {
		const directory = mkdtempSync(path.join(tmpdir(), "write-gate-"));
		const file = path.join(directory, "fixture.ts");
		try {
			writeFileSync(file, fixture);
			const program = createAnalysisProgram([file]);
			found = new Map(
				sourceFile(program, file)
					.statements.filter(ts.isVariableStatement)
					.flatMap((statement) => [...statement.declarationList.declarations])
					.map((declaration) => [
						declaration.name.getText(),
						findUngatedWrites(program, declaration.initializer!).length > 0,
					]),
			);
		} finally {
			rmSync(directory, { recursive: true, force: true });
		}
	}, 120_000);

	test.each([
		"behindIf",
		"behindElse",
		"behindAnd",
		"behindReturn",
		"dryRunFromLive",
		"dryRunByName",
		"behindHelper",
		"args",
		"ghReads",
	])("accepts %s", (name) => {
		expect(found.get(name)).toBe(false);
	});

	test.each([
		"plain",
		"ignoresLive",
		"wrongWay",
		"behindOr",
		"warnsOnly",
		"onByDefault",
		"alwaysLive",
		"otherFlag",
		"helperOpened",
		"inCallback",
		"byName",
		"rawRequest",
		"addsFlag",
		"addsMode",
		"positional",
		"namedOptions",
		"spreadOptions",
		"ghWrites",
		"ghApiWrites",
		"ghUnknown",
		"putsFlagFirst",
		"dryRunAlone",
		"dryRunPassedOn",
		"dryRunHandedOver",
		"shorthandLive",
		"shorthandDryRun",
	])("reports %s", (name) => {
		expect(found.get(name)).toBe(true);
	});
});

function filesIn(directory: string, extension: string): string[] {
	if (!existsSync(directory)) return [];
	return readdirSync(directory)
		.filter((file) => file.endsWith(extension))
		.map((file) => `${directory}/${file}`);
}

function sourceFile(program: ts.Program, file: string): ts.SourceFile {
	const source = program.getSourceFile(path.resolve(file));
	if (!source) throw new Error(`${file} is not part of the program`);
	return source;
}

function registeredCommands(
	commands: CliCommandDefinition[],
	parents: string[] = [],
): Array<{ path: string; command: CliCommandDefinition }> {
	return commands.flatMap((command) => {
		const names = [...parents, command.name];
		return [
			...(command.run ? [{ path: names.join(" "), command }] : []),
			...registeredCommands(command.subcommands ?? [], names),
		];
	});
}

/** The `run` function of each command, by command path, as written. */
function readRegistryHandlers(
	registry: ts.SourceFile,
): Map<string, ts.Expression> {
	const handlers = new Map<string, ts.Expression>();
	const list = registry.statements
		.filter(ts.isVariableStatement)
		.flatMap((statement) => [...statement.declarationList.declarations])
		.find((declaration) => declaration.name.getText() === "cliRegistry");
	readList(list?.initializer, []);
	return handlers;

	function readList(node: ts.Expression | undefined, parents: string[]): void {
		if (!node || !ts.isArrayLiteralExpression(node)) return;
		for (const element of node.elements) {
			let name: ts.Expression | undefined;
			let subcommands: ts.Expression | undefined;
			let run: ts.Expression | undefined;
			if (ts.isCallExpression(element)) {
				name = element.arguments[0];
				if (element.expression.getText() === "buildFamily") {
					subcommands = element.arguments[2];
				} else {
					run = element.arguments[3];
				}
			} else if (ts.isObjectLiteralExpression(element)) {
				name = valueOf(element, "name");
				subcommands = valueOf(element, "subcommands");
				run = valueOf(element, "run");
			}
			if (!name || !ts.isStringLiteral(name)) continue;
			const names = [...parents, name.text];
			if (run) handlers.set(names.join(" "), run);
			readList(subcommands, names);
		}
	}

	function valueOf(
		node: ts.ObjectLiteralExpression,
		name: string,
	): ts.Expression | undefined {
		return node.properties
			.filter(ts.isPropertyAssignment)
			.find((property) => property.name.getText() === name)?.initializer;
	}
}
