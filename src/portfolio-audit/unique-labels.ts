import { resolve, join, relative, isAbsolute } from "node:path";
import { homedir } from "node:os";
import { normalizedReferenceId } from "../notion/identity-fragment.js";
import { projectPath } from "./portfolio-truth.js";

// Null is a persistent collision. Undefined means no source row.
export function uniqueLabels<T>(rows: T[], label: (row: T) => string) {
	const index = new Map<string, T | null>();
	for (const row of rows) {
		const key = label(row);
		if (key) index.set(key, index.has(key) ? null : row);
	}
	return index;
}

// Expand case pairs such as sharp S and SS. Preserve dotless i, which
// Unicode default caseless matching distinguishes from ordinary I.
function canonicalLabel(value: string) {
	return value
		.normalize("NFD")
		.split("ı")
		.map((part) => part.toLowerCase().toUpperCase())
		.join("ı")
		.normalize("NFC")
		.replace(/&/g, " AND ")
		.trim()
		.replace(/\s+/gu, " ");
}
export function projectLabel(value: string) {
	// Every pair that can authorize a match must share the same collision key.
	const title = canonicalLabel(value);
	if (!/\p{L}/u.test(title)) return title;
	return title.replace(/[^\p{L}\p{M}\p{N}]+/gu, "");
}

export function equivalentLabel(a: string, b: string) {
	return canonicalLabel(a) === canonicalLabel(b);
}

export function matchProjectLabels<
	T extends { projectName: string; relativePath: string },
	P extends { title: string; id: string },
>(projects: T[], pages: P[], pathOf: (page: P) => string) {
	const key = projectLabel;
	const sources = uniqueLabels(projects, (p) => key(p.projectName));
	const destinations = uniqueLabels(pages, (p) => key(p.title));
	const id = (page: P) => normalizedReferenceId(page.id) ?? "";
	const ids = uniqueLabels(pages, id);
	const paths = uniqueLabels(pages, (p) => projectPath(pathOf(p)));
	const inventory = uniqueLabels(projects, (p) => projectPath(p.relativePath));
	// Previous backfill formatted paths as sentences. A rendered path
	// can corroborate its unique title owner, never select one.
	const sentence = (value: string) => {
		const trimmed = value.trim();
		if (!trimmed) return "";
		return /[.!?]$/.test(trimmed) ? trimmed : trimmed + ".";
	};
	const legacy = (value: string) => projectPath(sentence(value));
	// Preserve even malformed rendered values for conflict detection.
	// This exact-text comparison can only reject, never authorize.
	const rendered = uniqueLabels(pages, (p) => sentence(p.title));
	const stored = uniqueLabels(pages, (p) => pathOf(p));
	const rawConflict = (page: P, raw: string) => {
		const title = sentence(page.title);
		return (
			(rendered.has(raw) && rendered.get(raw) !== page) ||
			(stored.has(title) && stored.get(title) !== page)
		);
	};
	const prior = uniqueLabels(projects, (p) =>
		legacy(p.relativePath || p.projectName),
	);
	// The old writer used the live title when it had no source path.
	// Today's inventory cannot rule out a past fallback. Reserve every
	// visible title and veto BOTH pages when a different page holds it.
	const titles = uniqueLabels(pages, (p) => legacy(p.title));
	// A different spelling may still refer to the same Mac directory.
	// Compare lexical aliases only as a veto. Never authorize by folded path.
	const root = process.env.PROJECTS_ROOT ?? join(homedir(), "Projects");
	const alias = (value: string) =>
		value
			? resolve(root, value)
					.normalize("NFD")
					.split("ı")
					.map((part) => part.toLowerCase().toUpperCase())
					.join("ı")
					.normalize("NFD")
			: "";
	// A stored directory can outlive its inventory row. An expected
	// directory can exist before any path is written. Index both for
	// every consumer, keeping each page as a single owner per spelling.
	const holders = new Map<string, P | null>();
	const historic = new Map<string, P | null>();
	function reserve(index: Map<string, P | null>, value: string, page: P) {
		const k = alias(value);
		if (k && index.get(k) !== page) index.set(k, index.has(k) ? null : page);
	}
	function spellings(value: string) {
		if (!value) return [];
		// Reconstruct the spelling the old writer saw after lexical
		// resolution inside the project root. Only the relative form
		// exposes leading whitespace in the first directory name.
		const local = relative(alias(resolve(root)), alias(value));
		const inside =
			local !== ".." && !local.startsWith("../") && !isAbsolute(local);
		return [
			sentence(value),
			sentence(projectPath(value)),
			sentence(resolve(root, value)),
			inside ? sentence(local) : "",
		];
	}
	for (const page of pages) {
		const candidate = sources.get(key(page.title));
		const proposed =
			candidate && equivalentLabel(page.title, candidate.projectName)
				? candidate.relativePath
				: "";
		for (const value of [pathOf(page), proposed]) {
			reserve(holders, value, page);
			for (const spelling of spellings(value))
				reserve(historic, spelling, page);
		}
	}
	const oldTitles = uniqueLabels(pages, (p) => alias(sentence(p.title)));
	const directories = uniqueLabels(projects, (p) => alias(p.relativePath));
	const oldPaths = uniqueLabels(projects, (p) =>
		alias(sentence(p.relativePath || p.projectName)),
	);
	function conflicts<X>(
		index: Map<string, X | null>,
		label: string,
		owner: X | undefined,
	) {
		return index.has(label) && index.get(label) !== owner;
	}
	return (page: P) => {
		const name = key(page.title);
		if (!destinations.get(name) || !ids.get(id(page))) return null;
		const project = sources.get(name);
		const raw = pathOf(page);
		if (conflicts(holders, alias(sentence(page.title)), page)) return null;
		for (const value of [raw, project?.relativePath ?? ""]) {
			const claimed = alias(value);
			if (
				conflicts(holders, claimed, page) ||
				conflicts(historic, claimed, page) ||
				conflicts(oldTitles, claimed, page) ||
				conflicts(directories, claimed, project) ||
				conflicts(oldPaths, claimed, project) ||
				spellings(value).some((v) => conflicts(holders, alias(v), page))
			)
				return null;
		}
		if (rawConflict(page, raw)) return null;
		const path = projectPath(raw);
		const fallback = legacy(page.title);
		if (
			(titles.has(path) && titles.get(path) !== page) ||
			(paths.has(fallback) && paths.get(fallback) !== page)
		)
			return null;
		if (
			raw &&
			(!path ||
				paths.get(path) !== page ||
				(prior.has(path) && prior.get(path) !== project) ||
				(inventory.has(path) && inventory.get(path) !== project))
		)
			return null;
		if (project) {
			if (!equivalentLabel(page.title, project.projectName)) return null;
			const expected = project.relativePath;
			const historical = sentence(expected);
			if (stored.has(historical) && stored.get(historical) !== page)
				return null;
			if (
				!expected ||
				inventory.get(expected) !== project ||
				(raw && path !== expected && prior.get(path) !== project) ||
				(paths.has(legacy(expected)) && paths.get(legacy(expected)) !== page) ||
				(paths.has(expected) && paths.get(expected) !== page)
			)
				return null;
		}
		return project;
	};
}
