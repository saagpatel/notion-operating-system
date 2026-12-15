import { expect, test } from "vitest";
import { canonicalRequest } from "../src/notion/action-request-snapshot.js";
import { titleFromProperty } from "../src/notion/local-portfolio-control-tower-live.js";
import { toActionRequestRecord } from "../src/notion/local-portfolio-governance-live.js";

test("query and direct page titles compare consistently after conversion", () => {
	const title = { type: "title", title: [{ plain_text: "Release " }] };
	const page = { id: "request", url: "synthetic", properties: { Name: title } };
	const queried = toActionRequestRecord({
		...page,
		title: titleFromProperty(title),
	});
	const direct = toActionRequestRecord({ ...page, title: "Release " });
	expect(queried.title).toBe("Release");
	expect(direct.title).toBe("Release ");
	expect(canonicalRequest(direct)).toEqual(canonicalRequest(queried));
});
