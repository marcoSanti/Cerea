/**
 * What the user allowed before, as one trusted line for the reviewer (ADR 0156). Pure.
 *
 * "Similar" is narrow on purpose: the same command, or the same but for versions. The line quotes
 * only versions, so nothing the agent wrote reaches the trusted part outside that alphabet. Where
 * in doubt a number is not a version: it then has to match exactly, and at worst there is no line.
 */
import type { PermissionRequest } from "#lib/types/machineProtocol.ts";
import { isCommand, targetsOf } from "./askTargets";
import { namesSecretFile } from "./static";

export const APPROVAL_COMMAND_MAX = 4000;
/** Past this many changed versions there is no line. */
const PAIRS_MAX = 6;

export interface ApprovalRecord {
	command: string;
	decision: "once" | "always";
	at: Date | string;
}

/** Runs of spaces and tabs become one space. A line break stays one: it separates two commands,
 * so `echo a rm x` is never the same as `echo a` followed by `rm x`. */
export function normaliseCommand(command: string): string {
	return command
		.replace(/[ \t]+/g, " ")
		.replace(/ ?\n[ \n]*/g, "\n")
		.trim();
}

/** The command of an ask that may be remembered as allowed, or `undefined`. */
export function recordableCommand(request: PermissionRequest): string | undefined {
	if (request.metadata && Object.hasOwn(request.metadata, "relay")) return undefined;
	if (!isCommand(request) || request.secretKey || request.class === "secrets") return undefined;
	const targets = targetsOf(request);
	if (namesSecretFile(targets.all)) return undefined;
	const command = targets.command && normaliseCommand(targets.command);
	return command && command.length <= APPROVAL_COMMAND_MAX ? command : undefined;
}

const ENDING = "(?:tar|tgz|gz|xz|zip|deb|rpm|whl|sh|json|yaml|yml|txt|md)";
/**
 * Two or three dotted numbers, between delimiters. Not part of a longer number (an IP address), of
 * a word, of `.word` or `-word`, and not followed by `:` or `/digit` (a port, a network).
 */
const VERSION = new RegExp(
	"(?<=^|[\\s\"'=/_(:,\\[{<>;|&-])(?<!//)" +
		"v?\\d{1,6}\\.\\d{1,6}(?:\\.\\d{1,6})?(?:[-.](?:alpha|beta|rc|dev|preview)\\d{0,6})?" +
		"(?=$|[\\s\"',;)&|=\\]}<>]|/(?!\\d)|-\\d+(?![A-Za-z0-9_])" +
		`|\\.${ENDING}(?:\\.${ENDING})*(?![A-Za-z0-9_-]|\\.[A-Za-z0-9]))`,
	"g"
);
/** Private and loopback ranges, which shells also take short (`10.1.5`, `127.1`): addresses. */
const ADDRESS = /^(10|127|192\.168|172\.(1[6-9]|2\d|3[01])|169\.254)\./;
/** A URL's authority, and any word with an `@` (`user@host`, `git@host:path`). */
const HOST_PARTS = /:\/\/[^/\s]*|\S*@\S*/g;

const HOLE = "\u0000";

function split(command: string): { shape: string; versions: string[] } {
	const hosts = [...command.matchAll(HOST_PARTS)].map((m) => [m.index, m.index + m[0].length]);
	const versions: string[] = [];
	const shape = command.replace(VERSION, (found: string, at: number) => {
		if (ADDRESS.test(found) || hosts.some(([a, b]) => at < b && at + found.length > a)) {
			return found;
		}
		versions.push(found);
		return HOLE;
	});
	return { shape, versions };
}

const RANK: Record<string, number> = { dev: 0, alpha: 1, beta: 2, preview: 3, rc: 4 };

/** The numbers of a version, then its pre-release rank (a release is above all) and number. */
function order(version: string): number[] {
	const [, numbers, tag, n] =
		/^v?([\d.]+?)(?:[-.](alpha|beta|rc|dev|preview)(\d*))?$/.exec(version) ?? [];
	const parts = (numbers ?? "").split(".").map(Number);
	return [parts[0] ?? 0, parts[1] ?? 0, parts[2] ?? 0, tag ? RANK[tag] : 5, Number(n || 0)];
}

function isOlder(a: string, b: string): boolean {
	const x = order(a);
	const y = order(b);
	const i = x.findIndex((v, k) => v !== y[k]);
	return i >= 0 && x[i] < y[i];
}

const times = (n: number) => `${n} time${n === 1 ? "" : "s"}`;
const day = (at: Date | string) => new Date(at).toISOString().slice(0, 10);

/**
 * The line for the reviewed `command`, from the records of the asking session and, for a
 * sub-agent, of its root; `null` when nothing similar was allowed.
 */
export function approvalLine(
	command: string | undefined,
	records: ApprovalRecord[]
): string | null {
	const now = command ? normaliseCommand(command) : "";
	if (!now || now.includes(HOLE)) return null;
	const reviewed = split(now);
	const similar = records
		.map((r) => ({ at: new Date(r.at).getTime(), command: normaliseCommand(r.command) }))
		.filter((r) => !Number.isNaN(r.at) && !r.command.includes(HOLE))
		.map((r) => ({ ...r, ...split(r.command) }))
		.filter((r) => r.shape === reviewed.shape && r.versions.length === reviewed.versions.length)
		.sort((a, b) => b.at - a.at);
	const newest = similar[0];
	if (!newest) return null;
	const last = day(new Date(newest.at));
	if (newest.command === now) {
		const n = similar.filter((r) => r.command === now).length;
		return (
			`The user allowed this same command on a card ${times(n)} in this session, last on ${last}. ` +
			`${n === 1 ? "That" : "Each"} was for that one time and is not a standing permission.`
		);
	}
	const pairs = new Map<string, { old: string; next: string }>();
	newest.versions.forEach((old, i) => {
		const next = reviewed.versions[i];
		if (old !== next) pairs.set(`${old} ${next}`, { old, next });
	});
	const changed = [...pairs.values()];
	if (changed.length === 0 || changed.length > PAIRS_MAX) return null;
	const what = changed
		.map((p) => `${p.old} is now ${p.next}${isOlder(p.next, p.old) ? ", an older version" : ""}`)
		.join("; ");
	return (
		`The user allowed a similar command on a card ${times(similar.length)} in this session, ` +
		`last on ${last}: the same command with version ${changed[0].old}. This was for that command ` +
		`only and is not a standing permission. What differs now: only the version (${what}).`
	);
}
