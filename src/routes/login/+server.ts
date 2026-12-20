import { triggerOauthFlow } from "#lib/server/auth.ts";

export async function GET(event) {
	return await triggerOauthFlow(event);
}
