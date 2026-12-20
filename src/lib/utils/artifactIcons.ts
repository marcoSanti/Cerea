/**
 * The one icon per artifact type, for the inline cards, the Deliverables
 * pane and the Artifacts list, so they cannot drift. Lucide only; the caller
 * sets the size and colour (the icon carries no meaning on its own: the type
 * is always also given in words next to it).
 */
import { fileExtensionOf, fileKindOf } from "#lib/utils/filePreview.ts";
import LucideAppWindow from "~icons/lucide/app-window";
import LucideAtom from "~icons/lucide/atom";
import LucideCodeXml from "~icons/lucide/code-xml";
import LucideFile from "~icons/lucide/file";
import LucideFileBraces from "~icons/lucide/file-braces";
import LucideFilePenLine from "~icons/lucide/file-pen-line";
import LucideFileSpreadsheet from "~icons/lucide/file-spreadsheet";
import LucideFileText from "~icons/lucide/file-text";
import LucideFileType from "~icons/lucide/file-type";
import LucideImage from "~icons/lucide/image";
import LucidePenTool from "~icons/lucide/pen-tool";
import LucidePresentation from "~icons/lucide/presentation";
import LucideSheet from "~icons/lucide/sheet";
import LucideTable from "~icons/lucide/table";
import LucideWorkflow from "~icons/lucide/workflow";

type Icon = typeof LucideFile;

/** Text artifact types (what a model writes in an `<artifact>` tag). */
export const ARTIFACT_ICONS = {
	markdown: LucideFileText,
	table: LucideTable,
	slides: LucidePresentation,
	html: LucideAppWindow,
	react: LucideAtom,
	svg: LucidePenTool,
	mermaid: LucideWorkflow,
	code: LucideCodeXml,
} as const satisfies Record<string, Icon>;

export type ArtifactIconType = keyof typeof ARTIFACT_ICONS;

/** An unknown artifact type is shown as code, like the panel does. */
export function artifactIcon(type: string | undefined): Icon {
	return Object.hasOwn(ARTIFACT_ICONS, type ?? "")
		? ARTIFACT_ICONS[type as ArtifactIconType]
		: LucideCodeXml;
}

/** A produced file's icon, by its extension first and its kind after. */
export function fileIcon(name: string, mime?: string): Icon {
	switch (fileExtensionOf(name)) {
		case "docx":
		case "doc":
		case "odt":
		case "rtf":
			return LucideFilePenLine;
		case "xlsx":
		case "xls":
		case "ods":
			return LucideFileSpreadsheet;
		case "csv":
		case "tsv":
			return LucideSheet;
		case "pptx":
		case "ppt":
		case "odp":
			return LucidePresentation;
		case "pdf":
			return LucideFileType;
	}
	switch (fileKindOf(name, mime)) {
		case "image":
			return LucideImage;
		case "data":
			return LucideFileBraces;
		case "code":
			return LucideCodeXml;
		case "markdown":
		case "text":
			return LucideFileText;
		default:
			return LucideFile;
	}
}

/** Artifact types that earn a short label in the tile, where glyphs alone look alike. */
const ARTIFACT_TAGS: Partial<Record<ArtifactIconType, string>> = {
	markdown: "MD",
	html: "HTML",
	svg: "SVG",
	react: "JSX",
};

export function artifactTag(type: string | undefined): string | undefined {
	return Object.hasOwn(ARTIFACT_TAGS, type ?? "")
		? ARTIFACT_TAGS[type as ArtifactIconType]
		: undefined;
}

/** A file's short label: its extension in capitals ("DOCX", "PDF", "MD"), none when it has none or is long. */
export function fileTag(name: string): string | undefined {
	const ext = fileExtensionOf(name);
	return ext && ext.length <= 4 ? ext.toUpperCase() : undefined;
}
