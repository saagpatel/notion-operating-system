type Spec = { moduleId: string };
export function discover<T extends Spec>(
	runner: {
		config: { related: string[] | undefined };
		getRelevantTestSpecifications(): Promise<T[]>;
	},
	paths: Iterable<string>,
	absolute?: (path: string) => string,
): Promise<Map<string, T>>;
export function startSelection<S extends Spec, T>(
	runner: { runTestSpecifications(files: S[]): T },
	selected: Iterable<S>,
	relativePath?: (from: string, to: string) => string,
): T;
