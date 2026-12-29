import { createPairingCodeEndpoint } from "#lib/api/v3/computers.ts";
import { createPairingCode } from "#lib/server/api/v3/computers.ts";
import { apiMethodNotAllowed, apiRoute } from "#lib/server/api/v3/route.ts";

export const POST = apiRoute(createPairingCodeEndpoint, ({ locals }) => createPairingCode(locals));

export const fallback = apiMethodNotAllowed;
