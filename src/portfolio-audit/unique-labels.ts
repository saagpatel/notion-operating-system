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

export function projectLabel(value: string) {
	return value
		.normalize("NFC")
		.toLowerCase()
		.replace(/&/g, "and")
		.replace(/[^\p{L}\p{M}\p{N}]+/gu, "");
}

// A loose key may veto a match but cannot establish identity.
// Keep symbols and word boundaries when corroborating the selected row.
export function equivalentLabel(a: string, b: string) {
	const canonical = (s: string) =>
		s
			.normalize("NFC")
			.toLowerCase()
			.replace(/&/g, " and ")
			.trim()
			.replace(/[\s_-]+/gu, " ");
	return canonical(a) === canonical(b);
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
	return (page: P) => {
		const name = key(page.title);
		if (!destinations.get(name) || !ids.get(id(page))) return null;
		const project = sources.get(name);
		const raw = pathOf(page);
		const path = projectPath(raw);
		if (
			raw &&
			(!path ||
				paths.get(path) !== page ||
				(inventory.has(path) && inventory.get(path) !== project))
		)
			return null;
		if (project) {
			if (!equivalentLabel(page.title, project.projectName)) return null;
			const expected = project.relativePath;
			if (
				!expected ||
				inventory.get(expected) !== project ||
				(raw && path !== expected) ||
				(paths.has(expected) && paths.get(expected) !== page)
			)
				return null;
		}
		return project;
	};
}
