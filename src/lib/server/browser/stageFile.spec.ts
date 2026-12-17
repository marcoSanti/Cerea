import { createHash } from "node:crypto";
import { describe, expect, it } from "vitest";
import { FILE_CHUNK_BYTES } from "./contract";
import { stageFile, stageShared, type StageLink } from "./stageFile";

function fakeLink(over: Partial<StageLink> = {}) {
	const calls: { op: string; args: Record<string, unknown> }[] = [];
	const received = new Map<string, Buffer[]>();
	const link: StageLink = {
		browserStage: async (args) => {
			calls.push({ op: "stage", args });
			const parts = received.get(args.id) ?? [];
			parts.push(Buffer.from(args.data, "base64"));
			received.set(args.id, parts);
			const got = parts.reduce((n, b) => n + b.length, 0);
			return {
				received: got,
				complete: got === args.size,
				...(got === args.size
					? { path: `/state/browser/playwright-out/stage/${args.id}/${args.name}` }
					: {}),
			};
		},
		browserStageShared: async (args) => {
			calls.push({ op: "stageShared", args });
			return {
				received: 3,
				complete: true,
				path: `/state/browser/playwright-out/stage/${args.id}/x`,
			};
		},
		browserUnstage: async (args) => {
			calls.push({ op: "unstage", args });
			return { removed: true };
		},
		...over,
	};
	return { link, calls, received };
}

const file = (bytes: Buffer) => ({
	name: "big.bin",
	bytes,
	sha256: createHash("sha256").update(bytes).digest("hex"),
});

describe("stageFile", () => {
	it("sends the bytes in order in chunks and answers the path the machine gave", async () => {
		const { link, calls, received } = fakeLink();
		const bytes = Buffer.alloc(FILE_CHUNK_BYTES * 2 + 5, 7);
		const staged = await stageFile(link, file(bytes));
		const stageCalls = calls.filter((c) => c.op === "stage");
		expect(stageCalls.map((c) => c.args.offset)).toEqual([
			0,
			FILE_CHUNK_BYTES,
			FILE_CHUNK_BYTES * 2,
		]);
		expect(stageCalls.every((c) => c.args.size === bytes.length && c.args.name === "big.bin")).toBe(
			true
		);
		const id = String(stageCalls[0].args.id);
		expect(id).toMatch(/^[0-9a-f]{32}$/);
		expect(Buffer.concat(received.get(id) ?? []).equals(bytes)).toBe(true);
		expect(staged.path).toBe(`/state/browser/playwright-out/stage/${id}/big.bin`);
		await staged.release();
		expect(calls.at(-1)).toEqual({ op: "unstage", args: { id } });
	});

	it("stages an empty file in one call", async () => {
		const { link, calls } = fakeLink();
		const staged = await stageFile(link, file(Buffer.alloc(0)));
		expect(calls.filter((c) => c.op === "stage")).toHaveLength(1);
		expect(staged.path).toContain("/stage/");
	});

	it("removes the stage when a chunk fails, and says why", async () => {
		const { link, calls } = fakeLink({
			browserStage: async () => {
				throw new Error("too_large");
			},
		});
		await expect(stageFile(link, file(Buffer.from("abc")))).rejects.toThrow("too_large");
		expect(calls.at(-1)?.op).toBe("unstage");
	});

	it("refuses an answer that does not add up, and an aborted run", async () => {
		const bad = fakeLink({
			browserStage: async () => ({ received: 1, complete: true, path: "/x" }),
		});
		await expect(stageFile(bad.link, file(Buffer.from("abc")))).rejects.toThrow("in order");
		expect(bad.calls.at(-1)?.op).toBe("unstage");
		const ctl = new AbortController();
		ctl.abort();
		await expect(stageFile(fakeLink().link, file(Buffer.from("abc")), ctl.signal)).rejects.toThrow(
			"Aborted"
		);
	});

	it("stageShared asks the machine to copy a shared file and answers the stage's path", async () => {
		const { link, calls } = fakeLink();
		const staged = await stageShared(link, "/Users/me/Documents/a.pdf");
		const id = String(calls[0].args.id);
		expect(calls[0]).toMatchObject({
			op: "stageShared",
			args: { path: "/Users/me/Documents/a.pdf" },
		});
		expect(staged.path).toBe(`/state/browser/playwright-out/stage/${id}/x`);
		await staged.release();
		expect(calls.at(-1)).toEqual({ op: "unstage", args: { id } });
	});

	it("stageShared leaves nothing when the machine refuses", async () => {
		const { link, calls } = fakeLink({
			browserStageShared: async () => {
				throw new Error("not inside a shared folder");
			},
		});
		await expect(stageShared(link, "/etc/passwd")).rejects.toThrow("shared folder");
		expect(calls.at(-1)?.op).toBe("unstage");
	});
});
