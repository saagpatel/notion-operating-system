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

export function matchProjectLabels<
	T extends { projectName: string; relativePath: string },
>(projects: T[], pages: { title: string }[]) {
	const key = (title: string) => title.toLowerCase().replace(/[^a-z0-9]+/g, "");
	const sources = uniqueLabels(projects, (p) => key(p.projectName));
	const destinations = uniqueLabels(pages, (p) => key(p.title));
	return (page: { title: string }, localPath: string) => {
		const name = key(page.title);
		if (!destinations.get(name)) return null;
		const project = sources.get(name);
		if (
			project &&
			localPath &&
			(!projectPath(localPath) ||
				projectPath(localPath) !== project.relativePath)
		)
			return null;
		return project;
	};
}
