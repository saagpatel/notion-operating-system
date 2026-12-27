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
	const legacy = (value: string) => {
		const trimmed = value.trim();
		if (!trimmed) return "";
		return /[.!?]$/.test(trimmed) ? trimmed : trimmed + ".";
	};
	// The old fallback ran before trimming. An empty path used the title,
	// while an all-space path produced no write. This index can only veto
	// another claimant. An empty exact path still fails the check below.
	const prior = uniqueLabels(projects, (p) =>
		projectPath(legacy(p.relativePath || p.projectName)),
	);
	// The old join discarded qualifiers and punctuation. It could use
	// the live title if absent or if ANY last-wins candidate lacked a
	// path. These possible claims only veto, never select a project.
	const oldKey = (value: string) =>
		value
			.toLowerCase()
			.replace(/&/g, "and")
			.replace(/\(.*?\)/g, "")
			.replace(/[^a-z0-9]+/g, "");
	const guaranteedPath = new Map<string, boolean>();
	for (const source of projects) {
		const label = oldKey(source.projectName);
		guaranteedPath.set(
			label,
			guaranteedPath.get(label) !== false && Boolean(source.relativePath),
		);
	}
	const fallback = uniqueLabels(pages, (p) =>
		guaranteedPath.get(oldKey(p.title)) ? "" : projectPath(legacy(p.title)),
	);
	return (page: P) => {
		const name = key(page.title);
		if (!destinations.get(name) || !ids.get(id(page))) return null;
		const project = sources.get(name);
		const raw = pathOf(page);
		const path = projectPath(raw);
		if (path && fallback.has(path) && fallback.get(path) !== page) return null;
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
