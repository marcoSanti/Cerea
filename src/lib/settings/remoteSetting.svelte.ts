/**
 * One setting (or a few that belong together) kept on the server, as a settings page uses it.
 *
 * A choice saves at once: `save` shows it immediately, sends only what changed, and puts the
 * control back if the server refuses. Requests go one at a time, so two quick taps end in the
 * order they were made. The menu row and the topic screen read the same instance, so a saved
 * value shows in both.
 */
import { m } from "#lib/paraglide/messages.js";
import { saveNote } from "#lib/settings/saveNote.svelte.ts";

export interface RemoteSettingSource<T extends object, P extends object> {
	read: () => Promise<T>;
	/** Sends the change; answers with what the server now holds (all of it, or the part it returns). */
	write: (patch: P) => Promise<Partial<T>>;
	/** The sentence for a failed read or save. */
	sentence: (err: unknown, during: "read" | "save") => string;
}

export class RemoteSetting<T extends object, P extends object = Partial<T>> {
	#saved = $state.raw<T | null>(null);
	/** Choices sent and not yet answered, oldest first. */
	#pending = $state.raw<Partial<T>[]>([]);
	#source: RemoteSettingSource<T, P>;
	#queue: Promise<unknown> = Promise.resolve();
	#reading: Promise<void> | null = null;

	loadFailure = $state<string | null>(null);
	saveFailure = $state<string | null>(null);
	busy = $derived(this.#pending.length > 0);

	/** What to show: the saved values, with the choices on their way over them. */
	data = $derived.by<T | null>(() =>
		this.#saved === null ? null : Object.assign({}, this.#saved, ...this.#pending)
	);

	constructor(source: RemoteSettingSource<T, P>) {
		this.#source = source;
	}

	#next<R>(job: () => Promise<R>): Promise<R> {
		const run = this.#queue.then(job);
		this.#queue = run.catch(() => undefined);
		return run;
	}

	/** Reads it, or reads it again. What is already on screen stays until the answer is in. */
	load(): Promise<void> {
		this.#reading ??= this.#next(async () => {
			try {
				this.#saved = await this.#source.read();
				this.loadFailure = null;
			} catch (err) {
				if (this.#saved === null) this.loadFailure = this.#source.sentence(err, "read");
			} finally {
				this.#reading = null;
			}
		});
		return this.#reading;
	}

	/**
	 * Saves `patch`, or what it makes of the saved values when its turn comes: for a setting sent
	 * whole, so that a choice refused meanwhile is not sent again with the next one. `shown` is how it looks on screen meanwhile. `unchanged` is for typed text: is
	 * what the server holds now still what the user started from? When it is not, nothing is
	 * written: the newer text is loaded and the user is told, and saving again then replaces it
	 * knowingly.
	 */
	save(
		patch: P | ((saved: T | null) => P),
		options: { shown?: Partial<T>; unchanged?: (now: T) => boolean } = {}
	): Promise<boolean> {
		const shown = options.shown ?? {};
		this.#pending = [...this.#pending, shown];
		this.saveFailure = null;
		saveNote.clear();
		return this.#next(async () => {
			try {
				if (options.unchanged) {
					const now = await this.#source.read();
					this.#saved = now;
					if (!options.unchanged(now)) {
						this.saveFailure = m["settings.save.changed_meanwhile"]();
						return false;
					}
				}
				const answer = await this.#source.write(
					typeof patch === "function" ? patch(this.#saved) : patch
				);
				this.#saved = Object.assign({}, this.#saved, answer);
				saveNote.show();
				return true;
			} catch (err) {
				this.saveFailure = this.#source.sentence(err, "save");
				return false;
			} finally {
				this.#pending = this.#pending.filter((entry) => entry !== shown);
			}
		});
	}
}
