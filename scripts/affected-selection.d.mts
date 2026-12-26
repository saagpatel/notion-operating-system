export function startSelection<T>(
	runner: { start(files: string[]): T },
	selected: Iterable<string>,
	relativePath?: (from: string, to: string) => string,
): T;
