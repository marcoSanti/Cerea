import { publicConfigTransporter } from "#lib/utils/PublicConfig.svelte.ts";
import type { Transport } from "@sveltejs/kit";

export const transport: Transport = {
	PublicConfig: publicConfigTransporter,
};
