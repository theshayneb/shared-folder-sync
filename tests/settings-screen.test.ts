// @vitest-environment jsdom
import "./dom";
import { describe, expect, it, vi } from "vitest";
import { settingsPage } from "./obsidian-settings";
import { SharedFolderSyncSettingTab } from "../src/settings";

vi.mock("obsidian", () => import("./obsidian-settings"));

function setup(options: { background?: boolean; hold?: string } = {}) {
	const local = new Map<string, unknown>();
	const app = {
		loadLocalStorage: (k: string) => local.get(k) ?? null,
		saveLocalStorage: (k: string, v: unknown) => void local.set(k, v),
	};
	const calls: unknown[][] = [];
	const state = { background: options.background ?? true, hold: options.hold ?? null };
	const plugin = {
		data: { mailbox: { value: { url: "https://example.test/exec", ownerCode: "code" } }, intervalSeconds: { value: 30 } },
		isBackgroundOn: () => state.background,
		setBackground: (on: boolean) => { state.background = on; },
		shares: () => [{ id: "s1", name: "Groceries", folders: "Food", files: "", joined: false }],
		isOwnedShare: () => true,
		holdText: () => state.hold,
		statusText: () => "Up to date",
		joinShare: () => Promise.resolve(),
		setIntervalSeconds: (n: number) => { calls.push(["interval", n]); return Promise.resolve(); },
		updateShare: (...args: unknown[]) => { calls.push(args); return Promise.resolve(); },
	};
	const tab = new SharedFolderSyncSettingTab(app as never, plugin as never);
	document.body.replaceChildren(tab.containerEl);
	tab.display();
	return { tab, page: settingsPage(tab.containerEl, "shared-folder-sync"), state, calls };
}

describe("settings screen", () => {
	it("has every setting, each under its heading", () => {
		expect(setup({ hold: "3 files" }).page.rows()).toEqual({
			"This device": ["Run background tasks on this device"],
			"Shares > Groceries": ["Deletions on hold", "Name", "Folders", "Single files", "Status"],
			"Add a share": ["Join with an invite", "Create a share"],
			"Your mailbox": ["Web app URL", "Owner code"],
			Advanced: ["Check for changes every (seconds)"],
		});
	});

	it("leaves out Advanced where background tasks are off", async () => {
		const { page } = setup();
		await page.control("Run background tasks on this device").use(false);
		expect(page.headings()).toEqual(["This device", "Shares", "Groceries", "Add a share", "Your mailbox"]);
	});

	it("folds headings, remembers it, and opens or closes them all", () => {
		const { tab, page } = setup();
		expect(page.headings(false)).toEqual(["Advanced"]);
		page.expandAll();
		expect(page.headings(false)).toEqual([]);
		page.collapseAll();
		page.press("Shares");
		tab.display();
		expect(page.headings(true)).toEqual(["Shares"]);
	});

	it("opens a folded share that is waiting for an answer about deletions", () => {
		const { tab, page, state } = setup();
		page.press("Groceries");
		state.hold = "3 files";
		tab.display();
		expect(page.headings(true)).toContain("Groceries");
		state.hold = null;
		tab.display();
		expect(page.headings(false)).toContain("Groceries");
	});

	it("saves the settings that moved", async () => {
		const { page, calls } = setup();
		await page.control("Check for changes every (seconds)").use("60");
		await page.control("Folders").use("Food\nShops");
		expect(calls).toEqual([["interval", 60], ["s1", { folders: "Food\nShops" }, true]]);
	});
});
