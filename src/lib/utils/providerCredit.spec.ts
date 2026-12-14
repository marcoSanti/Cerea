import { describe, expect, it } from "vitest";
import { parseProviderRefusal } from "./providerCredit";

describe("parseProviderRefusal", () => {
	it.each([
		"401 AuthenticationError: Insufficient Balance.",
		"402 Payment Required",
		'402 {"error":{"message":"Insufficient Balance","type":"unknown_error"}}',
		"400 invalid_request_error: Your credit balance is too low to access the Anthropic API. Please go to Plans & Billing to upgrade or purchase credits.",
		"429 You exceeded your current quota, please check your plan and billing details. insufficient_quota",
		"403 You have run out of credits",
		"The model's provider refused the request: 401 Insufficient Balance. Check the provider's credit or key, or switch model.",
	])("reads %s as out of credit", (message) => {
		expect(parseProviderRefusal(message)).toEqual({ kind: "credit" });
	});

	it.each([
		"401 Incorrect API key provided: sk-abc.",
		"401 invalid x-api-key",
		"403 AuthenticationError: invalid api key",
	])("reads %s as a refused key, not as credit", (message) => {
		expect(parseProviderRefusal(message)).toEqual({ kind: "key" });
	});

	it.each([
		"429 Rate limit reached for requests. Please try again in 20s.",
		"429 Too many requests",
		"429 Quota exceeded. user limit of 0.5 EUR per month exceeded (current 0.6)",
		"500 Internal server error",
		"503 upstream overloaded",
		'400 unsupported Qwen4 reasoning_effort "medium"; expected xhigh, high, low, or off',
		"",
	])("leaves %s alone", (message) => {
		expect(parseProviderRefusal(message)).toBeNull();
	});

	it("leaves a missing message alone", () => {
		expect(parseProviderRefusal(undefined)).toBeNull();
	});
});
