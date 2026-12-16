import { createHash, randomUUID } from "node:crypto";
import {
	lstat,
	mkdir,
	readFile,
	rename,
	unlink,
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
	async function invalidate(id: string) {
		const file = await pathFor(id);
		try {
			await unlink(file);
		} catch (error) {
			if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw error;
		}
	}
	return {
		matches,
		invalidate,
		async finalize(id: string, key: string) {
			if (!key) throw new Error("Missing successful preview.");
			const file = await pathFor(id);
			const tmp = file + "." + randomUUID();
			await writeFile(tmp, digest(key), {
				mode: 0o600,
				flag: "wx",
				flush: true,
			});
			await rename(tmp, file);
		},
		async consume(id: string, key: string) {
			if (!(await matches(id, key))) return false;
			const file = await pathFor(id);
			try {
				const consumed = file + ".used." + randomUUID();
				await rename(file, consumed);
				try {
					return (await readFile(consumed, "utf8")) === digest(key);
				} finally {
					await unlink(consumed);
				}
			} catch {
				return false;
			}
		},
	};
}
export const localPreviews = previewReceipts();
