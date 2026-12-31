/**
 * The document editor (C273) in a real browser: the 48-construct round-trip fixture comes back byte
 * for byte untouched, an edit changes only the block it touches, front matter survives an edit,
 * stored pictures are shown through their reference, and the top bar answers a keyboard.
 */
import { afterEach, describe, expect, it } from "vitest";
import { cdp, userEvent } from "vitest/browser";
import { createMarkdownEditor, splitFrontMatter, type EditorLabels } from "./markdownEditor";
import cases from "./__fixtures__/documentRoundTrip.json";
import memo from "./__fixtures__/documentMemo.md?raw";

const labels: EditorLabels = {
	toolbar: "Formatting",
	more: "More formatting",
	imageUpload: "Upload a picture",
	imagePlaceholder: "Paste a link, or upload a picture",
	imageCaption: "Add a caption",
	placeholder: "Write here",
	paragraph: "Paragraph",
	heading: (level) => `Heading ${level}`,
	text: "Text",
	quote: "Quote",
	divider: "Divider",
	lists: "Lists",
	bulletList: "Bulleted list",
	orderedList: "Numbered list",
	taskList: "Checklist",
	advanced: "Insert",
	codeBlock: "Code block",
	table: "Table",
	image: "Image",
	inlineEquation: "Inline equation",
	equationBlock: "Equation block",
	bold: "Bold",
	italic: "Italic",
	strikethrough: "Strikethrough",
	code: "Code",
	link: "Link",
	linkConfirm: "Apply",
	linkPlaceholder: "Paste a link",
	preview: "Preview",
	previewHide: "Hide",
	previewEdit: "Edit",
	diagramDrawing: "Drawing the diagram…",
	diagramError: (reason) => `This diagram could not be drawn: ${reason}`,
	diagramErrorGeneric: "This diagram could not be drawn.",
};

const roots: HTMLElement[] = [];
function mount() {
	const root = document.createElement("div");
	root.style.width = "800px";
	document.body.appendChild(root);
	roots.push(root);
	return root;
}
afterEach(() => {
	for (const root of roots.splice(0)) root.remove();
});

/** Types `text` right after `needle` with real key events (click there, End is not needed: the click lands at its end). */
async function typeAfter(root: HTMLElement, needle: string, text: string) {
	const pm = root.querySelector(".ProseMirror") as HTMLElement;
	const walker = document.createTreeWalker(pm, NodeFilter.SHOW_TEXT);
	for (let node = walker.nextNode(); node; node = walker.nextNode()) {
		const at = node.textContent?.indexOf(needle) ?? -1;
		if (at < 0) continue;
		const range = document.createRange();
		range.setStart(node, at + needle.length);
		range.collapse(true);
		const box = range.getBoundingClientRect();
		await userEvent.click(
			root.querySelector(".ProseMirror") as HTMLElement,
			{
				position: {
					x:
						box.left -
						(root.querySelector(".ProseMirror") as HTMLElement).getBoundingClientRect().left,
					y:
						box.top +
						box.height / 2 -
						(root.querySelector(".ProseMirror") as HTMLElement).getBoundingClientRect().top,
				},
			} as never
		);
		await userEvent.keyboard(text);
		return;
	}
	throw new Error(`"${needle}" not found`);
}

describe("round trip", () => {
	it("hands back every one of the 48 constructs untouched, byte for byte", async () => {
		const different: string[] = [];
		for (const [name, markdown] of Object.entries(cases as Record<string, string>)) {
			const root = mount();
			const editor = await createMarkdownEditor(root, markdown, labels);
			if (editor.getMarkdown() !== markdown) different.push(name);
			await editor.destroy();
		}
		expect(different).toEqual([]);
		expect(Object.keys(cases)).toHaveLength(48);
	}, 120_000);

	it("a memo with everything comes back untouched, and an edit changes only its block", async () => {
		const root = mount();
		const editor = await createMarkdownEditor(root, memo, labels);
		expect(editor.getMarkdown()).toBe(memo);
		const seen: string[] = [];
		editor.onChange((md) => seen.push(md));
		const word = /^- (\S.*)$/m.exec(memo)?.[1] ?? "";
		await typeAfter(root, word.slice(0, 6), "XYZ");
		const after = editor.getMarkdown();
		expect(after).not.toBe(memo);
		await expect.poll(() => seen.length).toBeGreaterThan(0);
		const before = memo.split("\n");
		const changed = after.split("\n").filter((line, i) => line !== before[i]);
		expect(changed).toHaveLength(1);
		expect(changed[0]).toContain("XYZ");
		await editor.destroy();
	});
});

describe("deck columns", () => {
	// A Markdown deck with a two-column slide (`|||`, columns.ts): the editor keeps it as written
	const deck = [
		"---\ntitle: Review\n---",
		"# Review\n\nWhere we are",
		"---",
		"## Before and after",
		"### Before\n\n- Reports took a day\n- Every team had its own copy",
		"|||",
		"### After\n\n- Reports take minutes\n- One shared source",
		"Note: two columns",
		"---",
		"## Next\n\n- done\n",
	];
	const text = `${deck[0]}\n${deck[1]}\n\n${deck[2]}\n\n${deck[3]}\n\n${deck[4]}\n\n${deck[5]}\n\n${deck[6]}\n\n${deck[7]}\n\n${deck[8]}\n\n${deck[9]}`;

	it("comes back byte for byte, and an edit in a column changes only its line", async () => {
		const { front, body } = splitFrontMatter(text);
		const root = mount();
		const editor = await createMarkdownEditor(root, body, labels);
		expect(front + editor.getMarkdown()).toBe(text);
		await typeAfter(root, "Reports take", " XYZ");
		const changed = (front + editor.getMarkdown())
			.split("\n")
			.filter((line, i) => line !== text.split("\n")[i]);
		expect(changed).toHaveLength(1);
		expect(changed[0]).toContain("XYZ");
		expect(editor.getMarkdown()).toContain("\n|||\n");
		await editor.destroy();
	});
});

