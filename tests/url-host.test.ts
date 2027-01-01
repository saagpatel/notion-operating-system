import { describe, expect, test } from "vitest";

import { parseUrlHost, urlHostMatches } from "../src/utils/url-host.js";

describe("url host", () => {
	test.each([
		["https://github.com/owner/repo", "github.com"],
		["github.com/owner/repo", "github.com"],
		["  HTTPS://GitHub.com./owner  ", "github.com"],
		["https://github.com:8443/owner", "github.com"],
		["ssh://git@github.com/owner/repo.git", "github.com"],
		["git@github.com:owner/repo.git", "github.com"],
		["https://github.com@evil.example/", "evil.example"],
		["github.com@evil.example:owner/repo", "evil.example"],
		["collection://ds-1", "ds-1"],
		["", undefined],
		["   ", undefined],
		["https://", undefined],
		["not a url", undefined],
		[undefined, undefined],
	])("reads the host of %j", (value, expected) => {
		expect(parseUrlHost(value)).toBe(expected);
	});

	test.each([
		"https://github.com",
		"https://api.github.com/repos",
		"github.com/owner/repo",
		"git@github.com:owner/repo",
	])("matches %s", (value) => {
		expect(urlHostMatches(value, "github.com")).toBe(true);
	});

	test.each([
		"https://github.com.evil.example",
		"https://notgithub.com",
		"https://evil.example/?next=github.com",
		"https://evil.example/github.com",
		"https://evil.example/#github.com",
		"https://github.com@evil.example",
		"https://evil.example\\@github.com",
		"evil.example/git@github.com:owner/repo",
		"",
		undefined,
	])("does not match lookalike %j", (value) => {
		expect(urlHostMatches(value, "github.com")).toBe(false);
	});

	test("can require a subdomain", () => {
		const options = { subdomainsOnly: true };

		expect(
			urlHostMatches("https://app.vercel.app", "vercel.app", options),
		).toBe(true);
		expect(urlHostMatches("https://vercel.app", "vercel.app", options)).toBe(
			false,
		);
		expect(urlHostMatches("https://notvercel.app", "vercel.app", options)).toBe(
			false,
		);
		expect(
			urlHostMatches(
				"https://app.vercel.app.evil.example",
				"vercel.app",
				options,
			),
		).toBe(false);
	});
});
