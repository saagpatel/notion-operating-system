import { describe, expect, test } from "vitest";
import { previewLinkProblem } from "../src/notion/preview-links.js";
import type { NotionPageProperty } from "../src/notion/local-portfolio-control-tower-live.js";

const policy = { id: "11111111-1111-4111-8111-111111111111" };
const target = { id: "22222222-2222-4222-8222-222222222222" };
const relation = (...ids: string[]): NotionPageProperty => ({
	type: "relation",
	relation: ids.map((id) => ({ id })),
});
const links = {
	Policy: relation(policy.id.replaceAll("-", "")),
	"Target Source": relation(target.id),
};
test("one complete policy and target resolve independently of source order", () => {
	expect(
		previewLinkProblem(
			{ properties: links },
			[target, policy],
			[policy, target],
		),
	).toBeUndefined();
});
describe.each([
	["Policy", policy],
	["Target Source", target],
] as const)("preview %s", (name, entry) => {
	test("rejects ambiguous or incomplete links even when the first entry resolves", () => {
		for (const property of [
			relation(),
			relation(""),
			relation("missing"),
			relation(entry.id, "another"),
			relation(entry.id, entry.id),
			{ ...relation(entry.id), has_more: true },
			{ type: "rich_text" },
		]) {
			expect(
				previewLinkProblem(
					{ properties: { ...links, [name]: property } },
					[policy],
					[target],
				),
			).toContain(name);
		}
	});
	test("requires exactly one matching source record", () => {
		expect(
			previewLinkProblem(
				{ properties: links },
				name === "Policy" ? [policy, policy] : [policy],
				name === "Policy" ? [target] : [target, target],
			),
		).toContain(name);
	});
});
