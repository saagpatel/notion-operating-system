import { losAngelesToday } from "../utils/date.js";
import { homedir } from "node:os";
import path from "node:path";

import type { DataSourcePageRef } from "../notion/local-portfolio-control-tower-live.js";

export interface Identity {
	invalidKey?: boolean;
	key?: string;
	path?: string;
	title?: string;
}

export type Match<T> =
	| { state: "matched"; row: T; identity: Identity }
	| { state: "ambiguous" | "unknown"; row?: undefined };

export function projectPath(value: string): string {
	const root = path.resolve(
		process.env.PROJECTS_ROOT ?? path.join(homedir(), "Projects"),
	);
	const prefix = root.endsWith("/") ? root : root + "/";
	const local = value.startsWith(prefix) ? value.slice(prefix.length) : value;
	const relative = local.replace(/^\.\//, "").replace(/\/$/, "");
	if (
		relative.split("/").some((part) => !part || part === "." || part === "..")
	)
		return "";
	return relative;
}

export function pageIdentity(page: DataSourcePageRef): Identity | undefined {
	function value(name: string) {
		const cell = page.properties[name];
		if (!Object.hasOwn(page.properties, name)) return "";
		if (!cell) return undefined;
		if (
			cell.type !== "rich_text" ||
			cell.has_more ||
			!Array.isArray(cell.rich_text) ||
			cell.rich_text.some((item) => typeof item?.plain_text !== "string")
		)
			return undefined;
		return cell.rich_text.map((item) => item.plain_text).join("");
	}
	const key = value("Project Key"),
		local = value("Local Path");
	if (key === undefined || local === undefined || key !== key.trim())
		return undefined;
	return { title: exactTitle(page.title), key, path: local };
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

// Keep all candidates. An exact title is a last resort only when no stable
// selector was supplied. A stale path must never fall through to a namesake.
export function indexIdentities<T>(rows: T[], identify: (row: T) => Identity) {
	const byTitle = groupBy(rows, (row) => identify(row).title);
	const byKey = groupBy(rows, (row) => identify(row).key);
	const byPath = groupBy(rows, (row) => projectPath(identify(row).path ?? ""));
	function lookup({ key, path, title }: Identity): Match<T> {
		if (path) {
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
		const row = candidates?.[0];
		if (!candidates || !row) return { state: "unknown" };
		const id = identify(row);
		if (id.invalidKey) return { state: "unknown" };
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
		return { state: "matched", row, identity: id };
	}
	return { rows, byTitle, lookup };
}

export function joinProjectPages<T>(
	pages: DataSourcePageRef[],
	lookup: (identity: Identity) => Match<T>,
): Match<T>[] {
	// Reserve both selectors even if the other one is stale or unreadable.
	// The set of readable claims is deliberately wider than the set of
	// writable rich-text identities. A formula result may veto, never grant.
	function claims(value: unknown, depth = 0): string[] {
		if (depth > 5) return [];
		if (typeof value === "string") return [value];
		if (Array.isArray(value)) return value.flatMap((v) => claims(v, depth + 1));
		const cell = object(value);
		const result: string[] = [];
		for (const key of ["rich_text", "title"]) {
			const fragments = cell[key];
			if (Array.isArray(fragments))
				result.push(
					fragments
						.map((item) => {
							const part = object(item);
							return (
								exactFragment(part.plain_text) ||
								exactFragment(object(part.text).content)
							);
						})
						.join(""),
				);
		}
		for (const key of [
			"name",
			"plain_text",
			"string",
			"select",
			"multi_select",
			"status",
			"formula",
			"rollup",
			"array",
			"url",
			"email",
			"phone_number",
		]) {
			if (Object.hasOwn(cell, key))
				result.push(...claims(cell[key], depth + 1));
		}
		return result;
	}
	function exactFragment(value: unknown) {
		return typeof value === "string" ? value : "";
	}
	const keys = new Map<string, Set<DataSourcePageRef>>();
	const paths = new Map<string, Set<DataSourcePageRef>>();
	function reserve(index: typeof keys, key: string, page: DataSourcePageRef) {
		if (!key) return;
		const owners = index.get(key) ?? new Set<DataSourcePageRef>();
		owners.add(page);
		index.set(key, owners);
	}
	for (const page of pages) {
		for (const key of claims(page.properties["Project Key"]))
			reserve(keys, key.trim(), page);
		for (const raw of claims(page.properties["Local Path"])) {
			const path = projectPath(raw);
			reserve(paths, path, page);
			if (!path.endsWith(".")) continue;
			const candidate = lookup({ title: exactTitle(page.title), path });
			if (
				candidate.state === "matched" &&
				candidate.identity.path === path.slice(0, -1)
			)
				reserve(paths, candidate.identity.path, page);
		}
	}
	function disputed(index: typeof keys, key: string, page: DataSourcePageRef) {
		const owners = index.get(key);
		return owners && (owners.size > 1 || !owners.has(page));
	}
	const titles = groupBy(pages, (page) => exactTitle(page.title));
	const pageId = (page: DataSourcePageRef) =>
		typeof page.id === "string"
			? page.id.trim().replaceAll("-", "").toLowerCase()
			: "";
	const ids = groupBy(pages, pageId);
	const selectors = pages.map(pageIdentity);
	const matches = selectors.map((selector): Match<T> => {
		if (!selector) return { state: "unknown" };
		return lookup(selector);
	});
	// A partial conflict must not make the other candidate appear unique.
	const targets = groupBy(matches, (match) => match.row);
	return matches.map((match, index): Match<T> => {
		if (match.state !== "matched") return match;
		if (targets.get(match.row)!.length > 1) return { state: "ambiguous" };
		const page = pages[index]!;
		const selector = selectors[index]!;
		const suppliedPath = projectPath(selector.path ?? "");
		if (
			!pageId(page) ||
			ids.get(pageId(page))!.length !== 1 ||
			(!selector.path &&
				!selector.key &&
				titles.get(exactTitle(page.title))!.length !== 1) ||
			(suppliedPath && disputed(paths, suppliedPath, page))
		)
			return { state: "ambiguous" };
		const { key, path } = match.identity;
		if (
			(key && disputed(keys, key, page)) ||
			(path && disputed(paths, projectPath(path), page))
		)
			return { state: "ambiguous" };
		return match;
	});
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
			project_key: text(id.project_key),
			invalidKey:
				Object.hasOwn(id, "project_key") &&
				(!text(id.project_key) || text(id.project_key) !== id.project_key),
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
		key: identity.project_key,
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

// The producer qualifies duplicate display names with the exact path. Never
// strip punctuation from the resulting label or resolve a duplicate bucket.
export function registryLabel(index: TruthIndex, row: TruthProject): string {
	const { display_name, path } = row.identity;
	return index.byTitle.get(display_name)!.length > 1
		? display_name + " [" + path + "]"
		: display_name;
}

export function indexLabels<T>(
	rows: T[],
	label: (row: T) => string,
	blocked = new Set<string>(),
) {
	const groups = groupBy(rows, label);
	const ambiguous = rows.filter(
		(row) => blocked.has(label(row)) || groups.get(label(row))!.length !== 1,
	).length;
	return {
		coverage: { rows: rows.length, unique: rows.length - ambiguous, ambiguous },
		get(name: string) {
			if (blocked.has(name)) return undefined;
			const matches = groups.get(name);
			return matches?.length === 1 ? matches[0] : undefined;
		},
	};
}

export function parseRegistry(registryText: string) {
	const rows: {
		label: string;
		status?: string;
		tool?: string;
		contextQuality?: string;
		notes?: string;
	}[] = [];
	let header: string[] | undefined;
	let malformed = 0;
	const blocked = new Set<string>();
	let boundary = true;
	let pending: string[] | undefined;
	for (const raw of registryText.split("\n")) {
		const line = raw.trim();
		if (!line.startsWith("|")) {
			header = undefined;
			pending = undefined;
			boundary = true;
			continue;
		}
		const cells = line
			.slice(1)
			.replace(/\|$/, "")
			.split(/(?<!\\)\|/)
			.map((cell) => cell.trim().replace(/\\\|/g, "|"));
		if (boundary) {
			boundary = false;
			if (cells.includes("Project") && cells.includes("Status"))
				pending = cells;
			continue;
		}
		if (pending) {
			if (
				cells.length === pending.length &&
				cells.every((cell) => /^:?-+:?$/.test(cell))
			)
				header = pending;
			pending = undefined;
			continue;
		}
		if (!header) continue;
		const row = Object.fromEntries(
			header.map((column, i) => [column, cells[i]]),
		);
		if (
			!line.trim().endsWith("|") ||
			!row.Project ||
			!row.Status ||
			cells.length !== header.length ||
			new Set(header).size !== header.length
		) {
			malformed++;
			header.forEach((column, i) => {
				const label = cells[i];
				if (column === "Project" && label) blocked.add(label);
			});
			continue;
		}
		rows.push({
			label: row.Project,
			status: row.Status,
			tool: row.Tool,
			contextQuality: row["Context Quality"],
			notes: row.Notes,
		});
	}
	const index = indexLabels(rows, (row) => row.label, blocked);
	return {
		get: index.get,
		coverage: { ...index.coverage, rows: rows.length + malformed, malformed },
	};
}
