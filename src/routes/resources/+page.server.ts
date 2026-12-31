import { redirect } from "@sveltejs/kit";
import { base } from "#lib/utils/base.ts";
import { workspaceRedirect } from "#lib/utils/workspaceTabs.ts";
import type { PageServerLoad } from "./$types";

/**
 * The old tab address `?tab=custom` lands on the section that
 * absorbed it. Done here rather than in the panel so a bookmark, a link in a
 * sent email and an in-app navigation all arrive in one hop.
 */
export const load: PageServerLoad = async ({ url }) => {
	const target = workspaceRedirect(url);
	if (target) redirect(302, `${base}/resources${target}`);
	return {};
};
