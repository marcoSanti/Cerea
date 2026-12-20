import { redirect } from "@sveltejs/kit";
import { base } from "#lib/utils/base.ts";
import { legacySchedulesTarget } from "#lib/utils/toolsSections.ts";
import type { RequestHandler } from "./$types";

/** `/schedules/<anything>` → `/tools/schedules`, query kept (see `../+server.ts`). */
export const GET: RequestHandler = ({ url }) => {
	redirect(308, legacySchedulesTarget(url, base));
};
