/** Whether a refused decision request was refused for its size. Pure. */
const CODES = new Set(["request_too_large", "context_length_exceeded", "string_above_max_length"]);
const SAYS_SO = /too (large|long)|maximum context|context length|input tokens/i;

export function isTooLarge(status: number, code?: string, message?: string): boolean {
	if (status === 413) return true;
	if (status !== 400 && status !== 422) return false;
	return (!!code && CODES.has(code)) || SAYS_SO.test(message ?? "");
}
