import PdfViewer from "./PdfViewer.svelte";
import { render } from "vitest-browser-svelte";
import { userEvent } from "vitest/browser";
import { describe, it, expect, vi, afterEach } from "vitest";
import { minimalPdf } from "#lib/utils/minimalPdf.ts";
import { dataUrlBytes } from "#lib/utils/pdfRender.ts";

/**
 * One page reading "Secret page", encrypted with the standard handler (RC4, 40 bit);
 * the password is "open".
 */
const ENCRYPTED =
	"data:application/pdf;base64,JVBERi0xLjQKMSAwIG9iago8PCAvVHlwZSAvQ2F0YWxvZyAvUGFnZXMgMiAwIFIgPj4KZW5kb2JqCjIgMCBvYmoKPDwgL1R5cGUgL1BhZ2VzIC9LaWRzIFs0IDAgUl0gL0NvdW50IDEgPj4KZW5kb2JqCjMgMCBvYmoKPDwgL1R5cGUgL0ZvbnQgL1N1YnR5cGUgL1R5cGUxIC9CYXNlRm9udCAvSGVsdmV0aWNhID4+CmVuZG9iago0IDAgb2JqCjw8IC9UeXBlIC9QYWdlIC9QYXJlbnQgMiAwIFIgL01lZGlhQm94IFswIDAgMzAwIDIwMF0gL1Jlc291cmNlcyA8PCAvRm9udCA8PCAvRjEgMyAwIFIgPj4gPj4gL0NvbnRlbnRzIDUgMCBSID4+CmVuZG9iago1IDAgb2JqCjw8IC9MZW5ndGggNDIgPj4Kc3RyZWFtCr2bs1fyOVuuo2dvSBjyEgDjmkiw+ccLzMh7QQ/IF0gCQ+A19pbMtXlNjgplbmRzdHJlYW0KZW5kb2JqCjYgMCBvYmoKPDwgL0ZpbHRlciAvU3RhbmRhcmQgL1YgMSAvUiAyIC9PIDw4ZWViMDk1ODE5NjYyYTc3NDQ0MmZiMDcyZTNkOWYxOWU5ZDEzMGVjMDlhNGQwMDYxZTc4ZmU5MjBmN2FiNjJmPiAvVSA8NjAyMWZkMTEyMjVhMzc4NjJmMDM0OWRjYTgxNWM4YjMzYmFmY2IxYjU5NTBhNmNhMWE0NGU0MGUyMjA5MWEyND4gL1AgLTQgPj4KZW5kb2JqCnhyZWYKMCA3CjAwMDAwMDAwMDAgNjU1MzUgZiAKMDAwMDAwMDAwOSAwMDAwMCBuIAowMDAwMDAwMDU4IDAwMDAwIG4gCjAwMDAwMDAxMTUgMDAwMDAgbiAKMDAwMDAwMDE4NSAwMDAwMCBuIAowMDAwMDAwMzExIDAwMDAwIG4gCjAwMDAwMDA0MDMgMDAwMDAgbiAKdHJhaWxlcgo8PCAvU2l6ZSA3IC9Sb290IDEgMCBSIC9FbmNyeXB0IDYgMCBSIC9JRCBbPGUyOTFjMDU5ZWQ3NGVmNWMzMmY5MTc3NTlkMTJlOGNmPiA8ZTI5MWMwNTllZDc0ZWY1YzMyZjkxNzc1OWQxMmU4Y2Y+XSA+PgpzdGFydHhyZWYKNTk4CiUlRU9GCg==";

type Screen = Awaited<ReturnType<typeof render>>;

/** A viewer in a pane of a real size: pdf.js draws nothing into a box of no height. */
async function show(props: Record<string, unknown>, width = 600): Promise<Screen> {
	const screen = await render(PdfViewer, { title: "report", ...props });
	screen.container.style.width = `${width}px`;
	screen.container.style.height = "500px";
	return screen;
}

const q = <T extends Element = HTMLElement>(selector: string) =>
	document.querySelector(selector) as T | null;
const all = (selector: string) => Array.from(document.querySelectorAll<HTMLElement>(selector));
const pageDiv = (n: number) => q(`.page[data-page-number="${n}"]`);
const pageInput = () => q<HTMLInputElement>('input[aria-label="Page number"]');
const textOf = (n: number) => pageDiv(n)?.querySelector(".textLayer")?.textContent ?? "";
const button = (label: string) => q<HTMLButtonElement>(`button[aria-label="${label}"]`);
const slow = { timeout: 15_000 };

