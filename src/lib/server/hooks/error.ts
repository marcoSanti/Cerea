import type { HandleServerError } from "@sveltejs/kit/hooks";
import { logger } from "#lib/server/logger.ts";
import { safeRequestFields } from "./safeLogFields";

type HandleServerErrorInput = Parameters<HandleServerError>[0];

export async function handleServerError({
	kind,
	error,
	event,
}: HandleServerErrorInput): Promise<Partial<App.Error>> {
	// SvelteKit 3 hands every error to this hook. An error raised with `error(...)` or a rejected
	// remote-function argument is an answer the app chose to give, not a fault: keep its defaults
	// and do not log it as one.
	if (kind === "app" || kind === "validation") return {};

	const status = kind === "framework" ? error.status : 500;

	// An unmatched route is a 404.
	if (kind === "framework" && status === 404) {
		return {
			message: `Page ${event.url.pathname} not found`,
		};
	}

	const errorId = crypto.randomUUID();

	logger.error({
		...safeRequestFields(event),
		method: event.request.method,
		message: error instanceof Error ? error.message : (error as { message?: string }).message,
		error,
		errorId,
		status,
		stack: error instanceof Error ? error.stack : undefined,
	});

	return {
		message: "An error occurred",
		errorId,
	};
}
