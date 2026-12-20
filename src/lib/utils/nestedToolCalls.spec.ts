import { describe, expect, it } from "vitest";
import {
	MessageToolUpdateType,
	MessageUpdateType,
	type MessageUpdate,
} from "#lib/types/MessageUpdate.ts";
import { nestedToolUuids, withoutNestedToolUpdates } from "./nestedToolCalls";

const call = (uuid: string, parentUuid?: string) =>
	({
		type: MessageUpdateType.Tool,
		subtype: MessageToolUpdateType.Call,
		uuid,
		call: { name: "t", parameters: {} },
		...(parentUuid ? { parentUuid } : {}),
	}) as unknown as MessageUpdate;
const result = (uuid: string) =>
	({
		type: MessageUpdateType.Tool,
		subtype: MessageToolUpdateType.Result,
		uuid,
		result: { status: "success" },
	}) as unknown as MessageUpdate;
const err = (uuid: string) =>
	({
		type: MessageUpdateType.Tool,
		subtype: MessageToolUpdateType.Error,
		uuid,
		message: "x",
	}) as unknown as MessageUpdate;
const text = { type: MessageUpdateType.Stream, token: "hi" } as unknown as MessageUpdate;

describe("nested tool calls", () => {
	const updates = [
		text,
		call("top"),
		call("n1", "top"),
		result("n1"),
		call("n2", "top"),
		err("n2"),
		result("top"),
	];

	it("finds the uuids of nested calls", () => {
		expect([...nestedToolUuids(updates)].sort()).toEqual(["n1", "n2"]);
	});

	it("drops every frame of a nested call and keeps the rest in order", () => {
		const kept = withoutNestedToolUpdates(updates);
		expect(kept).toEqual([text, updates[1], updates[6]]);
	});

	it("returns the updates unchanged when nothing is nested", () => {
		const plain = [text, call("a"), result("a")];
		expect(withoutNestedToolUpdates(plain)).toEqual(plain);
	});
});