describe("single newlines", () => {
	const header =
		"# Memo\n\n**To:** Team\n**From:** Alex\nDate: 8 Dec\nSubject: Move\n\nBody text.\n";
	it("are kept as written, untouched and after an edit, and drawn as line breaks", async () => {
		const root = mount();
		const editor = await createMarkdownEditor(root, header, labels);
		expect(editor.getMarkdown()).toBe(header);
		// Each newline is a break of its own in the document, not a space inside one line.
		expect(
			root.querySelectorAll('.ProseMirror span[data-type="hardbreak"][data-is-inline="true"]')
		).toHaveLength(3);
		await typeAfter(root, "Date: 8 Dec", "X");
		expect(editor.getMarkdown()).toBe(header.replace("8 Dec", "8 DecX"));
		await editor.destroy();
	});
});

describe("front matter", () => {
	const front = "---\ntitle: Plan\ntags: [a, b]\n---\n";
	it("is split off and put back in front", () => {
		expect(splitFrontMatter(`${front}# Hello\n`)).toEqual({ front, body: "# Hello\n" });
		expect(splitFrontMatter("# Hello\n\n---\n\nx")).toEqual({
			front: "",
			body: "# Hello\n\n---\n\nx",
		});
		expect(splitFrontMatter("---\nno end\n")).toEqual({ front: "", body: "---\nno end\n" });
	});

	it("a document with front matter keeps it when its body is edited", async () => {
		const root = mount();
		const source = `${front}# Hello\n\nSome words here.\n`;
		const editor = await createMarkdownEditor(root, source, labels);
		expect(editor.getMarkdown()).toBe(source);
		// The block is not shown as a rule and a heading.
		expect(root.querySelector(".ProseMirror")?.textContent).not.toContain("title: Plan");
		await typeAfter(root, "Some words", " more");
		expect(editor.getMarkdown()).toBe(`${front}# Hello\n\nSome words more here.\n`);
		await editor.destroy();
	});
});

describe("pictures", () => {
	const sha = "a".repeat(64);
	it("a stored picture is shown through its reference and stays a reference", async () => {
		const root = mount();
		const source = `Before\n\n![a chart](cerea-file:${sha})\n\nAfter\n`;
		const editor = await createMarkdownEditor(root, source, labels, {
			uploadImage: async () => `cerea-file:${"b".repeat(64)}`,
			showImage: (ref) => ref.replace("cerea-file:", "/chat/conversation/c1/output/"),
		});
		await expect
			.poll(() => root.querySelector("img")?.getAttribute("src"))
			.toBe(`/chat/conversation/c1/output/${sha}`);
		expect(editor.getMarkdown()).toContain(`(cerea-file:${sha})`);
		expect(editor.getMarkdown()).not.toContain("data:");
		await editor.destroy();
	});
});

describe("keyboard and names", () => {
	it("names the toolbar and every button, and Enter on a button acts", async () => {
		const root = mount();
		const editor = await createMarkdownEditor(root, "Make this bold\n", labels);
		const bar = root.querySelector(".milkdown-top-bar") as HTMLElement;
		await expect.poll(() => bar.getAttribute("role")).toBe("toolbar");
		expect(bar.getAttribute("aria-label")).toBe("Formatting");
		const buttons = [...bar.querySelectorAll<HTMLElement>(".top-bar-item")];
		expect(buttons.map((b) => b.getAttribute("aria-label"))).toEqual([
			"Bold",
			"Italic",
			"Strikethrough",
			"Code",
			"Bulleted list",
			"Numbered list",
			"Checklist",
			"Link",
			"Image",
			"Table",
			"Code block",
			"Inline equation",
			"Quote",
			"Divider",
		]);
		// Select the line, move to the Bold button with the keyboard, press Enter.
		const pm = root.querySelector(".ProseMirror") as HTMLElement;
		await userEvent.click(pm);
		await userEvent.keyboard("{Control>}a{/Control}");
		buttons[0].focus();
		expect(document.activeElement).toBe(buttons[0]);
		await userEvent.keyboard("{Enter}");
		await expect.poll(() => editor.getMarkdown()).toBe("**Make this bold**\n");
		expect(buttons[0].getAttribute("aria-pressed")).toBe("true");
		// Space does the same: it turns Bold off again.
		buttons[0].focus();
		await userEvent.keyboard(" ");
		await expect.poll(() => editor.getMarkdown()).toBe("Make this bold\n");
		await editor.destroy();
	});

	it("the heading list opens with Enter, picks with Enter and closes with Escape", async () => {
		const root = mount();
		const editor = await createMarkdownEditor(root, "A line\n", labels);
		const open = root.querySelector(".top-bar-heading-button") as HTMLElement;
		(root.querySelector(".ProseMirror") as HTMLElement).focus();
		open.focus();
		await userEvent.keyboard("{Enter}");
		await expect.poll(() => root.querySelector(".top-bar-heading-dropdown")).not.toBeNull();
		expect(open.getAttribute("aria-expanded")).toBe("true");
		await userEvent.keyboard("{Escape}");
		await expect.poll(() => root.querySelector(".top-bar-heading-dropdown")).toBeNull();
		await userEvent.keyboard("{Enter}");
		const options = [...root.querySelectorAll<HTMLElement>(".top-bar-heading-option")];
		const h2 = options.find((o) => o.textContent === "Heading 2");
		expect(h2).toBeDefined();
		h2?.focus();
		await userEvent.keyboard("{Enter}");
		await expect.poll(() => editor.getMarkdown()).toBe("## A line\n");
		await editor.destroy();
	});
});

