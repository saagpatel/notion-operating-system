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
		["evil.example?next=git@github.com:owner/repo", "evil.example"],
		["evil.example#git@github.com:owner/repo", "evil.example"],
		["evil.example\\git@github.com:owner/repo", "evil.example"],
		["/github.com/owner", undefined],
		["//github.com/owner", undefined],
		["\\github.com\\owner", undefined],
		["mailto:someone@github.com", undefined],
		["someone@github.com", undefined],
		["github.com:owner/repo.git", "github.com"],
		["github.com:8443/owner", "github.com"],
		["github.com:8443/owner?by=@me", "github.com"],
		["github.com.evil.example:owner/repo.git", "github.com.evil.example"],
		["evil.example:owner/repo?next=github.com", "evil.example"],
		["github.com:owner@evil.example/repo", undefined],
		["git@github.com:owner@evil.example/repo", undefined],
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
		"github.com:owner/repo.git",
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
		"evil.example?next=git@github.com:owner/repo",
		"evil.example#git@github.com:owner/repo",
		"evil.example\\git@github.com:owner/repo",
		"github.com.evil.example:owner/repo.git",
		"notgithub.com:owner/repo.git",
		"github.com:owner@evil.example/repo",
		"/github.com/owner",
		"\\github.com\\owner",
		"mailto:someone@github.com",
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
