import { describe, expect, it, vi } from "vitest";
import { ObjectId } from "mongodb";

const mocks = vi.hoisted(() => ({
	available: true,
	settings: { webSearchEnabled: undefined as boolean | undefined },
	project: undefined as { defaultWebSearch?: boolean } | undefined,
}));

vi.mock("#lib/server/webSearch/config.ts", () => ({
	resolveWebSearchFor: async () => ({ available: mocks.available }),
}));
vi.mock("#lib/server/database.ts", () => ({
	collections: {
		users: { findOne: async () => null },
		settings: { findOne: async () => mocks.settings },
		projects: { findOne: async () => mocks.project },
	},
}));

import {
	WEB_SEARCH_NEEDS_TOOLS_LINE,
	WEB_SEARCH_OFF_LINE,
	webSearchNoticeFor,
	webSearchNoticeLine,
} from "./webSearchNotice";

describe("webSearchNoticeLine", () => {
	it("tells a tool-less model that search is on but it cannot search", () => {
		expect(webSearchNoticeLine({ enabled: true, available: true, toolsEnabled: false })).toBe(
			"Web search is on, but this model cannot use tools, so it cannot search. Pick a model that supports tools."
		);
	});
	it("points a tool-capable model at the switch when search is off", () => {
		expect(webSearchNoticeLine({ enabled: false, available: true, toolsEnabled: true })).toBe(
			WEB_SEARCH_OFF_LINE
		);
		expect(WEB_SEARCH_OFF_LINE).toContain("Use web search when available");
	});
	it("says nothing when search works, or search is not available", () => {
		expect(
			webSearchNoticeLine({ enabled: true, available: true, toolsEnabled: true })
		).toBeUndefined();
		expect(
			webSearchNoticeLine({ enabled: true, available: false, toolsEnabled: false })
		).toBeUndefined();
		expect(
			webSearchNoticeLine({ enabled: false, available: false, toolsEnabled: true })
		).toBeUndefined();
		expect(
			webSearchNoticeLine({ enabled: false, available: true, toolsEnabled: false })
		).toBeUndefined();
	});
});

describe("webSearchNoticeFor", () => {
	const locals = { user: { _id: new ObjectId() }, token: "t" } as never;
	const noTools = { model: { supportsTools: false }, locals } as never;
	const tools = { model: { supportsTools: true }, locals } as never;

	it("follows the user's setting (absent counts as on), then the project default", async () => {
		mocks.available = true;
		mocks.settings = { webSearchEnabled: undefined };
		mocks.project = undefined;
		expect(await webSearchNoticeFor(tools, {})).toBeUndefined();
		expect(await webSearchNoticeFor(noTools, {})).toBe(WEB_SEARCH_NEEDS_TOOLS_LINE);
		mocks.settings = { webSearchEnabled: false };
		expect(await webSearchNoticeFor(tools, {})).toBe(WEB_SEARCH_OFF_LINE);
		expect(await webSearchNoticeFor(noTools, {})).toBeUndefined();
		mocks.settings = { webSearchEnabled: undefined };
		mocks.project = { defaultWebSearch: false };
		expect(await webSearchNoticeFor(tools, { projectId: "p" as never })).toBe(WEB_SEARCH_OFF_LINE);
	});
	it("lets forceTools win and says nothing where web search is off", async () => {
		mocks.project = undefined;
		mocks.settings = { webSearchEnabled: true };
		expect(
			await webSearchNoticeFor(
				{ model: { supportsTools: true }, forceTools: false, locals } as never,
				{}
			)
		).toBe(WEB_SEARCH_NEEDS_TOOLS_LINE);
		// A group with web search off: nobody is told to switch it on.
		mocks.available = false;
		expect(await webSearchNoticeFor(noTools, {})).toBeUndefined();
		mocks.settings = { webSearchEnabled: false };
		expect(await webSearchNoticeFor(tools, {})).toBeUndefined();
	});
});
