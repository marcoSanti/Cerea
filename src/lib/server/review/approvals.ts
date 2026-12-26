/**
 * What the user allowed before, as one trusted line for the reviewer (ADR 0156). Pure.
 *
 * No command text is kept: a record holds a fingerprint of the command and its working directory, a
 * fingerprint of the same with the versions taken out, and the versions. "Similar" is narrow on
 * purpose: the same command, or the same but for versions. The line quotes only versions, so nothing
 * the agent wrote reaches the trusted part outside that alphabet. Where in doubt a number is not a
 * version: it then has to match exactly, and at worst there is no line.
 */
import { createHash } from "node:crypto";
import type { PermissionRequest } from "#lib/types/machineProtocol.ts";
import { isCommand, targetsOf, workingDir } from "./askTargets";
import { namesSecretFile } from "./static";

export const APPROVAL_COMMAND_MAX = 4000;
/** Past this many changed versions there is no line. */
const PAIRS_MAX = 6;

/** What is kept of an allowed command. */
export interface CommandPrint {
	/** Of the command, ends trimmed, and the working directory. */
	exact: string;
	/** The same with every version replaced by a placeholder. */
	shape: string;
	/** The versions, in order. */
	versions: string[];
}

export interface ApprovalRecord extends CommandPrint {
	decision: "once" | "always";
	at: Date | string;
}

const ENDING = "(?:tar|tgz|gz|xz|deb|rpm|whl|json|yaml|yml|txt)";
/**
 * Two or three dotted numbers, between delimiters. Not part of a longer number (an IP address), of
 * a word, of `.word` or `-word`, and not followed by `:` or `/digit` (a port, a network). A first
 * part of four digits or more is a date. It counts as a version only where `isNamed` says so too.
 */
const VERSION = new RegExp(
	"(?<=^|[\\s\"'=/_(:,\\[{<>;|&-])(?<!//)" +
		"v?\\d{1,3}\\.\\d{1,6}(?:\\.\\d{1,6})?(?:[-.](?:alpha|beta|rc|dev|preview)\\d{0,6})?" +
		"(?=$|[\\s\"',;)&|=\\]}<>]|/(?!\\d)|-\\d+(?![A-Za-z0-9_])" +
		`|\\.${ENDING}(?:\\.${ENDING})*(?![A-Za-z0-9_-]|\\.[A-Za-z0-9]))`,
	"g"
);
/** Before a number: a flag or key ending in version, tag or release, or `name==`. */
const NAMED =
	/(?:(?:^|\s)["']?-[\w.-]*(?:version|tag|release)(?:=|[ \t]+)|(?:^|[\s"'=,{;|&(])[\w.-]*(?:version|tag|release)=|[A-Za-z][\w.\]-]*==)["']?$/i;
/** Before a number, in the same word: a name and `-`, `_` or `:`, as in `app-1.2.3` or `redis:7.2`. */
const PACKAGED = /[A-Za-z][-_:]$/;

/** Whether what stands before a dotted number says it is a version. */
function isNamed(command: string, at: number, found: string): boolean {
	if (found.startsWith("v")) return true;
	const before = command.slice(0, at);
	if (NAMED.test(before)) return true;
	const word = /\S*$/.exec(before)?.[0] ?? "";
	return PACKAGED.test(before) && !/^["'\\({[$]*-/.test(word);
}

/** Private and loopback ranges, which shells also take short (`10.1.5`, `127.1`): addresses. */
const ADDRESS = /^(10|127|192\.168|172\.(1[6-9]|2\d|3[01])|169\.254)\./;
/** A URL's authority (also after `:/`), and any word with an `@` (`user@host`, `git@host:path`). */
const HOST_PARTS = /:\/+[^/\s]*|\S*@\S*/g;
/** With one of these words, a command is not "similar" to one with another version. */
const DELETES =
	/(?<![A-Za-z0-9])(rm|rmdir|unlink|shred|prune|drop|truncate|delete|destroy|uninstall|purge|remove|wipe)(?![A-Za-z0-9])/i;

const HOLE = "\u0000";

function split(command: string): { shape: string; versions: string[] } {
	const hosts = [...command.matchAll(HOST_PARTS)].map((m) => [m.index, m.index + m[0].length]);
	const versions: string[] = [];
	const shape = command.replace(VERSION, (found: string, at: number) => {
		if (
			!isNamed(command, at, found) ||
			ADDRESS.test(found.replace(/^v/, "")) ||
			hosts.some(([a, b]) => at < b && at + found.length > a)
		) {
			return found;
		}
		versions.push(found);
		return HOLE;
	});
	return { shape, versions };
}

const hash = (text: string, cwd: string | undefined) =>
	createHash("sha256")
		.update(JSON.stringify([text, cwd ?? null]))
		.digest("hex");

/** The fingerprint of a command run in `cwd`. Only the ends are trimmed. */
export function printOf(command: string, cwd?: string): CommandPrint | undefined {
	const text = command.trim();
	if (!text || text.includes(HOLE)) return undefined;
	const { shape, versions } = split(text);
	return { exact: hash(text, cwd), shape: hash(shape, cwd), versions };
}

/** What may be remembered of an ask that was allowed, or `undefined`. */
export function recordablePrint(request: PermissionRequest): CommandPrint | undefined {
	if (request.metadata && Object.hasOwn(request.metadata, "relay")) return undefined;
	if (!isCommand(request) || request.secretKey || request.class === "secrets") return undefined;
	const targets = targetsOf(request);
	if (namesSecretFile(targets.all)) return undefined;
	const command = targets.command?.trim();
	if (!command || command.length > APPROVAL_COMMAND_MAX) return undefined;
	return printOf(command, workingDir(request));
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
 * The line for the reviewed `command` in `cwd`, from the records of the asking session and, for a
 * sub-agent, of its root; `null` when nothing similar was allowed.
 */
export function approvalLine(
	command: string | undefined,
	cwd: string | undefined,
	records: ApprovalRecord[]
): string | null {
	const now = command ? printOf(command, cwd) : undefined;
	if (!command || !now) return null;
	const similar = records
		.map((r) => ({ ...r, at: new Date(r.at).getTime() }))
		.filter(
			(r) =>
				!Number.isNaN(r.at) && r.shape === now.shape && r.versions.length === now.versions.length
		)
		.sort((a, b) => b.at - a.at);
	const newest = similar[0];
	if (!newest) return null;
	const last = day(new Date(newest.at));
	if (newest.exact === now.exact) {
		const n = similar.filter((r) => r.exact === now.exact).length;
		return (
			`The user allowed this same command on a card ${times(n)} in this session, last on ${last}. ` +
			`${n === 1 ? "That" : "Each"} was for that one time and is not a standing permission.`
		);
	}
	if (DELETES.test(command)) return null;
	const pairs = new Map<string, { old: string; next: string }>();
	newest.versions.forEach((old, i) => {
		const next = now.versions[i];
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
