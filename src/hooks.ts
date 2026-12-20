import type { Transport } from "@sveltejs/kit/hooks";
import { publicConfigTransporter } from "#lib/utils/PublicConfig.svelte.ts";

export const transport: Transport = {
	PublicConfig: publicConfigTransporter,
};
