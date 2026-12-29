/** Stands in for what the delete dialogs ask about agent sessions. */
import { vi } from "vitest";
import type { StartedAgentItem } from "#lib/api/v3/agentSessions.ts";

export const startedItem = (
	agentId: string,
	over: Partial<StartedAgentItem> = {}
): StartedAgentItem => ({
	computerId: "c1",
	computer: "Laptop",
	agentId,
	title: `Session ${agentId}`,
	workspace: "repo",
	conversationId: "a".repeat(24),
	computerOffline: false,
	usedByAnotherConversation: false,
	...over,
});

export interface StartedApi {
	items: StartedAgentItem[];
	/** When set, what a query by `projectIds` answers, in place of `items`. */
	byProject?: Record<string, StartedAgentItem[]>;
	/** The queries of `/agents/started`, in order. */
	asked: URLSearchParams[];
	/** Every other request that changes something, as `METHOD path?query`. */
	sent: string[];
	/** The check itself fails. */
	broken: boolean;
	/** Holds every answer to the check until called. */
	hold: () => () => void;
}

export function stubStartedApi(items: StartedAgentItem[] = []): StartedApi {
	let held: Promise<void> | undefined;
	const api: StartedApi = {
		items,
		asked: [],
		sent: [],
		broken: false,
		hold() {
			let release = () => {};
			held = new Promise<void>((resolve) => (release = resolve));
			return release;
		},
	};
	vi.stubGlobal(
		"fetch",
		vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
			const url = new URL(String(input), "http://localhost");
			if (url.pathname === "/api/v3/agents/started") {
				api.asked.push(url.searchParams);
				await held;
				return api.broken
					? Response.json({ detail: "No." }, { status: 500 })
					: Response.json({
							items: api.byProject
								? (url.searchParams.get("projectIds")?.split(",") ?? []).flatMap((projectId) =>
										(api.byProject?.[projectId] ?? []).map((item) => ({ ...item, projectId }))
									)
								: api.items,
						});
			}
			if (init?.method && init.method !== "GET") {
				api.sent.push(`${init.method} ${url.pathname}${url.search}`);
				return new Response(null, { status: 204 });
			}
			return Response.json({ items: [], nextCursor: null, complete: true });
		})
	);
	return api;
}
