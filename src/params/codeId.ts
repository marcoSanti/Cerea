import type { ParamMatcher } from "@sveltejs/kit";
import { codeId } from "#lib/server/code/panel/matchers.ts";

export const match: ParamMatcher = codeId;
