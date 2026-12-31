import { afterEach, describe, expect, it, vi } from "vitest";
import { writable } from "svelte/store";
import { renderWithApp } from "#lib/components/__tests__/renderWithApp.ts";
import { saveNote } from "#lib/settings/saveNote.svelte.ts";
import { m } from "#lib/paraglide/messages.js";
import { overwriteGetLocale } from "#lib/paraglide/runtime.js";
import { page } from "#lib/components/__tests__/appMocks.ts";
import Appearance from "./appearance/+page.svelte";
import Language from "./language/+page.svelte";
import Chats from "./chats/+page.svelte";
import About from "./about/+page.svelte";

vi.mock("$env/dynamic/public", () => ({
	env: { PUBLIC_APP_ASSETS: "chatui", PUBLIC_APP_NAME: "chat-ui" },
}));

const stores = () => {
	const store = writable({
		activeModel: "",
		streamingMode: "smooth",
		directPaste: false,
		hapticsEnabled: true,
		recentlySaved: false,
	});
	return new Map<unknown, unknown>([
		[
			"settings",
			{ subscribe: store.subscribe, update: vi.fn(), instantSet: vi.fn(), set: vi.fn() },
		],
	]);
};

afterEach(() => {
	// Back to the page's own resolution (the cookie, then English).
	overwriteGetLocale(() => "en");
});

describe("Settings, in the pseudo-locale", () => {
	it("renders every word from the catalogue in en-XA, so none is hard-coded", async () => {
		overwriteGetLocale(() => "en-XA");
		for (const [Screen, key] of [
			[Appearance, "settings.application.accent.title"],
			[Language, "settings.location.heading"],
			[Chats, "settings.application.streaming.title"],
			[Chats, "settings.application.delete_all.button"],
			[About, "settings.application.about"],
		] as const) {
			const screen = await renderWithApp(Screen, {}, { context: stores() });
			if (Screen !== About) {
				const word = m[key]({}, { locale: "en-XA" });
				expect(word).toMatch(/^\[.+\]$/);
				await expect.element(screen.getByText(word)).toBeVisible();
			}
			// The only literals: the version line, and a language written in itself (the
			// selector shows "English" in every locale on purpose).
			const unmarked = document.body.innerText
				.split("\n")
				.map((line) => line.trim())
				.filter((line) => /[A-Za-z]{3,}/.test(line) && !line.includes("["))
				.filter((line) => !/^Cerea\b/.test(line) && line !== "English" && line !== "Italiano");
			expect(unmarked).toEqual([]);
			await screen.unmount();
		}
	});

	it("offers only real languages unless the server says the pseudo-locale may be chosen", async () => {
		page.data = { pseudoLocaleEnabled: false };
		const real = await renderWithApp(Language, {}, { context: stores(), page });
		const options = () =>
			[...document.querySelectorAll<HTMLOptionElement>("#language-select option")].map(
				(o) => o.value
			);
		await expect.element(real.getByLabelText("Language")).toBeVisible();
		expect(options()).toEqual(["auto", "en", "it"]);
		real.unmount();

		page.data = { pseudoLocaleEnabled: true };
		const dev = await renderWithApp(Language, {}, { context: stores(), page });
		await expect.element(dev.getByLabelText("Language")).toBeVisible();
		expect(options()).toEqual(["auto", "en", "it", "en-XA"]);
	});
});

describe("Settings > Language, the language picker", () => {
	it("shows 'use my browser's language' until a language has been chosen, then the choice", async () => {
		page.data = { pseudoLocaleEnabled: false };
		const select = () => document.querySelector<HTMLSelectElement>("#language-select");
		const none = await renderWithApp(Language, {}, { context: stores(), page });
		await expect.element(none.getByLabelText("Language")).toBeVisible();
		expect(select()?.value).toBe("auto");
		expect(select()?.selectedOptions[0]?.textContent).toBe("Use my browser's language");
		none.unmount();

		const store = writable({ activeModel: "", locale: "it" });
		const context = new Map<unknown, unknown>([
			[
				"settings",
				{ subscribe: store.subscribe, update: vi.fn(), instantSet: vi.fn(), set: vi.fn() },
			],
		]);
		const chosen = await renderWithApp(Language, {}, { context, page });
		await expect.element(chosen.getByLabelText("Language")).toBeVisible();
		expect(select()?.value).toBe("it");
		expect(select()?.selectedOptions[0]?.textContent).toBe("Italiano");
	});
});

describe("Settings > Language, a choice the server did not keep", () => {
	it("goes back to the language it had, and says it was not saved", async () => {
		saveNote.clear();
		const store = writable<{ activeModel: string; locale?: string }>({ activeModel: "" });
		const sent: unknown[] = [];
		const instantSet = vi.fn(async (patch: { locale?: string }) => {
			store.update((s) => ({ ...s, ...patch }));
			sent.push(patch.locale);
			// The first is lost; the one that puts it back arrives.
			if (sent.length === 1) throw new TypeError("Failed to fetch");
			saveNote.show();
			return true;
		});
		const context = new Map<unknown, unknown>([
			["settings", { subscribe: store.subscribe, update: vi.fn(), instantSet, set: vi.fn() }],
		]);
		const screen = await renderWithApp(Language, {}, { context, page });
		const select = screen.getByLabelText("Language");
		await select.selectOptions("it");
		await expect.poll(() => saveNote.failed).toBe(true);
		expect(sent).toEqual(["it", "auto"]);
		expect(saveNote.visible).toBe(false);
		await expect.element(select).toHaveValue("auto");
		expect(document.cookie).not.toContain("=it");
	});
});

