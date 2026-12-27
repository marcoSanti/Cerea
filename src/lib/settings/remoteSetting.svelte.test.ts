import { describe, expect, it, vi } from "vitest";
import { Draft } from "./draft.svelte";
import { RemoteSetting } from "./remoteSetting.svelte";
import { chatAddress } from "#lib/stores/lastChat.svelte.ts";

type Value = { a: number; b: number };
function make(write: (patch: Partial<Value>) => Promise<Partial<Value>>) {
	const held = { value: { a: 1, b: 1 } };
	const setting = new RemoteSetting<Value>({
		read: async () => ({ ...held.value }),
		write,
		sentence: () => "It failed.",
	});
	return { held, setting };
}

describe("RemoteSetting", () => {
	it("shows a choice at once, and sends two quick ones in the order they were made", async () => {
		const order: Partial<Value>[] = [];
		const { setting } = make(async (patch) => {
			order.push(patch);
			await new Promise((done) => setTimeout(done, order.length === 1 ? 30 : 0));
			return patch;
		});
		await setting.load();
		const first = setting.save({ a: 2 }, { shown: { a: 2 } });
		const second = setting.save({ a: 3 }, { shown: { a: 3 } });
		expect(setting.data).toEqual({ a: 3, b: 1 });
		await Promise.all([first, second]);
		expect(order).toEqual([{ a: 2 }, { a: 3 }]);
		expect(setting.data).toEqual({ a: 3, b: 1 });
		expect(setting.busy).toBe(false);
	});

	it("puts the value back and says why when the server refuses", async () => {
		const { setting } = make(() => Promise.reject(new Error("no")));
		await setting.load();
		expect(await setting.save({ a: 2 }, { shown: { a: 2 } })).toBe(false);
		expect(setting.data).toEqual({ a: 1, b: 1 });
		expect(setting.saveFailure).toBe("It failed.");
	});

	it("does not write over a newer value, and shows it", async () => {
		const write = vi.fn(async (patch: Partial<Value>) => patch);
		const { held, setting } = make(write);
		await setting.load();
		held.value = { a: 7, b: 1 };
		expect(await setting.save({ a: 2 }, { unchanged: (now) => now.a === 1 })).toBe(false);
		expect(write).not.toHaveBeenCalled();
		expect(setting.data?.a).toBe(7);
		expect(await setting.save({ a: 2 }, { unchanged: (now) => now.a === 7 })).toBe(true);
	});

	it("builds a setting sent whole from what was kept, not from a choice that was refused", async () => {
		const sent: Partial<Value>[] = [];
		const { setting } = make(async (patch) => {
			sent.push(patch);
			if (sent.length === 1) throw new Error("no");
			return patch;
		});
		await setting.load();
		const first = setting.save((now) => ({ ...now, a: 2 }), { shown: { a: 2 } });
		const second = setting.save((now) => ({ ...now, b: 2 }), { shown: { b: 2 } });
		expect(await Promise.all([first, second])).toEqual([false, true]);
		expect(sent[1]).toEqual({ a: 1, b: 2 });
	});
});

describe("Draft", () => {
	it("keeps what is typed while a save runs", () => {
		let saved = $state("one");
		const draft = new Draft(() => saved);
		draft.value = "two";
		const settle = draft.sending();
		draft.value = "two and more";
		saved = "two";
		settle(true);
		expect([draft.value, draft.over, draft.dirty]).toEqual(["two and more", "two", true]);
		const again = draft.sending();
		saved = "two and more";
		again(true);
		expect(draft.dirty).toBe(false);
	});

	it("is over what is saved, and follows it until something is typed", () => {
		let saved = $state("one");
		const draft = new Draft(() => saved);
		saved = "two";
		expect(draft.value).toBe("two");
		draft.value = "mine";
		saved = "three";
		expect([draft.value, draft.over, draft.dirty]).toEqual(["mine", "two", true]);
		draft.rebase();
		expect([draft.value, draft.over]).toEqual(["mine", "three"]);
		draft.value = " three ";
		expect(draft.dirty).toBe(false);
		draft.reset();
		expect(draft.value).toBe("three");
	});
});

it("only a chat or an agent session is a way back", () => {
	const of = (path: string) => chatAddress(new URL(path, "http://x"));
	expect(of("/conversation/abc?x=1")).toEqual({ href: "/conversation/abc", kind: "chat" });
	expect(of("/code?agent=a1")).toEqual({ href: "/code?agent=a1", kind: "session" });
	expect(of("/")).toEqual({ href: "/", kind: "chat" });
	for (const path of ["/code", "/settings/chats", "/admin", "/conversation/abc/export"]) {
		expect(of(path)).toBeNull();
	}
});
