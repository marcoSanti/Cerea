/** A sub-agent card and the background (ADR 0143): a message moves it there, not a button. */
import { describe, expect, it } from "vitest";
import { renderWithApp } from "#lib/components/__tests__/renderWithApp.ts";
import SubAgentCard from "./SubAgentCard.svelte";
import {
	MessageToolUpdateType,
	MessageUpdateType,
	type MessageSubAgentUpdate,
	type MessageToolUpdate,
} from "#lib/types/MessageUpdate.ts";

const state = (over: Partial<MessageSubAgentUpdate> = {}): MessageSubAgentUpdate => ({
	type: MessageUpdateType.SubAgent,
	uuid: "card 1",
	title: "Compare the licences",
	model: "Big One",
	status: "running",
	activity: "reading a.test/license",
	steps: [],
	...over,
});

const note = (text: string): MessageToolUpdate =>
	({
		type: MessageUpdateType.Tool,
		subtype: MessageToolUpdateType.Result,
		uuid: "card 1",
		result: {
			status: "success",
			call: { name: "delegate", parameters: {} },
			outputs: [{ text }],
			display: true,
		},
	}) as unknown as MessageToolUpdate;

const mount = (props: Parameters<typeof renderWithApp<typeof SubAgentCard>>[1]) =>
	renderWithApp(SubAgentCard, props, {
		page: { route: { id: "/conversation/[id]" }, params: { id: "conv1" }, data: {} },
	});

describe("a sub-agent card and the background", () => {
	it("offers no move of its own while it works", async () => {
		const screen = await mount({ update: state(), loading: true });
		await expect
			.element(screen.getByTestId("subagent-activity"))
			.toMatchTextContent("reading a.test/license");
		await expect
			.element(screen.getByRole("button", { name: /background/i }))
			.not.toBeInTheDocument();
		screen.unmount();
	});

	it("says why the user's message waits for it, in full", async () => {
		const why = "your message waits for this: you have the most background tasks running at once";
		const screen = await mount({ update: state({ activity: why }), loading: true });
		const line = screen.getByTestId("subagent-activity");
		await expect.element(line).toMatchTextContent(why);
		const { scrollHeight, clientHeight } = line.element();
		expect(scrollHeight).toBeLessThanOrEqual(clientHeight + 1);
		screen.unmount();
	});

	it("reads Continues in background once it was moved, and the note is not shown as an answer", async () => {
		const screen = await mount({
			update: state({ status: "background", activity: undefined }),
			tool: [note("The sub-agent was moved to the background as task 123.")],
			loading: false,
		});
		await expect
			.element(screen.getByTestId("subagent-status"))
			.toMatchTextContent("Continues in background");
		await expect
			.element(screen.getByTestId("subagent-card"))
			.toHaveAttribute("data-status", "background");
		await expect.element(screen.getByTestId("subagent-preview")).not.toBeInTheDocument();
		screen.unmount();
	});
});