async function ready(total: number) {
	await expect
		.poll(() => q('[data-testid="pdf-page-total"]')?.textContent, slow)
		.toBe(`/ ${total}`);
	await expect.poll(() => textOf(1), slow).toContain("Page 1");
}

async function goTo(value: string) {
	await userEvent.fill(pageInput() as HTMLInputElement, value);
	await userEvent.keyboard("{Enter}");
}

afterEach(() => vi.restoreAllMocks());

describe("PdfViewer download", () => {
	it("labels the rendered-PDF download with its format when the PDF is a conversion", async () => {
		const screen = await render(PdfViewer, {
			title: "report",
			bytes: minimalPdf(1),
			showDownload: true,
		});
		const btn = screen.baseElement.querySelector('[data-testid="pdf-download"]');
		expect(btn).not.toBeNull();
		expect(btn?.textContent).toContain("PDF");
		expect(btn?.getAttribute("title")).toBe("Download as PDF");
		expect(btn?.getAttribute("aria-label")).toBe("Download report as PDF");
	});

	it("offers its download by default (a PDF preview has no other)", async () => {
		const screen = await render(PdfViewer, { title: "report", bytes: minimalPdf(1) });
		expect(screen.baseElement.querySelector('[data-testid="pdf-download"]')).not.toBeNull();
	});

	it("drops its download when told the header already has one", async () => {
		const screen = await render(PdfViewer, {
			title: "report",
			bytes: minimalPdf(1),
			showDownload: false,
		});
		expect(screen.baseElement.querySelector('[data-testid="pdf-download"]')).toBeNull();
	});
});

describe("PdfViewer pages", () => {
	it("reaches the last page of a long file, drawing pages only as they are reached", async () => {
		await show({ bytes: minimalPdf(75) });
		await ready(75);
		expect(all(".page")).toHaveLength(75);
		expect(pageDiv(75)?.getAttribute("aria-label")).toBe("report, page 75 of 75");
		expect(all(".page canvas").length).toBeLessThan(10);
		expect(pageDiv(75)?.querySelector("canvas")).toBeNull();

		await goTo("75");
		await expect.poll(() => textOf(75), slow).toContain("Page 75");
		await expect.poll(() => pageDiv(75)?.querySelector("canvas"), slow).toBeTruthy();
		expect(pageInput()?.value).toBe("75");
	});

	it("follows scrolling, and keeps the page number inside the file", async () => {
		await show({ bytes: minimalPdf(9) });
		await ready(9);
		(pageDiv(5) as HTMLElement).scrollIntoView();
		await expect.poll(() => pageInput()?.value, slow).toBe("5");
		await goTo("999");
		await expect.poll(() => pageInput()?.value, slow).toBe("9");
		await goTo("abc");
		expect(pageInput()?.value).toBe("9");
	});

	it("has text that can be selected and copied", async () => {
		await show({ bytes: minimalPdf(1) });
		await ready(1);
		const layer = pageDiv(1)?.querySelector(".textLayer") as HTMLElement;
		const span = layer.querySelector("span") as HTMLElement;
		expect(getComputedStyle(span).userSelect).toBe("text");
		window.getSelection()?.selectAllChildren(layer);
		expect(window.getSelection()?.toString()).toContain("Page 1");
		window.getSelection()?.removeAllRanges();
	});

	it("fits the width, keeps fitting when the pane is resized, and zooms", async () => {
		const screen = await show({ bytes: minimalPdf(3) });
		await ready(3);
		const width = () => (pageDiv(1) as HTMLElement).getBoundingClientRect().width;
		const scroll = q('[data-testid="pdf-scroll"]') as HTMLElement;
		await expect.poll(() => Math.round(scroll.clientWidth - width()), slow).toBeLessThan(45);
		const wide = width();

		screen.container.style.width = "400px";
		await expect.poll(width, slow).toBeLessThan(wide - 150);
		await expect.poll(() => scroll.scrollWidth - scroll.clientWidth, slow).toBeLessThanOrEqual(0);

		const fitted = width();
		button("Zoom in")?.click();
		await expect.poll(width, slow).toBeGreaterThan(fitted + 20);
		button("Fit to width")?.click();
		await expect.poll(() => Math.abs(width() - fitted), slow).toBeLessThan(3);
		button("Zoom out")?.click();
		await expect.poll(width, slow).toBeLessThan(fitted - 20);
	});

	it("opens the next document when the file changes", async () => {
		const screen = await show({ bytes: minimalPdf(2) });
		await ready(2);
		await screen.rerender({ title: "report", bytes: minimalPdf(4) });
		await ready(4);
		expect(all(".page")).toHaveLength(4);
	});
});

