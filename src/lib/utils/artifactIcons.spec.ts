import { describe, expect, it } from "vitest";
import { ARTIFACT_ICONS, artifactIcon, artifactTag, fileIcon, fileTag } from "./artifactIcons";

describe("artifactIcons", () => {
	it("gives each text artifact type its own icon, and unknown types the code one", () => {
		const types = Object.keys(ARTIFACT_ICONS) as (keyof typeof ARTIFACT_ICONS)[];
		expect(types.sort()).toEqual(
			["code", "html", "markdown", "mermaid", "react", "slides", "svg", "table"].sort()
		);
		expect(new Set(types.map((t) => artifactIcon(t))).size).toBe(types.length);
		expect(artifactIcon("something-new")).toBe(artifactIcon("code"));
		expect(artifactIcon(undefined)).toBe(artifactIcon("code"));
		// not an inherited property
		expect(artifactIcon("constructor")).toBe(artifactIcon("code"));
	});

	it("tells files apart by extension, and falls back to their kind", () => {
		const icon = (name: string, mime?: string) => fileIcon(name, mime);
		const distinct = ["a.docx", "a.xlsx", "a.csv", "a.pdf", "a.png", "a.json", "a.py", "a.bin"];
		expect(new Set(distinct.map((n) => icon(n))).size).toBe(distinct.length);
		expect(icon("A.DOCX")).toBe(icon("b.docx"));
		expect(icon("deck.pptx")).toBe(artifactIcon("slides"));
		expect(icon("photo.jpeg")).toBe(icon("x.webp"));
		expect(icon("notes.md")).toBe(artifactIcon("markdown"));
		expect(icon("noext", "text/plain")).toBe(artifactIcon("markdown"));
	});

	it("labels the types whose glyphs look alike with their extension", () => {
		expect(["a.docx", "b.PDF", "c.xlsx", "d.pptx", "e.csv", "f.md"].map(fileTag)).toEqual([
			"DOCX",
			"PDF",
			"XLSX",
			"PPTX",
			"CSV",
			"MD",
		]);
		expect(fileTag("README")).toBeUndefined();
		expect(fileTag("a.longextension")).toBeUndefined();
		expect(["html", "svg", "markdown", "table"].map(artifactTag)).toEqual([
			"HTML",
			"SVG",
			"MD",
			undefined,
		]);
	});
});