describe("equations", () => {
	const topButton = (root: HTMLElement, name: string) =>
		[...root.querySelectorAll<HTMLElement>(".milkdown-top-bar .top-bar-item")].find(
			(b) => b.getAttribute("aria-label") === name
		) as HTMLElement;
	/** Selects `word` in the text with the mouse and the keyboard (a real selection). */
	async function select(root: HTMLElement, word: string) {
		const pm = root.querySelector(".ProseMirror") as HTMLElement;
		const walker = document.createTreeWalker(pm, NodeFilter.SHOW_TEXT);
		for (let node = walker.nextNode(); node; node = walker.nextNode()) {
			const at = node.textContent?.indexOf(word) ?? -1;
			if (at < 0) continue;
			const range = document.createRange();
			range.setStart(node, at);
			range.setEnd(node, at + word.length);
			pm.focus();
			const sel = window.getSelection() as Selection;
			sel.removeAllRanges();
			sel.addRange(range);
			document.dispatchEvent(new Event("selectionchange"));
			return;
		}
		throw new Error(`"${word}" not found`);
	}

	it("the top bar's Σ is the inline equation, and it starts an empty one", async () => {
		const root = mount();
		const editor = await createMarkdownEditor(root, "Energy is here.\n", labels);
		await typeAfter(root, "Energy", "{ArrowRight}");
		const sigma = topButton(root, "Inline equation");
		expect(sigma).toBeDefined();
		expect(topButton(root, "Math")).toBeUndefined();
		sigma.dispatchEvent(new PointerEvent("pointerdown", { bubbles: true, cancelable: true }));
		await expect
			.poll(() => root.querySelectorAll('.ProseMirror span[data-type="math_inline"]').length)
			.toBe(1);
		// The prose around it is untouched, and an empty formula writes nothing.
		expect(editor.getMarkdown()).toBe("Energy is here.\n");
		await editor.destroy();
	});

	it("the selection toolbar's Σ never turns ordinary words into math", async () => {
		const root = mount();
		const editor = await createMarkdownEditor(root, "Use clear headings today.\n", labels);
		await select(root, "headings");
		const bar = root.querySelector<HTMLElement>(".milkdown-toolbar") as HTMLElement;
		await expect.poll(() => bar.dataset.show).toBe("true");
		const item = [...bar.querySelectorAll<HTMLElement>(".toolbar-item")].find((b) =>
			(b.getAttribute("aria-label") ?? b.title ?? "").includes("Inline equation")
		);
		expect(item).toBeDefined();
		item?.dispatchEvent(new PointerEvent("pointerdown", { bubbles: true, cancelable: true }));
		await expect
			.poll(() => root.querySelectorAll('.ProseMirror span[data-type="math_inline"]').length)
			.toBe(1);
		// The words are still words; the new (empty) formula sits after them.
		expect(root.querySelector(".ProseMirror")?.textContent).toContain("Use clear headings");
		expect(editor.getMarkdown()).toBe("Use clear headings today.\n");
		await editor.destroy();
	});

	it("text that already reads as LaTeX becomes the formula", async () => {
		const root = mount();
		const editor = await createMarkdownEditor(root, "Euler gave e^{i\\pi} here.\n", labels);
		await select(root, "e^{i\\pi}");
		const bar = root.querySelector<HTMLElement>(".milkdown-toolbar") as HTMLElement;
		await expect.poll(() => bar.dataset.show).toBe("true");
		const item = [...bar.querySelectorAll<HTMLElement>(".toolbar-item")].find((b) =>
			(b.getAttribute("aria-label") ?? b.title ?? "").includes("Inline equation")
		);
		item?.dispatchEvent(new PointerEvent("pointerdown", { bubbles: true, cancelable: true }));
		await expect.poll(() => editor.getMarkdown()).toBe("Euler gave $e^{i\\pi}$ here.\n");
		await editor.destroy();
	});

	it("an equation on its own line is a code block in LaTeX, written as $$ and drawn", async () => {
		const root = mount();
		const editor = await createMarkdownEditor(
			root,
			"Before\n\n```\nx^2 + y^2 = z^2\n```\n",
			labels
		);
		// The block's language list offers LaTeX.
		await expect.poll(() => root.querySelector(".language-button")).not.toBeNull();
		root.querySelector<HTMLElement>(".milkdown-code-block .language-button")?.click();
		await expect
			.poll(() =>
				[...root.querySelectorAll(".milkdown-code-block .language-list-item")].map((li) =>
					li.textContent?.trim()
				)
			)
			.toContain("LaTeX");
		const option = [...root.querySelectorAll<HTMLElement>(".language-list-item")].find(
			(li) => li.textContent?.trim() === "LaTeX"
		);
		option?.click();
		await expect.poll(() => editor.getMarkdown()).toBe("Before\n\n$$\nx^2 + y^2 = z^2\n$$\n");
		await expect.poll(() => root.querySelectorAll(".katex").length).toBeGreaterThan(0);
		await editor.destroy();
	});
});

