import { createHash, randomUUID } from "node:crypto";
import {
	lstat,
	mkdir,
	readFile,
	rename,
	unlink,
	rmdir,
	writeFile,
} from "node:fs/promises";
import { homedir } from "node:os";
import { join } from "node:path";

const digest = (value: string) =>
	createHash("sha256").update(value).digest("hex");

// Same host and OS user as live claims. Only digests are persisted.
// Notion editors can reproduce a hash, but cannot write this local record.
export function previewReceipts(
	directory = join(
		homedir(),
		".local",
		"state",
		"notion-operating-system",
		"preview-receipts",
	),
) {
	async function pathFor(id: string) {
		await mkdir(directory, { recursive: true, mode: 0o700 });
		const info = await lstat(directory);
		if (
			!info.isDirectory() ||
			(process.getuid && info.uid !== process.getuid()) ||
			info.mode & 0o077
		)
			throw new Error(
				"Preview receipts require a private, owner-controlled directory.",
			);
		return join(
			directory,
			digest(id.replace(/-/g, "").toLowerCase()) + ".receipt",
		);
	}
	async function matches(id: string, key: string) {
		if (!key) return false;
		try {
			const file = await pathFor(id);
			const stat = await lstat(file);
			return (
				stat.isFile() &&
				stat.nlink === 1 &&
				(!process.getuid || stat.uid === process.getuid()) &&
				!(stat.mode & 0o077) &&
				stat.size === 64 &&
				(await readFile(file, "utf8")) === digest(key)
			);
		} catch {
			return false;
		}
	}

	// The lock covers the entire compare-and-change operation. An interrupted
	// owner leaves the lock for explicit reconciliation, never a timed takeover.
	async function exclusive<T>(id: string, fn: (file: string) => Promise<T>) {
		const file = await pathFor(id);
		const lock = file + ".lock";
		await mkdir(lock, { mode: 0o700 });
		try {
			return await fn(file);
		} finally {
			await rmdir(lock);
		}
	}
	async function replace(file: string, value: string) {
		const tmp = file + "." + randomUUID();
		await writeFile(tmp, digest(value), {
			mode: 0o600,
			flag: "wx",
			flush: true,
		});
		await rename(tmp, file);
	}
	return {
		matches,
		async invalidate(id: string) {
			return exclusive(id, async (file) => {
				const generation = randomUUID();
				await replace(file, "draft:" + generation);
				return generation;
			});
		},
		async finalize(id: string, key: string, generation: string) {
			if (!key || !generation) throw new Error("Missing successful preview.");
			await exclusive(id, async (file) => {
				if (!(await matches(id, "draft:" + generation)))
					throw new Error("Another preview superseded this dry run.");
				await replace(file, key);
			});
		},
		async consume(id: string, key: string) {
			try {
				return await exclusive(id, async (file) => {
					if (!(await matches(id, key))) return false;
					await unlink(file);
					return true;
				});
			} catch {
				return false;
			}
		},
	};
}
export const localPreviews = previewReceipts();
