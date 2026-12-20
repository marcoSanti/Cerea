/**
 * A queue a producer pushes into (an EventSource's listeners) and one async
 * generator drains. `end()` lets the consumer finish what is already queued,
 * then stops. Shared by the two EventSource-backed streams
 * ({@link reattachStream}, `codeAgentStream`); their reconnect rules differ
 * and stay in each.
 */
export function createPushQueue<T>(): {
	push: (item: T) => void;
	end: () => void;
	readonly ended: boolean;
	drain: () => AsyncGenerator<T>;
} {
	const queue: T[] = [];
	let done = false;
	let wake: (() => void) | null = null;
	const notify = () => {
		wake?.();
		wake = null;
	};
	return {
		push(item) {
			queue.push(item);
			notify();
		},
		end() {
			done = true;
			notify();
		},
		get ended() {
			return done;
		},
		async *drain() {
			for (;;) {
				const next = queue.shift();
				if (next !== undefined) {
					yield next;
					continue;
				}
				if (done) return;
				await new Promise<void>((resolve) => (wake = resolve));
			}
		},
	};
}
