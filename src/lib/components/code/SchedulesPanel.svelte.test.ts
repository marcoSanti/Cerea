import { describe, it, expect, vi, beforeEach } from "vitest";
import { renderWithApp } from "#lib/components/__tests__/renderWithApp.ts";
import SchedulesPanel from "./SchedulesPanel.svelte";
import { codeDeviceList } from "#lib/stores/codeDeviceList.svelte.ts";
import type { ScheduleView } from "#lib/types/Schedule.ts";

const api = vi.hoisted(() => ({
	listSchedules: vi.fn(),
	deleteSchedule: vi.fn(),
	listScheduleRuns: vi.fn(),
	runScheduleNow: vi.fn(),
	updateSchedule: vi.fn(),
}));

vi.mock("#lib/codeApi.ts", async (importOriginal) => ({
	...(await importOriginal<typeof import("#lib/codeApi.ts")>()),
	...api,
}));

const row = (over: Partial<ScheduleView> = {}): ScheduleView => ({
	id: "sch1",
	kind: "agent",
	name: "Nightly check",
	target: { deviceId: "d1", workspaceId: "w1", sessionMode: "new", permissionMode: "ask" },
	targetLabel: "Build box › repo › a new session each run",
	prompt: "go",
	recurrence: { type: "daily", at: "09:00" },
	timezone: "UTC",
	enabled: true,
	nextRunAt: new Date("2026-10-12T09:00:00Z"),
	firedCount: 0,
	createdAt: new Date("2026-10-01T00:00:00Z"),
	updatedAt: new Date("2026-10-01T00:00:00Z"),
	...over,
});

