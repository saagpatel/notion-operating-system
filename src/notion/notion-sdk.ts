import { Client } from "@notionhq/client";

import { DEFAULT_NOTION_VERSION } from "../config/runtime-config.js";

export function createNotionSdkClient(
	token: string,
	options: { retry?: false } = {},
): Client {
	return new Client({
		auth: token,
		...options,
		notionVersion: DEFAULT_NOTION_VERSION,
	});
}