describe("PdfViewer search", () => {
	const bytes = () => minimalPdf(80, { text: { 3: "needle here", 70: "needle again" } });
	const count = () => q('[data-testid="pdf-matches"]')?.textContent?.trim();
	const field = () => q<HTMLInputElement>('input[aria-label="Search in the PDF"]');
	const pressFind = (target: Element) => {
		const event = new KeyboardEvent("keydown", {
			key: "f",
			ctrlKey: true,
			bubbles: true,
			cancelable: true,
		});
		target.dispatchEvent(event);
		return event.defaultPrevented;
	};

	it("takes Ctrl+F only while the focus is in the viewer", async () => {
		await show({ bytes: minimalPdf(1) });
		await ready(1);
		expect(pressFind(document.body)).toBe(false);
		expect(field()).toBeNull();
		expect(pressFind(q('[data-testid="pdf-scroll"]') as Element)).toBe(true);
		await expect.poll(() => field() !== null && document.activeElement === field()).toBe(true);
	});

	it("counts matches, steps through them and closes on Escape", async () => {
		await show({ bytes: bytes() });
		await ready(80);
		button("Search in the PDF")?.click();
		await expect.poll(field).toBeTruthy();
		await userEvent.fill(field() as HTMLInputElement, "needle");
		await expect.poll(count, slow).toBe("1 of 2");
		await userEvent.keyboard("{Enter}");
		await expect.poll(count, slow).toBe("2 of 2");
		await expect.poll(() => pageInput()?.value, slow).toBe("70");
		await userEvent.keyboard("{Shift>}{Enter}{/Shift}");
		await expect.poll(count, slow).toBe("1 of 2");
		button("Next match")?.click();
		await expect.poll(count, slow).toBe("2 of 2");

		await userEvent.fill(field() as HTMLInputElement, "haystack");
		await expect.poll(count, slow).toBe("No matches");

		const escape = new KeyboardEvent("keydown", {
			key: "Escape",
			bubbles: true,
			cancelable: true,
		});
		field()?.dispatchEvent(escape);
		// Consumed, so the side pane does not close with it.
		expect(escape.defaultPrevented).toBe(true);
		await expect.poll(field).toBeNull();
		await expect.poll(() => all(".textLayer .highlight")).toHaveLength(0);
	});
});

