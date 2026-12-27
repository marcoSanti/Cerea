import { agentsMode } from "#lib/codeContract.ts";
import { setSessionMode } from "#lib/server/code/panel/sessions.ts";
import { codeFallback, codeRoute } from "#lib/server/code/panel/route.ts";

export const POST = codeRoute(agentsMode, async (ctx) => {
	const { modeId } = await ctx.body();
	await setSessionMode(ctx.link, ctx.params.id, modeId);
	return { ok: true, notice: null };
});

export const fallback = codeFallback;
