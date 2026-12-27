import { error } from "@sveltejs/kit";
import { isAssistantTopic } from "#lib/settings/adminMenu.ts";
import type { PageLoad } from "./$types";

export const load: PageLoad = ({ params }) => {
	if (!isAssistantTopic(params.topic)) error(404, "Not found");
	return { topic: params.topic };
};