describe("PdfViewer links and contents", () => {
	const links = minimalPdf(3, {
		links: [
			{ action: "/S /URI /URI (https://example.com/paper?id=7)" },
			{ page: 3 },
			{ action: "/S /URI /URI (javascript:alert\\(1\\))" },
			{ action: "/S /JavaScript /JS (app.alert\\(1\\))" },
			{ action: "/S /Launch /F (calc.exe)" },
			{ action: "/S /URI /URI (file:///etc/passwd)" },
			{ action: "/S /URI /URI (ftp://example.com/x)" },
			{ action: "/S /URI /URI (mailto:someone@example.com)" },
		],
	});
	const anchors = () => all(".annotationLayer a");
	const dialog = () => q('[role="dialog"]');

	it("shows an external link's address before opening it", async () => {
		const open = vi.spyOn(window, "open").mockReturnValue(null);
		await show({ bytes: links });
		await ready(3);
		await expect.poll(() => anchors().length, slow).toBeGreaterThanOrEqual(3);
		const link = q('.annotationLayer a[title="https://example.com/paper?id=7"]') as HTMLElement;
		// No real address on the link: a middle click cannot get past the question.
		expect(link.hasAttribute("href")).toBe(false);
		link.click();
		await expect.poll(() => dialog()?.textContent).toContain("https://example.com/paper?id=7");
		expect(open).not.toHaveBeenCalled();
		const confirm = all('[role="dialog"] button').find((b) => b.textContent?.includes("Open link"));
		confirm?.click();
		expect(open).toHaveBeenCalledWith(
			"https://example.com/paper?id=7",
			"_blank",
			"noopener,noreferrer"
		);
		await expect.poll(dialog).toBeNull();

		(q('.annotationLayer a[title="mailto:someone@example.com"]') as HTMLElement).click();
		await expect.poll(() => dialog()?.textContent).toContain("mailto:someone@example.com");
		expect(dialog()?.textContent).not.toContain("mailto://");
	});

	it("does nothing for a script, a launch action or a file link", async () => {
		const open = vi.spyOn(window, "open").mockReturnValue(null);
		await show({ bytes: links });
		await ready(3);
		await expect.poll(() => anchors().length, slow).toBeGreaterThanOrEqual(3);
		const titles = anchors().map((a) => a.getAttribute("title") ?? "");
		expect(titles.join(" ")).not.toMatch(/javascript:|file:|ftp:|calc/);
		for (const anchor of anchors()) {
			expect(anchor.getAttribute("href") ?? "#").toBe("#");
			// The two real external links are the only ones allowed to ask.
			if (/^(https|mailto):/.test(anchor.title)) continue;
			anchor.click();
		}
		expect(dialog()).toBeNull();
		expect(open).not.toHaveBeenCalled();
	});

	it("jumps with an internal link", async () => {
		await show({ bytes: links });
		await ready(3);
		await expect.poll(() => q(".annotationLayer [data-internal-link] a"), slow).toBeTruthy();
		(q(".annotationLayer [data-internal-link] a") as HTMLElement).click();
		await expect.poll(() => pageInput()?.value, slow).toBe("3");
	});

	it("lists the outline, only when there is one, and jumps from it", async () => {
		const screen = await show({ bytes: minimalPdf(2) });
		await ready(2);
		expect(button("Contents")).toBeNull();
		await screen.rerender({
			title: "report",
			bytes: minimalPdf(6, {
				outline: [
					{ title: "Introduction", page: 1 },
					{ title: "Results", page: 5 },
				],
			}),
		});
		await ready(6);
		await expect.poll(() => button("Contents"), slow).toBeTruthy();
		button("Contents")?.click();
		await expect.poll(() => q('[data-testid="pdf-outline"]')?.textContent).toContain("Results");
		all('[data-testid="pdf-outline"] button')
			.find((b) => b.textContent?.trim() === "Results")
			?.click();
		await expect.poll(() => pageInput()?.value, slow).toBe("5");
	});

	it("shows a form's values without anything to type in", async () => {
		await show({ bytes: minimalPdf(1, { field: "Ada Lovelace" }) });
		await ready(1);
		await expect.poll(() => q(".annotationLayer"), slow).toBeTruthy();
		await expect.poll(() => q(".annotationLayer")?.textContent, slow).toContain("Ada Lovelace");
		expect(all(".page input, .page textarea, .page select")).toHaveLength(0);
	});
});

describe("PdfViewer failures and closing", () => {
	it("asks for the password of a protected file", async () => {
		await show({ bytes: dataUrlBytes(ENCRYPTED) });
		const field = () => q<HTMLInputElement>('input[aria-label="Password"]');
		await expect.poll(field, slow).toBeTruthy();
		await userEvent.fill(field() as HTMLInputElement, "guess");
		await userEvent.keyboard("{Enter}");
		await expect
			.poll(() => q('[role="alert"]')?.textContent, slow)
			.toContain("did not open the file");
		await userEvent.fill(field() as HTMLInputElement, "open");
		await userEvent.keyboard("{Enter}");
		await expect.poll(() => textOf(1), slow).toContain("Secret page");
	});

	it("says a damaged file cannot be shown, without the library's words", async () => {
		await show({ bytes: new TextEncoder().encode("not a pdf at all") });
		await expect
			.poll(() => q('[role="alert"]')?.textContent, slow)
			.toBe("This PDF could not be shown. Download it to read it.");
	});

	it("leaves no error behind when closed while loading, or after", async () => {
		const errors = vi.spyOn(console, "error");
		const rejected = vi.fn();
		window.addEventListener("unhandledrejection", rejected);
		for (const wait of [0, 1, 5, 20, 60, 200]) {
			const screen = await show({ bytes: minimalPdf(30) });
			await new Promise((resolve) => setTimeout(resolve, wait));
			await screen.unmount();
		}
		const waiting = await show({ bytes: dataUrlBytes(ENCRYPTED) });
		await expect.poll(() => q('input[aria-label="Password"]'), slow).toBeTruthy();
		await waiting.unmount();
		const read = await show({ bytes: minimalPdf(3) });
		await ready(3);
		await read.unmount();
		await new Promise((resolve) => setTimeout(resolve, 600));
		window.removeEventListener("unhandledrejection", rejected);
		expect(rejected).not.toHaveBeenCalled();
		expect(errors).not.toHaveBeenCalled();

		// And the next viewer still works.
		await show({ bytes: minimalPdf(2) });
		await ready(2);
	});
});
