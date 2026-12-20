/**
 * One request id on everything Cerea sends the gateway.
 *
 * Cerea makes an id for each incoming request (`requestContext.ts`, in every
 * log line); the gateway makes its own (`x-pystino-request-id` on each
 * response). Sending ours as `x-request-id` lets one line of either side's log
 * be found from the other. Calls made outside a request (a background run, a
 * schedule, a wake) have no context: they use the run's own id when the caller
 * has one (a background task enters its run with `runWithRequestContext`),
 * else a fresh UUID.
 *
 * `gatewayFetch` is `fetch` plus that header; an id the caller already set is
 * kept. The few places that cannot call it (the OpenAI SDK takes a `fetch`,
 * the live-transcription socket takes headers) use `gatewayFetchWith` /
 * `gatewayRequestHeaders`. Gateway calls to anything else than the gateway
 * (a direct OCR endpoint, the sandbox, the document service) do not send it.
 */
import { randomUUID } from "node:crypto";
import { getRequestContext } from "#lib/server/requestContext.ts";

export const REQUEST_ID_HEADER = "x-request-id";
export const GATEWAY_REQUEST_ID_HEADER = "x-pystino-request-id";

/** The id for a call made now: the request's, else the fallback, else a fresh UUID. */
export function gatewayRequestId(fallback?: string): string {
	return getRequestContext()?.requestId ?? fallback ?? randomUUID();
}

/** The header, as an object to spread into a headers literal or a WebSocket's options. */
export function gatewayRequestHeaders(fallback?: string): Record<string, string> {
	return { [REQUEST_ID_HEADER]: gatewayRequestId(fallback) };
}

/**
 * `init` with `x-request-id` added, unless the caller already set one. A
 * `Request` input's own headers are carried over, because `init.headers`
 * replaces them rather than adding to them.
 */
export function withRequestId(
	init: RequestInit | undefined,
	fallback?: string,
	input?: RequestInfo | URL
): RequestInit {
	const own = init?.headers ?? (input instanceof Request ? input.headers : undefined);
	// A plain-object `headers` stays one (callers and specs read it as a record); a
	// Headers or a list of pairs is copied into a Headers.
	if (own === undefined || (!(own instanceof Headers) && !Array.isArray(own))) {
		const record = (own ?? {}) as Record<string, string>;
		const has = Object.keys(record).some((k) => k.toLowerCase() === REQUEST_ID_HEADER);
		return {
			...init,
			headers: has ? record : { ...record, [REQUEST_ID_HEADER]: gatewayRequestId(fallback) },
		};
	}
	const headers = new Headers(own);
	if (!headers.has(REQUEST_ID_HEADER)) headers.set(REQUEST_ID_HEADER, gatewayRequestId(fallback));
	return { ...init, headers };
}

/**
 * `fetch` (the global one, looked up at call time) with the request id. The
 * `input` may be a Request.
 */
export function gatewayFetch(input: RequestInfo | URL, init?: RequestInit): Promise<Response> {
	return gatewayFetchWith(fetch, input, init);
}

/** The same over a `fetch` of the caller's choice (the SDK's, an injected one, SvelteKit's). */
export function gatewayFetchWith(
	fetchImpl: typeof fetch,
	input: RequestInfo | URL,
	init?: RequestInit
): Promise<Response> {
	return fetchImpl(input, withRequestId(init, undefined, input));
}

/**
 * The gateway's id for the answer, as a log field: `{ pystinoRequestId }`, or
 * `{}` when the response has none. Spread it into a log line that already
 * exists for the call; it is not a reason to write a new one.
 */
export function pystinoRequestIdOf(
	response: { headers: Headers } | null | undefined
): { pystinoRequestId: string } | Record<string, never> {
	const id = response?.headers.get(GATEWAY_REQUEST_ID_HEADER);
	return id ? { pystinoRequestId: id } : {};
}
