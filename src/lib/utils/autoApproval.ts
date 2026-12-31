/**
 * The composer's Auto step and the shield sheet's rows (ADR 0109). Auto has one policy
 * (`autoPolicy`); what changes it is whether there is an approval model for this user and this
 * computer. Allow never asks: that floor belongs to Ask and Auto.
 */
import { m } from "#lib/paraglide/messages.js";
import { autoPolicy, type ReviewAnswerer } from "#lib/types/AgentReview.ts";
import { PERMISSION_CLASSES, type PermissionClass } from "#lib/types/machineProtocolConstants.ts";

/** What happens to a class. `rules` is Secret rules (outside access only): it runs, and asks the
 * user only when a secret would leave the computer. */
export type ClassOutcome = "run" | "reviewed" | "you" | "rules";
/** Why: Auto's fixed rule, a repeated action, or there being no approval model, because the user
 * turned it off for this computer or because none is on. */
export type ClassReason = "fixed" | "loop" | "device" | "deployment";

export interface ClassRow {
	class: PermissionClass;
	outcome: ClassOutcome;
	reason: ClassReason;
}

export interface AutoSetup {
	/** The deployment's switches are on and the user has chosen an approval model. */
	reviewerAvailable: boolean;
	/** The device's owner opted out of the reviewer. */
	neverReview?: boolean;
	/** The reviewer keeps failing: what it judges comes to the user until it answers again. */
	degraded?: boolean;
	/** The user has no decision model to choose. */
	noDecisionModel?: boolean;
}

/** Whether a reviewer can answer for this machine's Auto cards. */
export function reviewerFor(setup: AutoSetup | null | undefined): boolean {
	return Boolean(setup?.reviewerAvailable && !setup.neverReview);
}

const OUTCOME: Record<ReviewAnswerer, ClassOutcome> = {
	run: "run",
	reviewer: "reviewed",
	you: "you",
	rules: "rules",
};

/** The rows for a session on Auto: one per class. */
export function classRows(setup: AutoSetup): ClassRow[] {
	const has = reviewerFor(setup);
	const policy = autoPolicy(has);
	const withModel = autoPolicy(true);
	return PERMISSION_CLASSES.map((c): ClassRow => {
		const reason: ClassReason =
			c === "loop"
				? "loop"
				: has || policy[c] === withModel[c]
					? "fixed"
					: setup.reviewerAvailable
						? "device"
						: "deployment";
		return { class: c, outcome: OUTCOME[policy[c]], reason };
	});
}

const NAMES: Record<PermissionClass, () => string> = {
	edit: m["code.auto.class.edit"],
	command: m["code.auto.class.command"],
	web: m["code.auto.class.web"],
	outside: m["code.auto.class.outside"],
	secrets: m["code.auto.class.secrets"],
	agents: m["code.auto.class.agents"],
	tools: m["code.auto.class.tools"],
	loop: m["code.auto.class.loop"],
};
export const className = (c: PermissionClass): string => NAMES[c]();

function list(items: string[]): string {
	if (items.length < 2) return items.join("");
	return `${items.slice(0, -1).join(", ")} ${m["code.auto.line.and"]()} ${items[items.length - 1]}`;
}

/** "Auto on studio-laptop: edits, web and tools run · commands and outside access are reviewed · secrets come to you" */
export function expectationLine(machineName: string, rows: ClassRow[]): string {
	const group = (o: ClassOutcome) =>
		list(rows.filter((r) => r.outcome === o).map((r) => className(r.class)));
	const parts: string[] = [];
	const push = (o: ClassOutcome, text: (classes: string) => string) => {
		const g = group(o);
		if (g) parts.push(text(g));
	};
	push("run", (classes) => m["code.auto.line.run"]({ classes }));
	push("rules", (classes) => m["code.auto.line.rules"]({ classes }));
	push("reviewed", (classes) => m["code.auto.line.reviewed"]({ classes }));
	push("you", (classes) => m["code.auto.line.you"]({ classes }));
	return `${m["code.auto.line.head_auto"]({ machine: machineName })} ${parts.join(" · ")}`;
}

export function reasonText(row: ClassRow): string {
	return {
		fixed: m["code.auto.reason.fixed"],
		loop: m["code.auto.reason.loop"],
		device: m["code.auto.reason.device"],
		deployment: m["code.auto.reason.deployment"],
	}[row.reason]();
}

export function outcomeText(row: ClassRow): string {
	return {
		run: m["code.auto.outcome.run"],
		rules: m["code.auto.outcome.rules"],
		reviewed: m["code.auto.outcome.reviewed"],
		you: m["code.auto.outcome.you"],
	}[row.outcome]();
}