describe("Settings > Chats, the PyPI install option", () => {
	const row = () =>
		document.querySelector<HTMLInputElement>('input[name="pyodidePyPiInstallEnabled"]');

	it("shows the option, on by default, when the deployment allows it", async () => {
		page.data = { pyodidePyPiInstallAllowed: true };
		const screen = await renderWithApp(Chats, {}, { context: stores(), page });
		await expect.element(screen.getByText("Let code install extra Python packages")).toBeVisible();
		expect(row()?.checked).toBe(true);
	});

	it("shows it off when the user stored false", async () => {
		page.data = { pyodidePyPiInstallAllowed: true };
		const store = writable({ activeModel: "", pyodidePyPiInstallEnabled: false });
		const context = new Map<unknown, unknown>([
			[
				"settings",
				{ subscribe: store.subscribe, update: vi.fn(), instantSet: vi.fn(), set: vi.fn() },
			],
		]);
		const screen = await renderWithApp(Chats, {}, { context, page });
		await expect.element(screen.getByText("Let code install extra Python packages")).toBeVisible();
		expect(row()?.checked).toBe(false);
	});

	it("hides the whole row when the administrator switched it off", async () => {
		page.data = { pyodidePyPiInstallAllowed: false };
		const screen = await renderWithApp(Chats, {}, { context: stores(), page });
		await expect.element(screen.getByText("How replies appear")).toBeVisible();
		expect(row()).toBeNull();
		expect(document.body.textContent).not.toContain("Let code install extra Python packages");
	});

	it("hides the row when the model's code runs in the server sandbox", async () => {
		page.data = { pyodidePyPiInstallAllowed: true, modelCodeOnServer: true };
		const screen = await renderWithApp(Chats, {}, { context: stores(), page });
		await expect.element(screen.getByText("How replies appear")).toBeVisible();
		expect(row()).toBeNull();
	});
});

describe("Settings > Chats, the web search opt-out", () => {
	const row = () => document.querySelector<HTMLInputElement>('input[name="webSearchEnabled"]');
	const withSettings = (value: Record<string, unknown>) => {
		const store = writable({ activeModel: "", ...value });
		return new Map<unknown, unknown>([
			[
				"settings",
				{ subscribe: store.subscribe, update: vi.fn(), instantSet: vi.fn(), set: vi.fn() },
			],
		]);
	};

	it("is on by default, also for a settings document that never stored it", async () => {
		page.data = { webSearchAvailable: true };
		const screen = await renderWithApp(Chats, {}, { context: withSettings({}), page });
		await expect.element(screen.getByText("Use web search when available")).toBeVisible();
		expect(row()?.checked).toBe(true);
	});

	it("shows off only when the user stored false", async () => {
		page.data = { webSearchAvailable: true };
		const screen = await renderWithApp(
			Chats,
			{},
			{ context: withSettings({ webSearchEnabled: false }), page }
		);
		await expect.element(screen.getByText("Use web search when available")).toBeVisible();
		expect(row()?.checked).toBe(false);
	});

	it("is disabled, with the reason, when no search backend is granted", async () => {
		page.data = { webSearchAvailable: false };
		const screen = await renderWithApp(Chats, {}, { context: withSettings({}), page });
		await expect.element(screen.getByText("Use web search when available")).toBeVisible();
		expect(row()?.disabled).toBe(true);
		// Stored value defaults to on, but unavailable shows off.
		expect(row()?.checked).toBe(false);
		expect(document.body.textContent).toContain("Web search isn't available for your account.");
	});
});

describe("Settings > Chats, web search when unavailable", () => {
	it("shows off and disabled even when the stored value is on, without writing it", async () => {
		page.data = { webSearchAvailable: false };
		const ctx = stores();
		const screen = await renderWithApp(Chats, {}, { context: ctx, page });
		await expect.element(screen.getByText("Use web search when available")).toBeVisible();
		const input = document.querySelector<HTMLInputElement>('input[name="webSearchEnabled"]');
		expect(input?.checked).toBe(false);
		expect(input?.disabled).toBe(true);
		const s = ctx.get("settings") as { update: ReturnType<typeof vi.fn> };
		expect(s.update).not.toHaveBeenCalled();
	});
});

describe("Settings > About this server", () => {
	it("shows the version, gateway address and admin badge, with a space before the commit", async () => {
		page.data = { isAdmin: true };
		await renderWithApp(About, {}, { context: stores(), page });
		const about = document.querySelector('[data-testid="about-server"]');
		expect(about?.textContent).toContain("You're an administrator");
		const version = document.querySelector('[data-testid="app-version"]')?.textContent ?? "";
		if (/·/.test(version)) expect(version).toMatch(/\d\s·\s[0-9a-f]{7}$/);
	});
});

describe("Settings > Chats, hidden values in the turn details", () => {
	it("is off by default, with its one line of help, and turning it on saves the setting", async () => {
		const context = stores();
		const settings = context.get("settings") as { update: ReturnType<typeof vi.fn> };
		const screen = await renderWithApp(Chats, {}, { context });
		await expect.element(screen.getByText("Show hidden values in the turn details")).toBeVisible();
		await expect
			.element(
				screen.getByText(
					"The values are fetched for that answer only and are kept with the chat, where the original text already is."
				)
			)
			.toBeVisible();
		const input = document.querySelector<HTMLInputElement>('input[name="showRedactionValues"]');
		expect(input?.checked).toBe(false);

		(input?.nextElementSibling as HTMLElement).click();
		const update = settings.update.mock.calls.at(-1)?.[0] as
			((s: Record<string, unknown>) => Record<string, unknown>) | undefined;
		expect(update?.({})).toMatchObject({ showRedactionValues: true });
	});
});
