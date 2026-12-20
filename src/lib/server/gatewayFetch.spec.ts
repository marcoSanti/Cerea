import { afterEach, describe, expect, it, vi } from "vitest";
import {
	gatewayFetch,
	gatewayFetchWith,
	gatewayRequestHeaders,
	gatewayRequestId,
	pystinoRequestIdOf,
	withRequestId,
} from "./gatewayFetch.ts";
import { runWithRequestContext } from "./requestContext.ts";

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;

describe("gatewayRequestId", () => {
	it("is the request's own id inside a request context", () => {
		runWithRequestContext(
			() => {
				expect(gatewayRequestId()).toBe("req-1");
				expect(gatewayRequestId("run-9")).toBe("req-1");
			},
			{ requestId: "req-1" }
		);
	});
	it("is the fallback outside one, else a fresh uuid each time", () => {
		expect(gatewayRequestId("run-9")).toBe("run-9");
		const a = gatewayRequestId();
		const b = gatewayRequestId();
		expect(a).toMatch(UUID);
		expect(b).not.toBe(a);
	});
	it("builds the header", () => {
		runWithRequestContext(() => expect(gatewayRequestHeaders()).toEqual({ "x-request-id": "r" }), {
			requestId: "r",
		});
	});
});

describe("withRequestId", () => {
	it("adds the header and keeps the caller's others", () => {
		const out = withRequestId({ headers: { Authorization: "Bearer t" }, method: "POST" }, "run-1");
		const h = new Headers(out.headers);
		expect(h.get("x-request-id")).toBe("run-1");
		expect(h.get("authorization")).toBe("Bearer t");
		expect(out.method).toBe("POST");
	});
	it("keeps an id the caller set", () => {
		const h = new Headers(withRequestId({ headers: { "X-Request-Id": "mine" } }, "run-1").headers);
		expect(h.get("x-request-id")).toBe("mine");
	});
	it("keeps a plain-object headers a plain object", () => {
		const out = withRequestId({ headers: { Authorization: "Bearer t" } }, "run-1");
		expect(out.headers).toEqual({ Authorization: "Bearer t", "x-request-id": "run-1" });
		expect(withRequestId(undefined, "run-1").headers).toEqual({ "x-request-id": "run-1" });
	});
	it("carries a Request input's own headers over", () => {
		const req = new Request("https://gw.test/v1/me", { headers: { authorization: "Bearer t" } });
		const h = new Headers(withRequestId(undefined, "r", req).headers);
		expect(h.get("authorization")).toBe("Bearer t");
		expect(h.get("x-request-id")).toBe("r");
	});
});

describe("gatewayFetch", () => {
	afterEach(() => vi.unstubAllGlobals());

	it("calls the global fetch, looked up at call time, with the request's id", async () => {
		const spy = vi.fn(async () => new Response("{}"));
		vi.stubGlobal("fetch", spy);
		await runWithRequestContext(
			() => gatewayFetch("https://gw.test/v1/models", { method: "GET" }),
			{
				requestId: "req-7",
			}
		);
		const [url, init] = spy.mock.calls[0] as unknown as [string, RequestInit];
		expect(url).toBe("https://gw.test/v1/models");
		expect(new Headers(init.headers).get("x-request-id")).toBe("req-7");
	});

	it("sends a fresh uuid when there is no request context", async () => {
		const spy = vi.fn(async () => new Response("{}"));
		await gatewayFetchWith(spy as unknown as typeof fetch, "https://gw.test/v1/me");
		const init = (spy.mock.calls[0] as unknown as [string, RequestInit])[1];
		expect(new Headers(init.headers).get("x-request-id")).toMatch(UUID);
	});
});

describe("pystinoRequestIdOf", () => {
	it("returns the gateway's id as a log field, or nothing", () => {
		const withId = new Response("", { headers: { "x-pystino-request-id": "pys-1" } });
		expect(pystinoRequestIdOf(withId)).toEqual({ pystinoRequestId: "pys-1" });
		expect(pystinoRequestIdOf(new Response(""))).toEqual({});
		expect(pystinoRequestIdOf(undefined)).toEqual({});
	});
});