describe("SchedulesPanel list rows", () => {
	beforeEach(() => {
		for (const fn of Object.values(api)) fn.mockReset();
		codeDeviceList.devices = [] as never;
		codeDeviceList.loading = false;
	});

	const schedulesPage = (
		search: string,
		flags = { chatSchedulesEnabled: true, codeSchedulesEnabled: true }
	) => ({ page: { url: new URL(`http://localhost:3000/tools/schedules${search}`), data: flags } });
	/** One schedule's own screen. */
	function openOne(schedule: ScheduleView) {
		api.listSchedules.mockResolvedValue({ schedules: [schedule], limit: 20 });
		api.listScheduleRuns.mockResolvedValue({ schedule, runs: [] });
		return renderWithApp(SchedulesPanel, undefined, schedulesPage(`?schedule=${schedule.id}`));
	}
	const factsOf = (screen: { container: HTMLElement }) =>
		screen.container
			.querySelector('[data-testid="row-facts"]')
			?.textContent?.replace(/\s+/g, " ")
			.trim();

	it("says in a row when it runs, when next in its own zone, and where; the row opens it", async () => {
		api.listSchedules.mockResolvedValue({
			schedules: [row({ timezone: "Asia/Tokyo" })],
			limit: 20,
		});
		const screen = await renderWithApp(SchedulesPanel);
		await expect
			.element(screen.getByRole("link", { name: "Nightly check" }))
			.toHaveAttribute("href", expect.stringContaining("?schedule=sch1"));
		await expect.element(screen.getByTestId("row-detail")).toMatchTextContent("Every day at 09:00");
		// 09:00 UTC is 18:00 in Tokyo, whatever zone the browser is in.
		expect(factsOf(screen)).toMatch(/^next .*(18:00|0?6:00).* · Build box › repo/);
	});

	it("puts what needs a look first in a row, and nothing when all is well", async () => {
		const cases: [Partial<ScheduleView>, string | null][] = [
			[{ lastStatus: "sent" }, null],
			[{ lastStatus: "failed" }, "Last run: Failed"],
			[{ accessIssue: "Sign in again." }, "Sign in again."],
			[{ enabled: false }, null],
			[{ enabled: false, disabledReason: "It kept failing." }, "It kept failing."],
		];
		for (const [over, problem] of cases) {
			api.listSchedules.mockResolvedValue({ schedules: [row(over)], limit: 20 });
			const screen = await renderWithApp(SchedulesPanel);
			await expect.element(screen.getByText("Nightly check")).toBeInTheDocument();
			const said = screen.container.querySelector('[data-testid="row-problem"]');
			expect(said?.textContent ?? null, JSON.stringify(over)).toBe(problem);
			await screen.unmount();
		}
	});

	it("turns a schedule off from its row", async () => {
		api.listSchedules.mockResolvedValue({ schedules: [row()], limit: 20 });
		api.updateSchedule.mockResolvedValue({});
		const screen = await renderWithApp(SchedulesPanel);
		await screen.getByRole("switch").click();
		expect(api.updateSchedule).toHaveBeenCalledWith("sch1", { enabled: false });
	});

	it("shows the run progress only where a stopping criterion is set", async () => {
		const capped = await openOne(row({ maxOccurrences: 5, firedCount: 3 }));
		await expect.element(capped.getByTestId("run-progress")).toMatchTextContent("3/5 run");
		await capped.unmount();
		const zero = await openOne(row({ maxOccurrences: 12, firedCount: 0 }));
		await expect.element(zero.getByTestId("run-progress")).toMatchTextContent("0/12 run");
		await zero.unmount();
		const open = await openOne(row());
		await expect.element(open.getByTestId("schedule-details")).toBeInTheDocument();
		expect(open.getByTestId("run-progress").elements()).toHaveLength(0);
	});

	it("shows the next run in the schedule's own zone, and names it", async () => {
		const screen = await openOne(row({ timezone: "Asia/Tokyo" }));
		await expect.element(screen.getByTestId("next-run")).toMatchTextContent(/18:00|0?6:00/);
		await expect.element(screen.getByTestId("next-run")).toMatchTextContent("Asia/Tokyo");
	});

	it("shows the sign-in warning on an enabled schedule while access is expired, and not once it is back", async () => {
		const issue = "Sign in again: the background access stopped working.";
		const first = await openOne(row({ accessIssue: issue }));
		await expect.element(first.getByTestId("access-issue")).toMatchTextContent(issue);
		expect(first.getByTestId("disabled-reason").elements()).toHaveLength(0);
		await first.unmount();

		// After a sign-in the server derives no warning: the same schedule, still enabled, shows none.
		const second = await openOne(row());
		await expect.element(second.getByTestId("schedule-details")).toBeInTheDocument();
		expect(second.getByTestId("access-issue").elements()).toHaveLength(0);
	});

	it("shows a planned check and its note, and not on a schedule that is off", async () => {
		const again = { at: new Date("2026-10-12T07:00:00Z"), note: "The build was still running." };
		const on = await openOne(row({ again }));
		await expect.element(on.getByTestId("planned-check")).toMatchTextContent("Checks again");
		await expect.element(on.getByTestId("planned-check")).toMatchTextContent(again.note);
		await on.unmount();
		const off = await openOne(row({ enabled: false, again }));
		await expect.element(off.getByTestId("schedule-details")).toBeInTheDocument();
		expect(off.getByTestId("planned-check").elements()).toHaveLength(0);
	});

	it("runs it now from its own screen, says how that went and reads the history again", async () => {
		api.runScheduleNow.mockResolvedValue({ run: { status: "sent" } });
		const screen = await openOne(row());
		await screen.getByRole("button", { name: "Run now" }).click();
		await expect.element(screen.getByTestId("run-notice")).toMatchTextContent("Sent");
		expect(api.listScheduleRuns).toHaveBeenCalledTimes(2);
	});

	it("gives the frame the title and the way up of what is open, and nothing on the list", async () => {
		const { topicItem } = await import("#lib/settings/topicItem.svelte.ts");
		const one = await openOne(row());
		await expect.poll(() => topicItem.current?.title).toBe("Nightly check");
		await one.unmount();
		const fresh = await mountAt("?new=1");
		await expect.poll(() => topicItem.current?.title).toBe("New schedule");
		await fresh.unmount();
		api.listSchedules.mockResolvedValue({ schedules: [row()], limit: 20 });
		const list = await mountAt("");
		await expect.element(list.getByText("Nightly check")).toBeVisible();
		expect(topicItem.current).toBeNull();
	});

	const chat = row({
		id: "c1",
		kind: "chat",
		name: "Weekly news",
		target: { mode: "continue", conversationId: "x", permissionMode: "ask" },
		targetLabel: "Chat › News",
	});

	const mountAt = (search: string, flags?: Parameters<typeof schedulesPage>[1]) =>
		renderWithApp(SchedulesPanel, undefined, schedulesPage(search, flags));

	it("lists both kinds under All", async () => {
		api.listSchedules.mockResolvedValue({ schedules: [row(), chat], limit: 20 });
		const screen = await mountAt("");
		await expect.element(screen.getByText("Nightly check")).toBeVisible();
		await expect.element(screen.getByText("Weekly news")).toBeVisible();
		await expect
			.element(screen.getByTestId("schedules-filter-all"))
			.toHaveAttribute("aria-current", "true");
	});

	it("preselects the filter from the address: ?kind=chat lists chats only, ?kind=agent agents only", async () => {
		api.listSchedules.mockResolvedValue({ schedules: [row(), chat], limit: 20 });
		const chats = await mountAt("?kind=chat");
		await expect.element(chats.getByText("Weekly news")).toBeVisible();
		expect(chats.getByText("Nightly check").elements()).toHaveLength(0);
		await expect
			.element(chats.getByTestId("schedules-filter-chat"))
			.toHaveAttribute("aria-current", "true");
		chats.unmount();

		const agents = await mountAt("?kind=agent");
		await expect.element(agents.getByText("Nightly check")).toBeVisible();
		expect(agents.getByText("Weekly news").elements()).toHaveLength(0);
	});

	it("the filter options are links that change the address", async () => {
		api.listSchedules.mockResolvedValue({ schedules: [row(), chat], limit: 20 });
		const screen = await mountAt("?kind=chat");
		await expect.element(screen.getByTestId("schedules-filter")).toBeVisible();
		await expect
			.element(screen.getByTestId("schedules-filter-all"))
			.toHaveAttribute("href", "/tools/schedules");
		await expect
			.element(screen.getByTestId("schedules-filter-agent"))
			.toHaveAttribute("href", "/tools/schedules?kind=agent");
		// New schedule keeps the filter, so it is made as that kind.
		await expect
			.element(screen.getByTestId("new-schedule"))
			.toHaveAttribute("href", "/tools/schedules?kind=chat&new=1");
	});

	it("offers New schedule once when there is none", async () => {
		api.listSchedules.mockResolvedValue({ schedules: [], limit: 20 });
		const screen = await mountAt("");
		await expect.element(screen.getByText("No schedules yet")).toBeVisible();
		expect(screen.getByRole("link", { name: "New schedule" }).elements()).toHaveLength(1);
	});

	it("has no filter, and only that kind, when the deployment offers just one", async () => {
		api.listSchedules.mockResolvedValue({ schedules: [row(), chat], limit: 20 });
		const screen = await mountAt("", { chatSchedulesEnabled: true, codeSchedulesEnabled: false });
		await expect.element(screen.getByText("Weekly news")).toBeVisible();
		expect(screen.getByTestId("schedules-filter").elements()).toHaveLength(0);
		// The address says nothing of a filter that is not there: it stays the list's own.
		await expect
			.element(screen.getByTestId("new-schedule"))
			.toHaveAttribute("href", "/tools/schedules?new=1");
		expect(screen.getByText("Nightly check").elements()).toHaveLength(0);
	});

	it("feeds the sidebar's attention badge: only failing or blocked schedules count", async () => {
		const { scheduleAttention } = await import("#lib/stores/scheduleAttention.svelte.ts");
		api.listSchedules.mockResolvedValue({
			schedules: [
				row({ id: "ok", lastStatus: "sent" }),
				row({ id: "bad", lastStatus: "failed" }),
				row({ id: "blocked", enabled: false, disabledReason: "Failed three times" }),
				row({ id: "off", enabled: false }),
			],
			limit: 20,
		});
		const screen = await mountAt("");
		await expect.element(screen.getByText("Nightly check").first()).toBeVisible();
		expect(scheduleAttention.count).toBe(2);
	});
});
