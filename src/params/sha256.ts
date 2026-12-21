import type { ParamMatcher } from "@sveltejs/kit";
import { sha256Hex } from "#lib/server/code/panel/matchers.ts";

export const match: ParamMatcher = sha256Hex;
