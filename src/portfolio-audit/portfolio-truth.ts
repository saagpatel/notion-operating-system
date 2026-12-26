import { losAngelesToday } from "../utils/date.js";
import { homedir } from "node:os";
import path from "node:path";

export interface Identity {
	invalidKey?: boolean;
	key?: string;
	path?: string;
	title?: string;
}

export type Match<T> =
	| { state: "matched"; row: T; identity: Identity }
	| { state: "ambiguous" | "unknown"; row?: undefined };

function pathRoot() {
	const root = path.resolve(
		process.env.PROJECTS_ROOT ?? path.join(homedir(), "Projects"),
	);
	const prefix = root.endsWith("/") ? root : root + "/";
	return prefix;
}
export function projectPath(value: string): string {
	if (value.includes("\0")) return "";
	const prefix = pathRoot();
	const local = value.startsWith(prefix) ? value.slice(prefix.length) : value;
	const relative = local.replace(/^\.\//, "").replace(/\/$/, "");
	if (
		relative.split("/").some((part) => !part || part === "." || part === "..")
	)
		return "";
	return relative;
}

function groupBy<T, K>(rows: T[], key: (row: T) => K): Map<K, T[]> {
	const groups = new Map<K, T[]>();
	for (const row of rows) {
		const id = key(row);
		const group = groups.get(id);
		if (group) group.push(row);
		else groups.set(id, [row]);
	}
	return groups;
}

function validKey(key: unknown): key is string {
	return (
		typeof key === "string" &&
		key.length > 0 &&
		key.trim() === key &&
		!key.includes("\0")
	);
}
// Keep all candidates. An exact title is a last resort only when no stable
// selector was supplied. A stale path must never fall through to a namesake.
export function indexIdentities<T>(rows: T[], identify: (row: T) => Identity) {
	const byTitle = groupBy(rows, (row) => identify(row).title);
	const byKey = groupBy(rows, (row) => {
		const id = identify(row);
		return !id.invalidKey && validKey(id.key) ? id.key : undefined;
	});
	const byPath = groupBy(rows, (row) => projectPath(identify(row).path ?? ""));
	function lookup(selector: Identity): Match<T> {
		const { key, title, invalidKey } = selector;
		let { path } = selector;
		if (invalidKey) return { state: "unknown" };
		if (Object.hasOwn(selector, "key") && !validKey(key))
			return { state: "unknown" };
		if (Object.hasOwn(selector, "path")) {
			if (typeof path !== "string" || !path) return { state: "unknown" };
			path = projectPath(path);
			if (!path) return { state: "unknown" };
		}
		// Old field backfills appended sentence punctuation to paths. Only
		// recover with independent evidence and no exact dotted path.
		if (path?.endsWith(".") && !byPath.has(path)) {
			const repaired = path.slice(0, -1);
			const independent = key
				? byKey.get(key)
				: title
					? byTitle.get(title)
					: undefined;
			if (
				independent?.length === 1 &&
				projectPath(identify(independent[0]!).path ?? "") ===
					projectPath(repaired)
			)
				path = repaired;
		}
		const candidates = key
			? byKey.get(key)
			: path
				? byPath.get(path)
				: title
					? byTitle.get(title)
					: undefined;
		if (candidates && candidates.length > 1) return { state: "ambiguous" };
		if (!candidates?.length) return { state: "unknown" };
		const row = candidates[0]!;
		const id = identify(row);
		if (id.invalidKey || (Object.hasOwn(id, "key") && !validKey(id.key)))
			return { state: "unknown" };
		if (title && title !== id.title && byTitle.has(title))
			return { state: "unknown" };
		const relative = projectPath(id.path ?? "");
		if (
			(id.key && byKey.get(id.key)!.length !== 1) ||
			(relative && byPath.get(relative)!.length !== 1)
		)
			return { state: "ambiguous" };
		if (!relative || !id.title || (path && relative !== path))
			return { state: "unknown" };
		return { state: "matched", row, identity: { ...id, path: relative } };
	}
	return { rows, byTitle, lookup };
}

export interface TruthProject {
	identity: {
		project_key: string;
		invalidKey?: boolean;
		path: string;
		display_name: string;
		repo_full_name: string;
	};
	declared: {
		purpose: string;
		criticality: string;
		notes: string;
		category: string;
	};
	derived: {
		attention_state: string;
		last_meaningful_activity_at: string | null;
		stack: string[];
	};
}

function object(value: unknown): Record<string, unknown> {
	return value !== null && typeof value === "object" && !Array.isArray(value)
		? (value as Record<string, unknown>)
		: {};
}

function exactTitle(value: unknown): string {
	return typeof value === "string" && value.trim() ? value : "";
}
function text(value: unknown): string {
	return typeof value === "string" ? value.trim() : "";
}

export function activityDate(
	value: unknown,
	observed = losAngelesToday(),
): string | null {
	if (
		typeof value !== "string" ||
		!/^\d{4}-\d{2}-\d{2}(?:T(?:[01]\d|2[0-3]):[0-5]\d:[0-5]\d(?:\.\d+)?(?:Z|[+-]\d{2}:\d{2})?)?$/.test(
			value,
		) ||
		!Number.isFinite(Date.parse(value))
	)
		return null;
	const day = value.slice(0, 10);
	if (new Date(day).toISOString().slice(0, 10) !== day) return null;
	const localDay = /(?:Z|[+-]\d{2}:\d{2})$/.test(value)
		? losAngelesToday(new Date(value))
		: day;
	return localDay <= observed ? localDay : null;
}

const KNOWN_ATTENTION = new Set([
	"active-product",
	"active-infra",
	"decision-needed",
	"parked",
	"archived",
	"manual-only",
	"experiment",
	"evidence-history",
]);

function parseProject(value: unknown, observed: string): TruthProject {
	const { identity, declared, derived } = object(value);
	const id = object(identity);
	const fields = object(declared);
	const signals = object(derived);
	const attention = text(signals.attention_state);
	return {
		identity: {
			project_key: validKey(id.project_key) ? text(id.project_key) : "",
			invalidKey: Object.hasOwn(id, "project_key") && !validKey(id.project_key),
			display_name: exactTitle(id.display_name),
			path: projectPath(typeof id.path === "string" ? id.path : ""),
			repo_full_name: text(id.repo_full_name),
		},
		declared: {
			purpose: text(fields.purpose),
			criticality: text(fields.criticality),
			notes: text(fields.notes),
			category: text(fields.category),
		},
		derived: {
			attention_state: KNOWN_ATTENTION.has(attention) ? attention : "",
			last_meaningful_activity_at: activityDate(
				signals.last_meaningful_activity_at,
				observed,
			),
			stack: Array.isArray(signals.stack)
				? signals.stack.map(text).filter(Boolean)
				: [],
		},
	};
}

function truthIdentity({ identity }: TruthProject): Identity {
	return {
		...(identity.project_key ? { key: identity.project_key } : {}),
		invalidKey: identity.invalidKey ?? false,
		path: identity.path,
		title: identity.display_name,
	};
}

export function indexTruthProjects(
	payload: unknown,
	observed = losAngelesToday(),
	{ allowEmpty = false } = {},
) {
	const { projects } = object(payload);
	if (!Array.isArray(projects) || (!allowEmpty && !projects.length))
		throw new Error("Portfolio truth has no project rows");
	const index = indexIdentities(
		projects.map((row: unknown) => parseProject(row, observed)),
		truthIdentity,
	);
	const coverage = {
		rows: projects.length,
		usable: 0,
		ambiguous: 0,
		unknown: 0,
		unknownActivity: 0,
	};
	for (const row of index.rows) {
		const { state } = index.lookup(truthIdentity(row));
		if (state === "matched") coverage.usable++;
		else coverage[state]++;
		if (!row.derived.last_meaningful_activity_at) coverage.unknownActivity++;
	}
	return { ...index, coverage };
}

export type TruthIndex = ReturnType<typeof indexTruthProjects>;

export function resolveTruthProject(
	index: TruthIndex,
	selector: Identity,
): Match<TruthProject> {
	return index.lookup(selector);
}
