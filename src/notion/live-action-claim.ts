import { createHash, randomUUID } from "node:crypto";
import { mkdir, lstat, readFile, unlink, writeFile } from "node:fs/promises";
import { homedir } from "node:os";
import { join } from "node:path";

export interface LiveActionClaim {
	release(): Promise<void>;
}

// A single-host claim. An interrupted or uncertain write leaves the claim in place
// for explicit operator reconciliation. No PID-based expiry or automatic takeover.
export async function claimLiveAction(
	key: string,
	directory = join(
		homedir(),
		".local",
		"state",
		"notion-operating-system",
		"live-claims",
	),
): Promise<LiveActionClaim | undefined> {
	await mkdir(directory, { recursive: true, mode: 0o700 });
	const info = await lstat(directory);
	if (
		!info.isDirectory() ||
		info.isSymbolicLink() ||
		(process.getuid && info.uid !== process.getuid()) ||
		(info.mode & 0o077) !== 0
	) {
		throw new Error(
			"Live claim directory must be private and owned by the current user.",
		);
	}
	const path = join(
		directory,
		createHash("sha256").update(key).digest("hex") + ".claim",
	);
	const token = randomUUID();
	try {
		await writeFile(path, token, { flag: "wx", mode: 0o600 });
	} catch (error) {
		if ((error as NodeJS.ErrnoException).code === "EEXIST") return undefined;
		throw error;
	}
	return {
		async release() {
			if ((await readFile(path, "utf8")) !== token)
				throw new Error("Live claim ownership changed.");
			await unlink(path);
		},
	};
}
