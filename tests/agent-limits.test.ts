import { readFileSync } from "node:fs";

import { describe, expect, test } from "vitest";

const settings = JSON.parse(readFileSync(".claude/settings.json", "utf8")) as {
	permissions: { deny: string[] };
};
const scripts = (
	JSON.parse(readFileSync("package.json", "utf8")) as {
		scripts: Record<string, string>;
	}
).scripts;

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

	test.each([
		"npm run publish:notion -- --destination weekly_reviews --file a.md --live",
		"npm run publish:notion -- --request live.json",
		"npm run -s publish:notion -- --request live.json",
		"npx tsx src/cli.ts publish --request live.json",
		"npm run preview:notion -- --file a.md --live",
		"npm run portfolio-audit:publish-notion -- --live",
		"gh release create v1",
		"gh release edit v1 --draft=false",
		"npm publish --dry-run",
		"vercel --prod",
		"vercel deploy --prebuilt --prod",
		"vercel deploy --target=production",
		"vercel promote some-url",
		"npx vercel --prod",
		"npx -y vercel@latest deploy --prod",
	])("refuse %s", (command) => {
		expect(refused(command)).toBe(true);
	});

	test.each([
		"npm run preview:notion -- --destination weekly_reviews --file a.md",
		"npm run preview:notion -- --request live.json",
		"npm run portfolio-audit:publish-notion",
		"npm run dry-run:example",
		"npm run verify",
		"gh release view v1",
		"vercel inspect some-url",
		"vercel deploy",
		"npx vercel inspect some-url",
		"npx vercel deploy",
	])("allow %s", (command) => {
		expect(refused(command)).toBe(false);
	});

	test("the preview command can only make dry runs", () => {
		expect(scripts["preview:notion"]).toBe(
			`${scripts["publish:notion"]} --dry-run`,
		);
	});
});
