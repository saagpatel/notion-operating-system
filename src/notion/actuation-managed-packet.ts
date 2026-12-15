import type { DirectNotionClient } from "./direct-notion-client.js";

const START = "<!-- codex:notion-actuation-packet:start -->";
const END = "<!-- codex:notion-actuation-packet:end -->";

function locatePacket(markdown: string): string | undefined {
	const variants = (marker: string) => {
		const escapedColons = marker.replace(/:/g, "\\:");
		const escapeAngles = (value: string) =>
			value.replace("<", "\\<").replace(/>$/, "\\>");
		return [
			marker,
			escapeAngles(marker),
			escapedColons,
			escapeAngles(escapedColons),
		];
	};
	const occurrences = (marker: string) => {
		const matches: Array<{ index: number; length: number }> = [];
		for (const variant of variants(marker)) {
			let index = markdown.indexOf(variant);
			while (index !== -1) {
				matches.push({ index, length: variant.length });
				index = markdown.indexOf(variant, index + variant.length);
			}
		}
		return matches;
	};
	const starts = occurrences(START);
	const ends = occurrences(END);
	const prefixes =
		markdown.replace(/\\/g, "").match(/codex:notion-actuation-packet:/g)
			?.length ?? 0;
	if (
		prefixes !== starts.length + ends.length ||
		starts.length !== ends.length ||
		starts.length > 1 ||
		ends.length > 1 ||
		(starts[0] && ends[0] && ends[0].index < starts[0].index)
	) {
		throw new Error("Actuation packet markers are ambiguous or incomplete.");
	}
	if (!starts[0] || !ends[0]) return undefined;
	return markdown.slice(starts[0].index, ends[0].index + ends[0].length);
}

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
	const oldSection = locatePacket(page.markdown);
	const section = input.section.trim();
	if (locatePacket(section) !== section) {
		throw new Error("Actuation packet markers are missing.");
	}
	if (oldSection === section) return;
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

export async function prependManagedPacketNotice(input: {
	api: DirectNotionClient;
	pageId: string;
	notice: string;
}) {
	const page = await input.api.readPageMarkdown(input.pageId);
	if (page.truncated || page.unknownBlockIds?.length) return false;
	const section = locatePacket(page.markdown);
	if (!section) return false;
	const next = section.replace(START, `${START}\n> ${input.notice}`);
	await input.api.patchPageMarkdown({
		pageId: input.pageId,
		command: "update_content",
		maxAttempts: 1,
		contentUpdates: [
			{ oldStr: section, newStr: next, replaceAllMatches: false },
		],
	});
	return true;
}
