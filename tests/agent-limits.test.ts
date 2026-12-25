import { readFileSync } from "node:fs";

import { describe, expect, test } from "vitest";

const settings = JSON.parse(readFileSync(".claude/settings.json", "utf8")) as {
	permissions: { deny: string[] };
};

// Claude Code's own matching: `*` stands for any text, and one closing ` *`
// also matches the bare command.
const patterns = settings.permissions.deny
	.filter((rule) => rule.startsWith("Bash("))
	.map((rule) => rule.slice("Bash(".length, -1));
function refused(command: string): boolean {
	return patterns.some((pattern) => {
		const alone = pattern.endsWith(" *") && pattern.split("*").length === 2;
		const source = (alone ? pattern.slice(0, -2) : pattern)
			.split("*")
			.map((part) => part.replace(/[.*+?^${}()|[\]\\]/g, "\\$&"))
			.join(".*");
		return new RegExp(`^${source}${alone ? "( .*)?" : ""}$`).test(command);
	});
}

describe("agent limits", () => {
	test("hold only deny rules, since cloud sessions ignore the rest", () => {
		expect(Object.keys(settings.permissions)).toEqual(["deny"]);
	});

	test("refuse env and key files, and reopen the example after that", () => {
		// In this order: an exception counts only after the rule it reopens.
		expect(
			settings.permissions.deny.filter((rule) => rule.startsWith("Read(")),
		).toEqual([
			"Read(**/.env)",
			"Read(**/.env.*)",
			"Read(!**/.env.example)",
			"Read(**/*.pem)",
			"Read(**/*.key)",
			"Read(**/*.p8)",
			"Read(**/*.p12)",
			"Read(~/.ssh/**)",
		]);
	});

	test.each([
		"gh release create v1",
		"gh release edit v1 --draft=false",
		"gh release upload v1 a.tgz",
		"gh release delete v1",
		"gh release delete-asset v1 a.tgz",
		"npm run publish:notion -- --request live.json --live",
		"npm run-script publish:notion -- --file a.md --live",
		"npx tsx src/cli.ts publish --request live.json --live",
		"npm run governance:webhook-shadow-drain -- --live",
	])("refuse %s", (command) => {
		expect(refused(command)).toBe(true);
	});

	test.each([
		"gh release view v1",
		"gh release list",
		"npm run publish:notion -- --destination weekly_reviews --file a.md",
		"npm run publish:notion -- --request live.json --dry-run",
		"npm run governance:webhook-shadow-drain",
		"npm run verify",
	])("allow %s", (command) => {
		expect(refused(command)).toBe(false);
	});
});
