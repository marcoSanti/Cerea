// Shouldn't be needed if we dove into sveltekit internals, see https://github.com/huggingface/chat-ui/pull/88#issuecomment-1523173850

import { logger } from "#lib/server/logger.ts";
import { collections } from "#lib/server/database.ts";
import { onExit } from "./exitHandler";

/** How often aborts written by other processes are looked for. */
export const ABORT_POLL_MS = 500;
/**
 * How long an abort stays in memory: the rows expire 30 s after their last
 * write (the TTL index on `updatedAt`) and Mongo sweeps once a minute, so a row
 * can live about 90 s. An entry does not outlive that, and a long-lived process
 * does not accumulate one entry per conversation ever stopped. A poll asks for
 * exactly the rows this recent, so the two agree.
 */
export const ABORT_KEEP_MS = 90_000;

export interface AbortedGenerationsOptions {
	pollMs?: number;
	now?: () => number;
}

/**
 * Which conversations were stopped, and when, for the generation loops that
 * check between tokens (`getAbortTime`, synchronous).
 *
 * Two sources feed it. The stop request that lands in THIS process reports
 * itself with `noteAbort`, so its own generation sees the stop on the very next
 * check, with no database round trip in between. A stop that lands on another
 * process only exists as a row in `abortedGenerations`: a poll reads the rows
 * written in the last {@link ABORT_KEEP_MS} (the `updatedAt` index; the
 * collection only holds about that much), not a cursor of the newest row seen:
 * a cursor moved by a writer whose clock runs ahead would sit in the future and
 * hide every later stop.
 *
 * The two sources are kept apart. The polled entries are replaced wholesale by
 * each poll, so a row that was consumed or cleared drops out within one poll
 * (an entry that outlived its row could abort a new generation in that
 * conversation, with a writer clock ahead). A noted entry stays until a poll
 * that STARTED after it was noted has completed: from then on the row is
 * visible to the poll, or it was deleted. `getAbortTime` is the later of the two.
 */
export class AbortedGenerations {
	private static instance: AbortedGenerations;

	/** Exactly the rows the latest poll returned. */
	private polled = new Map<string, Date>();
	/** Stops noted by this process; `seq` orders them against poll starts. */
	private readonly noted = new Map<string, { at: Date; seq: number }>();
	private seq = 0;
	private inflight: Promise<void> | null = null;
	private readonly timer: ReturnType<typeof setInterval>;
	private readonly now: () => number;

	constructor(options: AbortedGenerationsOptions = {}) {
		this.now = options.now ?? Date.now;
		this.timer = setInterval(() => void this.poll(), options.pollMs ?? ABORT_POLL_MS);
		this.timer.unref?.();
		onExit(() => this.stop());

		void this.poll();
	}

	public static getInstance(): AbortedGenerations {
		if (!AbortedGenerations.instance) {
			AbortedGenerations.instance = new AbortedGenerations();
		}

		return AbortedGenerations.instance;
	}

	public getAbortTime(conversationId: string): Date | undefined {
		const a = this.polled.get(conversationId);
		const b = this.noted.get(conversationId)?.at;
		return a && b ? (a > b ? a : b) : (a ?? b);
	}

	/**
	 * A stop written by this process (the stop-generating route), made visible to
	 * this process's readers at once. Other processes find it by polling.
	 */
	public noteAbort(conversationId: string, at: Date): void {
		const known = this.noted.get(conversationId)?.at;
		this.noted.set(conversationId, { at: !known || known < at ? at : known, seq: ++this.seq });
	}

	public stop(): void {
		clearInterval(this.timer);
	}

	/** One look at the collection. Public for tests; the interval calls it. */
	public poll(): Promise<void> {
		// A look already under way is the look: overlapping reads would only repeat it.
		this.inflight ??= this.look().finally(() => {
			this.inflight = null;
		});
		return this.inflight;
	}

	private async look(): Promise<void> {
		// Noted before this look began: the look will see their rows (or their deletion).
		const startedAfter = this.seq;
		try {
			const since = new Date(this.now() - ABORT_KEEP_MS);
			const rows = await collections.abortedGenerations
				// A row with no `updatedAt` (an old one) is dated by `createdAt`.
				.find({
					$or: [
						{ updatedAt: { $gte: since } },
						{ updatedAt: { $exists: false }, createdAt: { $gte: since } },
					],
				})
				.toArray();
			const next = new Map<string, Date>();
			for (const row of rows) {
				const id = row.conversationId.toString();
				const at: Date = row.updatedAt ?? row.createdAt;
				const known = next.get(id);
				if (!known || known < at) next.set(id, at);
			}
			this.polled = next;
			for (const [id, entry] of this.noted) if (entry.seq <= startedAfter) this.noted.delete(id);
			this.prune();
		} catch (err) {
			logger.error(err, "Error updating aborted generations list");
		}
	}

	private prune(): void {
		const cutoff = this.now() - ABORT_KEEP_MS;
		// A noted entry whose polls keep failing still does not outlive the rows' expiry.
		for (const [conversationId, { at }] of this.noted) {
			if (at.getTime() < cutoff) this.noted.delete(conversationId);
		}
	}
}
