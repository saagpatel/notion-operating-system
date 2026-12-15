import type { DirectNotionClient } from "./direct-notion-client.js";
import { extractManagedSection } from "../utils/markdown.js";

const START = "<!-- codex:notion-actuation-packet:start -->";
const END = "<!-- codex:notion-actuation-packet:end -->";

export async function writeManagedActuationPacket(input: {
	api: DirectNotionClient;
	pageId: string;
	section: string;
	beforeWrite?: () => Promise<void>;
}) {
	const page = await input.api.readPageMarkdown(input.pageId);
	if (page.truncated || page.unknownBlockIds?.length) {
		throw new Error("Cannot safely update a partial page.");
	}
	const oldSection = extractManagedSection(page.markdown, START, END);
	const section = input.section.trim();
	if (!section.includes(START) || !section.includes(END)) {
		throw new Error("Actuation packet markers are missing.");
	}
	if (oldSection === section) return;
	if (
		oldSection &&
		page.markdown.indexOf(oldSection) !== page.markdown.lastIndexOf(oldSection)
	) {
		throw new Error("Actuation packet is ambiguous.");
	}
	if (
		!oldSection &&
		page.markdown.replace(/\\/g, "").includes("codex:notion-actuation-packet:")
	) {
		throw new Error("Actuation packet markers are incomplete.");
	}
	await input.beforeWrite?.();
	await input.api.patchPageMarkdown(
		oldSection
			? {
					pageId: input.pageId,
					command: "update_content",
					maxAttempts: 1,
					contentUpdates: [
						{ oldStr: oldSection, newStr: section, replaceAllMatches: false },
					],
				}
			: {
					pageId: input.pageId,
					command: "insert_content",
					maxAttempts: 1,
					newMarkdown: section,
				},
	);
}
