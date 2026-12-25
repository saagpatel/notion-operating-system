export function listRepoFiles(root: string): string[];
export function makeCopy(
	root: string,
	files: string[],
	within?: string,
): string;
export function childEnv(
	dir: string,
	parent?: Record<string, string | undefined>,
): Record<string, string>;
export function newReportPath(dir: string): string;
export function applyOnce(patch: string, dir: string): string | undefined;
export function statusOf(
	report: string,
	dir: string,
	file: string,
	fullName: string,
): string;
export function removeCopy(dir: string): void;
export function startRun(): { folder: string; children: Set<unknown> };
