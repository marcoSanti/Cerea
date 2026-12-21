import { presentedKindOfPath, PRESENTED_KINDS, type PresentedKind } from "./presentedFile.ts";

/**
 * Which shown files Cerea keeps a copy of, and how big (ADR 0150 item 3). Shared by the browser,
 * which asks for a copy only for these, and the server, which enforces the caps on the transfer
 * ticket and decides for itself: the client's word only picks among the text kinds.
 */

/** Per agent session: at most this many copies and bytes. Mirrors `execution/deliverables.ts` (a spec checks they agree). */
export const AGENT_COPY_MAX_COPIES = 200;
export const AGENT_COPY_MAX_BYTES = 250 * 1024 * 1024;

export const AGENT_COPY_TEXT_MAX = 2 * 1024 * 1024;
export const AGENT_COPY_IMAGE_MAX = 8 * 1024 * 1024;
export const AGENT_COPY_DOCUMENT_MAX = 30 * 1024 * 1024;

const TEXT_KINDS: readonly PresentedKind[] = [
	"html",
	"svg",
	"markdown",
	"csv",
	"mermaid",
	"react",
	"code",
	"slides",
];
const OFFICE_EXTENSIONS = new Set(["docx", "xlsx", "pptx"]);

export type CopyClass = "text" | "image" | "document";

function extensionOf(path: string): string {
	const name = path.split("/").pop() ?? "";
	const dot = name.lastIndexOf(".");
	return dot <= 0 ? "" : name.slice(dot + 1).toLowerCase();
}

/**
 * What kind of copy a shown file gets, or null when it stays a reference (a download from the
 * computer). The binary classes come from the path alone; `kind` only picks among the text kinds,
 * so a wrong word can only lower the cap.
 */
export function copyClassOf(path: string, kind: string): CopyClass | null {
	if (OFFICE_EXTENSIONS.has(extensionOf(path))) return "document";
	const byPath = presentedKindOfPath(path);
	if (byPath === "pdf") return "document";
	if (byPath === "image") return "image";
	return (TEXT_KINDS as readonly string[]).includes(kind) ? "text" : null;
}

export function copyCapOf(klass: CopyClass): number {
	return klass === "text"
		? AGENT_COPY_TEXT_MAX
		: klass === "image"
			? AGENT_COPY_IMAGE_MAX
			: AGENT_COPY_DOCUMENT_MAX;
}

/** A page is an html file, or an html deck: the only copies that carry their files. */
export function isPageKind(path: string, kind: string): boolean {
	const ext = extensionOf(path);
	return (kind === "html" || kind === "slides") && (ext === "html" || ext === "htm");
}

/** Whether a kind name is one the cards know. */
export function isPresentedKind(kind: unknown): kind is PresentedKind {
	return typeof kind === "string" && (PRESENTED_KINDS as readonly string[]).includes(kind);
}