describe("mermaid diagrams", () => {
	const flow = "```mermaid\ngraph TD\n  A[Start] --> B[Finish]\n```\n";
	const source = `Before\n\n${flow}\nAfter\n`;

	it("shows the diagram under the source, which stays the document's text", async () => {
		const root = mount();
		const editor = await createMarkdownEditor(root, source, labels);
		await expect.poll(() => root.querySelector(".preview svg"), { timeout: 20_000 }).not.toBeNull();
		expect(root.querySelector(".preview")?.textContent).toContain("Start");
		expect(root.querySelector(".preview-label")?.textContent).toBe("Preview");
		expect(editor.getMarkdown()).toBe(source);
		await editor.destroy();
	}, 40_000);

	it("draws the diagram again after the source is edited, and the text follows the edit", async () => {
		const root = mount();
		const editor = await createMarkdownEditor(root, source, labels);
		await expect.poll(() => root.querySelector(".preview svg"), { timeout: 20_000 }).not.toBeNull();
		await typeAfter(root, "B[Finish", "ed");
		await expect
			.poll(() => root.querySelector(".preview")?.textContent, { timeout: 20_000 })
			.toContain("Finished");
		expect(editor.getMarkdown()).toContain("B[Finished]");
		await editor.destroy();
	}, 60_000);

	it("says so, with a short reason, when the source does not parse, and keeps the source", async () => {
		const root = mount();
		const bad = "```mermaid\ngraph TD\n  A --> \n  B -->> ((\n```\n";
		const editor = await createMarkdownEditor(root, bad, labels);
		await expect
			.poll(() => root.querySelector(".preview .diagram-error")?.textContent, { timeout: 20_000 })
			.toContain("This diagram could not be drawn");
		expect(editor.getMarkdown()).toBe(bad);
		await editor.destroy();
	}, 40_000);

	it("leaves other code blocks without a preview, and formulas keep theirs", async () => {
		const root = mount();
		const editor = await createMarkdownEditor(
			root,
			"```js\nconst a = 1;\n```\n\n$$\nx^2\n$$\n",
			labels
		);
		await expect.poll(() => root.querySelectorAll(".katex").length).toBeGreaterThan(0);
		expect(root.querySelectorAll(".preview svg:not(.katex svg)").length).toBe(0);
		await editor.destroy();
	});

	it("keeps undo working: undoing the edit restores the source and the diagram", async () => {
		const root = mount();
		const editor = await createMarkdownEditor(root, source, labels);
		await expect.poll(() => root.querySelector(".preview svg"), { timeout: 20_000 }).not.toBeNull();
		// One character: undo groups keystrokes only while they are under 500 ms apart, so two of
		// them are two steps on a slow runner.
		await typeAfter(root, "B[Finish", "e");
		expect(editor.getMarkdown()).toContain("B[Finishe]");
		await userEvent.keyboard("{Control>}z{/Control}");
		await expect.poll(() => editor.getMarkdown(), { timeout: 5000 }).toBe(source);
		await editor.destroy();
	}, 60_000);
});

