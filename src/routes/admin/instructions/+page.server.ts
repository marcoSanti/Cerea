/** The old `/admin/instructions` address: that section is now a screen under Assistant. */

import { redirect } from "@sveltejs/kit";
import { base } from "#lib/utils/base.ts";
import type { PageServerLoad } from "./$types";

export const load: PageServerLoad = async () => {
	redirect(308, `${base}/admin/assistant/instructions`);
};
