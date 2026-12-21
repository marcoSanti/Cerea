import { Redis, type RedisOptions } from "ioredis";
import { logger } from "#lib/server/logger.ts";
import type { Transport } from "./index";

/** Reconnect delay: 100 ms doubling to 5 s, with jitter so replicas do not reconnect in step. */
export function backoffMs(attempt: number): number {
	const base = Math.min(5_000, 100 * 2 ** Math.min(attempt - 1, 6));
	return Math.round(base * (0.75 + Math.random() * 0.5));
}

const common: RedisOptions = {
	retryStrategy: backoffMs,
	connectTimeout: 2_000,
	// A command that cannot be sent now is not worth waiting for: the safety poll covers it.
	maxRetriesPerRequest: 1,
};

/** Two connections to Valkey (a connection in subscribe mode can do nothing else). */
export function createValkeyTransport(url: string): Transport {
	const sub = new Redis(url, { ...common, lazyConnect: false });
	const pub = new Redis(url, { ...common, enableOfflineQueue: false });

	// One log line per outage, not one per failed attempt.
	let outage = false;
	const state: Array<(up: boolean) => void> = [];
	const emit = (up: boolean) => {
		for (const h of state) h(up);
	};
	for (const client of [sub, pub]) {
		client.on("error", (err) => {
			if (!outage) {
				outage = true;
				logger.warn(
					{ err: err.message },
					"[bus] Valkey unreachable; polling Mongo until it is back"
				);
			}
		});
	}
	sub.on("ready", () => {
		if (outage) logger.info("[bus] Valkey is back");
		outage = false;
		emit(true);
	});
	// "close" fires on every lost connection; reconnecting follows.
	sub.on("close", () => emit(false));

	return {
		isUp: () => sub.status === "ready",
		publish: (channel, message) => pub.publish(channel, message),
		subscribe: (channel) => sub.subscribe(channel),
		unsubscribe: (channel) => sub.unsubscribe(channel),
		onMessage: (handler) => {
			sub.on("message", handler);
		},
		onState: (handler) => {
			state.push(handler);
		},
		close: async () => {
			await Promise.allSettled([sub.quit(), pub.quit()]);
			sub.disconnect();
			pub.disconnect();
		},
	};
}