describe("pictures added by hand", () => {
	// A picture reaches the document only once its upload ends: these hold the upload back and do
	// what a user does in the meantime.
	const ref = (n: number) => `cerea-file:${String(n).repeat(64)}`;
	const image = (n: number) => `![${n}](${ref(n)})`;
	const PIXEL =
		"data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==";

	async function editorWith(markdown: string) {
		const root = mount();
		const pending: { resolve: (reference: string) => void; reject: (err: Error) => void }[] = [];
		const problems: string[] = [];
		const editor = await createMarkdownEditor(root, markdown, labels, {
			uploadImage: () =>
				new Promise<string>((resolve, reject) => pending.push({ resolve, reject })),
			showImage: () => PIXEL,
			onImageProblem: (problem) => problems.push(problem),
		});
		const pm = root.querySelector(".ProseMirror") as HTMLElement;
		return { root, pm, editor, pending, problems };
	}
	type Opened = Awaited<ReturnType<typeof editorWith>>;

	const picturesData = (count: number, type = "image/png") => {
		const data = new DataTransfer();
		for (let i = 1; i <= count; i++) data.items.add(new File(["x"], `${i}.png`, { type }));
		return data;
	};
	const paste = (count = 1, type?: string) =>
		document.activeElement?.dispatchEvent(
			new ClipboardEvent("paste", {
				clipboardData: picturesData(count, type),
				bubbles: true,
				cancelable: true,
			})
		);
	/** Lets the uploads end, one after the other (a paste's next upload starts after the last). */
	async function arrive({ pending, editor }: Opened, count = 1) {
		for (let n = 1; n <= count; n++) {
			await expect.poll(() => pending.length).toBeGreaterThanOrEqual(n);
			pending[n - 1].resolve(ref(n));
			await expect.poll(() => editor.getMarkdown()).toContain(ref(n));
		}
		return editor.getMarkdown();
	}
	const end = (root: HTMLElement, needle: string) => typeAfter(root, needle, "{End}");

	it("keeps a word selected while the picture was on its way", async () => {
		const opened = await editorWith("First line.\n\nSecond words here.\n");
		const { root, editor } = opened;
		await end(root, "First line.");
		paste();
		await userEvent.dblClick(root.querySelectorAll(".ProseMirror p")[1]);
		expect(window.getSelection()?.toString()).not.toBe("");
		expect(await arrive(opened)).toBe(`First line.\n\n${image(1)}\n\nSecond words here.\n`);
		await editor.destroy();
	});

	it("keeps everything when all was selected meanwhile", async () => {
		const opened = await editorWith("First line.\n\nLast.\n");
		const { root, editor } = opened;
		await end(root, "First line.");
		paste();
		await userEvent.keyboard("{Control>}a{/Control}");
		expect(await arrive(opened)).toBe(`First line.\n\n${image(1)}\n\nLast.\n`);
		await editor.destroy();
	});

	it("keeps a formula being edited, what was typed in it and the keys", async () => {
		const opened = await editorWith("First line.\n\nSum $a$ here.\n");
		const { root, editor } = opened;
		await end(root, "First line.");
		paste();
		await userEvent.click(root.querySelector("[data-type=math_inline]") as HTMLElement);
		const formula = ".milkdown-latex-inline-edit .ProseMirror";
		await expect.poll(() => root.querySelector(formula)).not.toBeNull();
		await userEvent.click(root.querySelector(formula) as HTMLElement);
		await userEvent.keyboard("{End}+b");
		await arrive(opened);
		await expect.poll(() => document.activeElement?.closest(formula)).toBeTruthy();
		await userEvent.keyboard("+c");
		// The formula is taken into the document when its editor is left.
		await userEvent.keyboard("{Enter}");
		await expect
			.poll(() => editor.getMarkdown())
			.toBe(`First line.\n\n${image(1)}\n\nSum $a+b+c$ here.\n`);
		await editor.destroy();
	});

	/** Selects the last `count` characters of the line that ends in `needle`, with the keyboard. */
	const selectTail = async (root: HTMLElement, needle: string, count: number) => {
		await end(root, needle);
		await userEvent.keyboard(`{Shift>}{ArrowLeft>${count}}{/Shift}`);
		expect(window.getSelection()?.toString()).toBe(needle.slice(-count));
	};
	/** Both pastes' uploads have started; ends them in the order given (0 is the first paste's). */
	async function arriveInOrder({ pending, editor }: Opened, order: number[]) {
		await expect.poll(() => pending.length).toBe(order.length);
		for (const i of order) {
			pending[i].resolve(ref(i + 1));
			await expect.poll(() => editor.getMarkdown()).toContain(ref(i + 1));
		}
		return editor.getMarkdown();
	}
	const caret = () => window.getSelection();

	it("replaces what was selected only when the picture arrives", async () => {
		const opened = await editorWith("Take this word\n");
		const { root, editor, pending } = opened;
		await selectTail(root, "Take this word", 5);
		paste();
		await expect.poll(() => pending.length).toBe(1);
		// Still all there for whoever reads the document now, with the caret behind the selection.
		expect(editor.getMarkdown()).toBe("Take this word\n");
		expect(caret()?.isCollapsed).toBe(true);
		expect(await arrive(opened)).toMatch(/^Take this ?\n\n!\[1\]\([^)]*\)\n$/);
		await editor.destroy();
	});

	it("keeps the selected words when the upload fails", async () => {
		const opened = await editorWith("Take this word\n");
		const { root, editor, pending, problems } = opened;
		await selectTail(root, "Take this word", 5);
		paste();
		await expect.poll(() => pending.length).toBe(1);
		pending[0].reject(new Error("offline"));
		await expect.poll(() => problems).toEqual(["failed"]);
		expect(editor.getMarkdown()).toBe("Take this word\n");
		await editor.destroy();
	});

	it("keeps everything selected when the upload fails, and replaces it when it works", async () => {
		const text = "# Title\n\nFirst line.\n\n- one\n- two\n";
		for (const works of [false, true]) {
			const opened = await editorWith(text);
			const { pm, editor, pending, problems } = opened;
			await userEvent.click(pm);
			await userEvent.keyboard("{Control>}a{/Control}");
			paste();
			await expect.poll(() => pending.length).toBe(1);
			expect(editor.getMarkdown()).toBe(text);
			if (works) {
				expect(await arrive(opened)).toBe(`${image(1)}\n`);
			} else {
				pending[0].reject(new Error("offline"));
				await expect.poll(() => problems).toEqual(["failed"]);
				expect(editor.getMarkdown()).toBe(text);
			}
			await editor.destroy();
		}
	});

	it("replaces the selection with the first picture that arrives, after one that failed", async () => {
		const opened = await editorWith("Take this word\n");
		const { root, editor, pending } = opened;
		await selectTail(root, "Take this word", 5);
		paste(2);
		await expect.poll(() => pending.length).toBe(1);
		pending[0].reject(new Error("offline"));
		await expect.poll(() => pending.length).toBe(2);
		pending[1].resolve(ref(2));
		await expect.poll(() => editor.getMarkdown()).toContain(ref(2));
		expect(editor.getMarkdown()).not.toContain("word");
		await editor.destroy();
	});

	it("replaces the selection and keeps what was typed after it meanwhile", async () => {
		const opened = await editorWith("Take this word\n");
		const { root, editor } = opened;
		await selectTail(root, "Take this word", 5);
		paste();
		await userEvent.keyboard(" now");
		const after = await arrive(opened);
		expect(after).not.toContain("word");
		expect(after).toMatch(/^Take this ?\n\n!\[1\]\([^)]*\)\n\n(&#x20;| )?now\n$/);
		await editor.destroy();
	});

	it("deletes nothing once the user has typed inside what was selected", async () => {
		const opened = await editorWith("Take this word\n");
		const { root, editor } = opened;
		await selectTail(root, "Take this word", 5);
		paste();
		await userEvent.keyboard("{ArrowLeft}{ArrowLeft}XY");
		expect(await arrive(opened)).toContain("Take this woXYrd");
		await editor.destroy();
	});

	it("deletes nothing once the user has selected again inside what was selected", async () => {
		const opened = await editorWith("Take this word\n");
		const { root, editor } = opened;
		await selectTail(root, "Take this word", 9);
		paste();
		await userEvent.keyboard("{Shift>}{ArrowLeft>2}{/Shift}");
		expect(await arrive(opened)).toBe(`Take this word\n\n${image(1)}\n`);
		await editor.destroy();
	});

	for (const [where, markdown, move, expected] of [
		["the start", "Text.\n", "{ArrowLeft>5}", (a: string, b: string) => `${a}\n\n${b}\n\nText.\n`],
		["the end", "Text.\n", "{End}", (a: string, b: string) => `Text.\n\n${a}\n\n${b}\n`],
		[
			"the middle",
			"Text.\n",
			"{ArrowLeft>3}",
			(a: string, b: string) => `Te\n\n${a}\n\n${b}\n\nxt.\n`,
		],
	] as const) {
		for (const order of [
			[0, 1],
			[1, 0],
		]) {
			it(`keeps two pastes at ${where} of a paragraph in order (upload ${order[0] + 1} ends first)`, async () => {
				const opened = await editorWith(markdown);
				const { root, editor } = opened;
				await typeAfter(root, "Text.", move);
				// The editor learns of a moved caret a moment after the key.
				await new Promise((resolve) => setTimeout(resolve, 50));
				paste();
				paste();
				expect(await arriveInOrder(opened, order)).toBe(
					expected(`![1](${ref(1)})`, `![1](${ref(2)})`)
				);
				await editor.destroy();
			});
		}
	}

	/** Selects everything, then pastes `count` times. */
	const pasteOverAll = async (pm: HTMLElement, count: number) => {
		await userEvent.click(pm);
		await userEvent.keyboard("{Control>}a{/Control}");
		for (let i = 0; i < count; i++) paste();
	};

	for (const [what, text] of [
		["paragraphs", "First line.\n\nLast.\n"],
		["a list at the end", "First line.\n\n- one\n- two\n"],
	]) {
		for (const order of [
			[0, 1],
			[1, 0],
		]) {
			it(`keeps two pastes over ${what}, all selected, in order (upload ${order[0] + 1} ends first)`, async () => {
				const opened = await editorWith(text);
				const { pm, editor } = opened;
				await pasteOverAll(pm, 2);
				const after = await arriveInOrder(opened, order);
				expect(after).not.toMatch(/First|Last|one|two/);
				expect(after.indexOf(ref(1))).toBeLessThan(after.indexOf(ref(2)));
				if (what === "paragraphs") expect(after).toBe(`${image(1)}\n\n![1](${ref(2)})\n`);
				await editor.destroy();
			});
		}
	}

	it("replaces everything and keeps what was typed after the paste", async () => {
		for (const [typed, kept] of [
			["x", "x"],
			["{Enter}new words", "new words"],
			["ab{Backspace}c", "ac"],
		]) {
			const opened = await editorWith("First line.\n\nLast.\n");
			const { pm, editor } = opened;
			await pasteOverAll(pm, 1);
			await userEvent.keyboard(typed);
			const after = await arrive(opened);
			expect(after).not.toMatch(/First|Last/);
			expect(after).toMatch(new RegExp(`^!\\[1\\]\\([^)]*\\)\\n\\n(<br />\\n\\n)?${kept}\\n$`));
			await editor.destroy();
		}
	});

	it("puts the picture in place of selected list items, not behind the list", async () => {
		const opened = await editorWith("- zero\n- one\n- two\n\n  sub\n- three\n\nEnd\n");
		const { root, editor } = opened;
		await typeAfter(root, "one", "{Home}");
		await userEvent.keyboard("{Shift>}{ArrowDown}{End}{/Shift}");
		expect(window.getSelection()?.toString().replace(/\s+/g, " ")).toBe("one two");
		paste();
		const after = await arrive(opened);
		expect(after).not.toMatch(/one|two/);
		expect(after.indexOf("zero")).toBeLessThan(after.indexOf(ref(1)));
		expect(after.indexOf(ref(1))).toBeLessThan(after.indexOf("three"));
		await editor.destroy();
	});

	it("is undone by itself, without what was typed just before", async () => {
		const opened = await editorWith("Text.\n");
		const { root, editor, pending } = opened;
		await end(root, "Text.");
		paste();
		await expect.poll(() => pending.length).toBe(1);
		await userEvent.keyboard("!"); // right where the picture will split the line
		await arrive(opened);
		await userEvent.keyboard("{Control>}z{/Control}");
		expect(editor.getMarkdown()).toBe("Text.!\n");
		await editor.destroy();
	});

	const input = () =>
		cdp() as unknown as { send(method: string, params: object): Promise<unknown> };
	const compose = (text: string) =>
		input().send("Input.imeSetComposition", {
			text,
			selectionStart: text.length,
			selectionEnd: text.length,
		});

	/** Opens the formula of `Sum $a$ here.` with the caret in its own editor. */
	const openFormula = async (root: HTMLElement) => {
		await userEvent.click(root.querySelector("[data-type=math_inline]") as HTMLElement);
		const formula = ".milkdown-latex-inline-edit .ProseMirror";
		await expect.poll(() => root.querySelector(formula)).not.toBeNull();
		await userEvent.click(root.querySelector(formula) as HTMLElement);
		await userEvent.keyboard("{End}");
	};

	it("waits for an input method in an open formula", async () => {
		const opened = await editorWith("First line.\n\nSum $a$ here.\n");
		const { root, editor, pending } = opened;
		await end(root, "First line.");
		paste();
		await expect.poll(() => pending.length).toBe(1);
		await openFormula(root);
		await compose("ni");
		pending[0].resolve(ref(1));
		await new Promise((resolve) => setTimeout(resolve, 200));
		expect(editor.getMarkdown()).not.toContain(ref(1));
		await input().send("Input.insertText", { text: "nihao" });
		await expect.poll(() => editor.getMarkdown()).toContain(ref(1));
		await userEvent.keyboard("{Enter}");
		await expect.poll(() => editor.getMarkdown()).toContain("$anihao$");
		await editor.destroy();
	});

	it("does not wait for an input method once the document is read-only", async () => {
		const opened = await editorWith("Text.\n");
		const { root, editor, pending } = opened;
		await end(root, "Text.");
		paste();
		await expect.poll(() => pending.length).toBe(1);
		await compose("ni");
		editor.setReadonly(true);
		pending[0].resolve(ref(1));
		await expect.poll(() => editor.getMarkdown()).toContain(ref(1));
		await editor.destroy();
	});

	it("waits for an input method to finish its word", async () => {
		const opened = await editorWith("Text.\n");
		const { root, editor, pending } = opened;
		await end(root, "Text.");
		paste();
		await expect.poll(() => pending.length).toBe(1);
		const ime = cdp() as unknown as {
			send(method: string, params: object): Promise<unknown>;
		};
		const compose = (text: string) =>
			ime.send("Input.imeSetComposition", {
				text,
				selectionStart: text.length,
				selectionEnd: text.length,
			});
		await compose("ni");
		pending[0].resolve(ref(1));
		await new Promise((resolve) => setTimeout(resolve, 200));
		expect(editor.getMarkdown()).not.toContain(ref(1));
		await compose("nih");
		await ime.send("Input.insertText", { text: "nihao" });
		await expect.poll(() => editor.getMarkdown()).toContain(ref(1));
		const after = editor.getMarkdown();
		expect(after.match(/ni/g)).toHaveLength(1);
		expect(after).toContain("nihao");
		await editor.destroy();
	});

	for (const [what, block] of [
		["a heading", "## Next\n"],
		["a code block", "```js\nconst a = 1;\n```\n"],
	]) {
		it(`does not type into ${what} behind the picture`, async () => {
			const opened = await editorWith(`Text.\n\n${block}`);
			const { root, editor } = opened;
			// Not `typeAfter`: a code block's editor is in the way of its click on the whole text.
			await userEvent.click(root.querySelector(".ProseMirror p") as HTMLElement);
			await userEvent.keyboard("{End}");
			paste();
			await arrive(opened);
			await userEvent.keyboard("x");
			expect(editor.getMarkdown()).toBe(`Text.\n\n${image(1)}\n\nx\n\n${block}`);
			await editor.destroy();
		});
	}

	it("puts the picture before a line the user emptied meanwhile", async () => {
		const opened = await editorWith("Above.\n\nab\n\nBelow.\n");
		const { root, editor } = opened;
		await end(root, "ab");
		paste();
		await userEvent.keyboard("{Backspace}{Backspace}");
		await arrive(opened);
		await userEvent.keyboard("x");
		expect(editor.getMarkdown()).toBe(`Above.\n\n${image(1)}\n\nx\n\nBelow.\n`);
		await editor.destroy();
	});

	it("gives the text the keys when a picture closes an open formula", async () => {
		const opened = await editorWith("Sum $a$ here.\n");
		const { root, pm, editor } = opened;
		await userEvent.click(root.querySelector("[data-type=math_inline]") as HTMLElement);
		const formula = ".milkdown-latex-inline-edit .ProseMirror";
		await expect.poll(() => root.querySelector(formula)).not.toBeNull();
		await userEvent.click(root.querySelector(formula) as HTMLElement);
		paste();
		await arrive(opened);
		await expect.poll(() => document.activeElement).toBe(pm);
		await editor.destroy();
	});

	it("takes no paste and no drop while read-only", async () => {
		const opened = await editorWith("Text.\n");
		const { root, pm, editor, pending } = opened;
		await end(root, "Text.");
		editor.setReadonly(true);
		for (const event of [
			new ClipboardEvent("paste", {
				clipboardData: picturesData(1),
				bubbles: true,
				cancelable: true,
			}),
			new DragEvent("drop", { dataTransfer: picturesData(1), bubbles: true, cancelable: true }),
		]) {
			pm.dispatchEvent(event);
			expect(event.defaultPrevented).toBe(true);
		}
		await new Promise((resolve) => setTimeout(resolve, 100));
		expect(pending).toHaveLength(0);
		expect(editor.getMarkdown()).toBe("Text.\n");
		await editor.destroy();
	});

	it("puts the picture where it was pasted, before what was typed since", async () => {
		const opened = await editorWith("Start.\n\nEnd.\n");
		const { root, editor } = opened;
		await end(root, "Start.");
		paste();
		await userEvent.keyboard("{Enter}Typed meanwhile.");
		expect(await arrive(opened)).toBe(`Start.\n\n${image(1)}\n\nTyped meanwhile.\n\nEnd.\n`);
		await userEvent.keyboard(" on");
		expect(editor.getMarkdown()).toBe(`Start.\n\n${image(1)}\n\nTyped meanwhile. on\n\nEnd.\n`);
		await editor.destroy();
	});

	it("keeps every one of several pictures, in order, and types on behind them", async () => {
		const opened = await editorWith("Text.\n\nAfter.\n");
		const { root, editor } = opened;
		await end(root, "Text.");
		paste(3);
		expect(await arrive(opened, 3)).toBe(
			`Text.\n\n${image(1)}\n\n${image(2)}\n\n${image(3)}\n\nAfter.\n`
		);
		await userEvent.keyboard("x");
		expect(editor.getMarkdown()).toContain(`${image(3)}\n\nx`);
		await editor.destroy();
	});

	it("keeps both of two pictures pasted into an empty document", async () => {
		const opened = await editorWith("");
		const { pm, editor } = opened;
		await userEvent.click(pm);
		paste(2);
		expect(await arrive(opened, 2)).toBe(`${image(1)}\n\n${image(2)}\n`);
		await editor.destroy();
	});

	it("keeps two pictures pasted in a list item inside it, with no stray line break", async () => {
		const opened = await editorWith("- one\n- two\n");
		const { root, editor } = opened;
		await end(root, "one");
		paste(2);
		expect(await arrive(opened, 2)).toMatch(
			new RegExp(
				`^- one\\n\\n  !\\[1\\]\\(${ref(1)}\\)\\n\\n  !\\[2\\]\\(${ref(2)}\\)\\n\\n?- two\\n$`
			)
		);
		await userEvent.keyboard("x");
		expect(editor.getMarkdown()).toMatch(/!\[2\]\([^)]*\)\n\n {2}x\n\n?- two\n$/);
		await editor.destroy();
	});

	it("does not split a table when a picture is pasted in a cell", async () => {
		const table = "| a   | b   |\n| --- | --- |\n| cc  | d   |\n";
		const opened = await editorWith(`${table}\nAfter.\n`);
		const { root, editor } = opened;
		await end(root, "cc");
		paste(2);
		expect(await arrive(opened, 2)).toBe(`${table}\n${image(1)}\n\n${image(2)}\n\nAfter.\n`);
		await editor.destroy();
	});

	it("puts a picture after one that is selected, which stays", async () => {
		const old = `![9.00](${ref(9)})`;
		const opened = await editorWith(`${old}\n\nText.\n`);
		const { root, pm, editor } = opened;
		await userEvent.click(root.querySelector(".milkdown-image-block img") as HTMLElement);
		pm.focus();
		paste();
		const after = await arrive(opened);
		expect(after).toContain(ref(9));
		expect(after.indexOf(ref(9))).toBeLessThan(after.indexOf(ref(1)));
		expect(after.indexOf(ref(1))).toBeLessThan(after.indexOf("Text."));
		await editor.destroy();
	});

	it("puts a dropped picture where it was let go, taking nothing away", async () => {
		const opened = await editorWith("Above.\n\nBelow.\n");
		const { root, editor } = opened;
		await end(root, "Below.");
		await userEvent.keyboard("{Shift>}{Home}{/Shift}");
		const first = root.querySelector(".ProseMirror p") as HTMLElement;
		const box = first.getBoundingClientRect();
		first.dispatchEvent(
			new DragEvent("drop", {
				dataTransfer: picturesData(1),
				clientX: box.right - 2,
				clientY: box.top + box.height / 2,
				bubbles: true,
				cancelable: true,
			})
		);
		expect(await arrive(opened)).toBe(`Above.\n\n${image(1)}\n\nBelow.\n`);
		await editor.destroy();
	});

	it("leaves the text alone when a picture cannot be added at all", async () => {
		const opened = await editorWith("Take this word\n");
		const { root, editor, problems, pending } = opened;
		await end(root, "Take this word");
		await userEvent.keyboard("{Shift>}{ArrowLeft>5}{/Shift}");
		paste(1, "image/svg+xml");
		await expect.poll(() => problems).toEqual(["unsupported"]);
		expect(pending).toHaveLength(0);
		expect(editor.getMarkdown()).toBe("Take this word\n");
		await editor.destroy();
	});

	it("goes on with the next picture when one upload fails", async () => {
		const opened = await editorWith("Text.\n");
		const { root, editor, pending, problems } = opened;
		await end(root, "Text.");
		paste(2);
		await expect.poll(() => pending.length).toBe(1);
		pending[0].reject(new Error("offline"));
		await expect.poll(() => pending.length).toBe(2);
		pending[1].resolve(ref(2));
		await expect.poll(() => editor.getMarkdown()).toBe(`Text.\n\n${image(2)}\n`);
		expect(problems).toEqual(["failed"]);
		await editor.destroy();
	});

	it("takes a picture that arrives in a read-only document without breaking", async () => {
		const opened = await editorWith("Text.\n");
		const { root, editor } = opened;
		await end(root, "Text.");
		paste();
		editor.setReadonly(true);
		expect(await arrive(opened)).toBe(`Text.\n\n${image(1)}\n`);
		await editor.destroy();
	});

	it("uploads nothing more when an upload fails after the editor is gone", async () => {
		const opened = await editorWith("Text.\n");
		const { root, editor, pending, problems } = opened;
		await end(root, "Text.");
		paste(2);
		await expect.poll(() => pending.length).toBe(1);
		await editor.destroy();
		pending[0].reject(new Error("offline"));
		await expect.poll(() => problems).toEqual(["failed"]);
		await new Promise((resolve) => setTimeout(resolve, 100));
		expect(pending).toHaveLength(1);
	});

	it("drops a picture that arrives after the editor is gone", async () => {
		const failures: unknown[] = [];
		const failed = (event: PromiseRejectionEvent) => failures.push(event.reason);
		window.addEventListener("unhandledrejection", failed);
		const opened = await editorWith("Text.\n");
		const { root, editor, pending } = opened;
		await end(root, "Text.");
		paste(2);
		await expect.poll(() => pending.length).toBe(1);
		await editor.destroy();
		pending[0].resolve(ref(1));
		await new Promise((resolve) => setTimeout(resolve, 100));
		window.removeEventListener("unhandledrejection", failed);
		expect(failures).toEqual([]);
		// The second one has nowhere to go: it is not uploaded.
		expect(pending).toHaveLength(1);
	});
});
