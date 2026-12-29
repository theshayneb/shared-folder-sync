import { describe, expect, it } from "vitest";
import { ShareScope } from "../src/scope";
import { emptyState, forgetFiles, LocalStore, runSync, scanLocal, SyncState, Transport } from "../src/sync-engine";
import { createMailbox } from "./mailbox-harness";

const SCOPE: ShareScope = {
	folders: ["Reference/Grocery Items"],
	files: ["Utilities/Bases/ShoppingList.base"],
};

const MILK = "Reference/Grocery Items/Milk.md";
const BASE = "Utilities/Bases/ShoppingList.base";

const note = (inStock: boolean) =>
	`---\nType: Household\nLocation: Dairy\nIn_Stock: ${inStock}\ntags:\n  - grocery\n---\n`;

let clock = 1000;
const tick = () => (clock += 1000);

/** An in-memory vault whose writes get a fresh mtime, like real files. */
class MemoryVault implements LocalStore {
	files = new Map<string, { content: string; mtime: number }>();
	/** Folders that were taken away; any other folder counts as there. */
	gone = new Set<string>();
	/** Runs inside the next write, to simulate an edit landing mid-sync. */
	onWrite: (() => void) | null = null;

	set(path: string, content: string) {
		this.files.set(path, { content, mtime: tick() });
	}
	get(path: string) {
		return this.files.get(path)?.content ?? null;
	}
	hasFolder(path: string) {
		return !this.gone.has(path);
	}
	list() {
		return Promise.resolve([...this.files].map(([path, f]) => ({ path, mtime: f.mtime })));
	}
	read(path: string) {
		return Promise.resolve(this.get(path));
	}
	write(path: string, content: string) {
		this.set(path, content);
		const hook = this.onWrite;
		this.onWrite = null;
		hook?.();
		return Promise.resolve();
	}
	remove(path: string) {
		this.files.delete(path);
		return Promise.resolve();
	}
}

class Device {
	vault = new MemoryVault();
	state: SyncState = emptyState();
	scope: ShareScope = SCOPE;
	ownerKey: string | undefined;
	confirmed: Set<string> | undefined;
	constructor(
		private readonly transport: Transport,
		private readonly name: string,
	) {}
	sync() {
		return runSync({
			store: this.vault,
			transport: this.transport,
			scope: this.scope,
			device: this.name,
			state: this.state,
			ownerKey: this.ownerKey,
			confirmed: this.confirmed,
			saveState: () => Promise.resolve(),
			now: tick,
		});
	}
}

function setupPair() {
	const mailbox = createMailbox();
	mailbox.runSetup();
	const transport = mailbox.transportFor(mailbox.createShare("Groceries"));
	return { mailbox, transport, me: new Device(transport, "me"), roommate: new Device(transport, "roommate") };
}

describe("sharing a grocery folder between two vaults", () => {
	it("gives the roommate every grocery note and the base", async () => {
		const { me, roommate } = setupPair();
		me.vault.set(MILK, note(false));
		me.vault.set(BASE, "views:\n  - type: table\n");
		me.vault.set("Journal/Private.md", "not shared");

		expect(await me.sync()).toMatchObject({ pushed: 2, pulled: 0 });
		expect(await roommate.sync()).toMatchObject({ pushed: 0, pulled: 2 });

		expect(roommate.vault.get(MILK)).toBe(note(false));
		expect(roommate.vault.get(BASE)).toBe("views:\n  - type: table\n");
		expect(roommate.vault.get("Journal/Private.md")).toBeNull();
	});

	it("shows a roommate's checked-off item and new item on my side", async () => {
		const { me, roommate } = setupPair();
		me.vault.set(MILK, note(false));
		await me.sync();
		await roommate.sync();

		roommate.vault.set(MILK, note(true));
		roommate.vault.set("Reference/Grocery Items/Eggs.md", note(false));
		await roommate.sync();
		await me.sync();

		expect(me.vault.get(MILK)).toBe(note(true));
		expect(me.vault.get("Reference/Grocery Items/Eggs.md")).toBe(note(false));
	});

	it("deletes an item on both sides", async () => {
		const { me, roommate } = setupPair();
		me.vault.set(MILK, note(false));
		await me.sync();
		await roommate.sync();

		await roommate.vault.remove(MILK);
		await roommate.sync();
		await me.sync();

		expect(me.vault.get(MILK)).toBeNull();
		expect(await me.sync()).toMatchObject({ pushed: 0, pulled: 0 });
	});

	it("keeps the later edit when both people change the same item", async () => {
		const { me, roommate } = setupPair();
		me.vault.set(MILK, note(false));
		await me.sync();
		await roommate.sync();

		me.vault.set(MILK, note(true) + "earlier");
		roommate.vault.set(MILK, note(true) + "later");
		await roommate.sync();
		await me.sync();
		await roommate.sync();

		expect(me.vault.get(MILK)).toBe(note(true) + "later");
		expect(roommate.vault.get(MILK)).toBe(note(true) + "later");
	});

	it("doesn't send anything when nothing changed", async () => {
		const { me, roommate } = setupPair();
		me.vault.set(MILK, note(false));
		await me.sync();
		await roommate.sync();

		expect(await me.sync()).toMatchObject({ pushed: 0, pulled: 0 });
		expect(await roommate.sync()).toMatchObject({ pushed: 0, pulled: 0 });
	});

	it("doesn't overwrite an edit made while a sync is writing files", async () => {
		const { me, roommate } = setupPair();
		me.vault.set(MILK, note(false));
		me.vault.set(BASE, "v1");
		await me.sync();
		await roommate.sync();

		me.vault.set(MILK, note(true));
		me.vault.set(BASE, "v2");
		await me.sync();

		// Milk arrives first; while it is being written the roommate edits the
		// base, whose newer version from me hasn't been applied yet.
		roommate.vault.onWrite = () => roommate.vault.set(BASE, "roommate's base");
		await roommate.sync();
		expect(roommate.vault.get(MILK)).toBe(note(true));
		expect(roommate.vault.get(BASE)).toBe("roommate's base");

		await roommate.sync();
		await me.sync();
		expect(me.vault.get(BASE)).toBe("roommate's base");
	});

	it("ignores files the mailbox holds outside the shared paths", async () => {
		const { transport, roommate } = setupPair();
		await transport({
			action: "sync",
			v: 3,
			cursor: 0,
			device: "other",
			changes: [{ path: "Journal/Planted.md", content: "x", baseRev: 0, mtime: 1 }],
		});
		await roommate.sync();
		expect(roommate.vault.get("Journal/Planted.md")).toBeNull();
	});

	it("sends a large first upload in several requests", async () => {
		const { me, roommate } = setupPair();
		for (let i = 0; i < 120; i++) {
			me.vault.set(`Reference/Grocery Items/Item ${i}.md`, note(i % 2 === 0));
		}
		expect((await me.sync()).pushed).toBe(120);
		expect((await roommate.sync()).pulled).toBe(120);
	});

	it("tells members the paths the owner set", async () => {
		const { mailbox, me, roommate } = setupPair();
		me.ownerKey = mailbox.ownerCode();
		await me.sync();
		roommate.scope = { folders: [], files: [] };
		expect((await roommate.sync()).remoteScope).toEqual(SCOPE);
	});

	it("brings in files that were skipped before their path was shared", async () => {
		const { me, roommate } = setupPair();
		me.vault.set(MILK, note(false));
		me.vault.set(BASE, "v1");
		roommate.scope = { folders: [], files: [BASE] };
		await me.sync();
		await roommate.sync();
		expect(roommate.vault.get(MILK)).toBeNull();

		roommate.scope = SCOPE;
		await roommate.sync();
		expect(roommate.vault.get(MILK)).toBe(note(false));
	});

	it("keeps two shares in the same vault apart", async () => {
		const mailbox = createMailbox();
		mailbox.runSetup();
		const groceries = mailbox.transportFor(mailbox.createShare("Groceries"));
		const chores = mailbox.transportFor(mailbox.createShare("Chores"));
		const choresScope = { folders: ["Chores"], files: [] };

		const me = new Device(groceries, "me");
		const meChores = new Device(chores, "me");
		meChores.vault = me.vault;
		meChores.scope = choresScope;
		me.vault.set(MILK, note(false));
		me.vault.set("Chores/Dishes.md", "weekly");
		await me.sync();
		await meChores.sync();

		const roommate = new Device(groceries, "roommate");
		await roommate.sync();
		expect(roommate.vault.get(MILK)).toBe(note(false));
		expect(roommate.vault.get("Chores/Dishes.md")).toBeNull();

		const sibling = new Device(chores, "sibling");
		sibling.scope = choresScope;
		await sibling.sync();
		expect(sibling.vault.get("Chores/Dishes.md")).toBe("weekly");
		expect(sibling.vault.get(MILK)).toBeNull();
	});

	it("changes nothing in its saved progress when nothing changed", async () => {
		const { me, roommate } = setupPair();
		me.vault.set(MILK, note(false));
		await me.sync();
		await roommate.sync();
		await roommate.sync();

		const before = JSON.stringify(roommate.state);
		await roommate.sync();
		expect(JSON.stringify(roommate.state)).toBe(before);
	});

	it("keeps an old edit carried in late and a newer edit to another property of the same note", async () => {
		const { me, roommate } = setupPair();
		const item = (inStock: boolean, location: string) =>
			`---\nType: Household\nLocation: ${location}\nIn_Stock: ${inStock}\ntags:\n  - grocery\n---\n`;
		me.vault.set(MILK, item(true, "Dairy"));
		await me.sync();
		await roommate.sync();

		// My tablet unticked milk days ago; Obsidian Sync only now brings it
		// to my desktop. Meanwhile my roommate moved it to another aisle.
		const tabletEdit = tick() - 1_000_000;
		roommate.vault.set(MILK, item(true, "Aisle 7"));
		await roommate.sync();
		me.vault.files.set(MILK, { content: item(false, "Dairy"), mtime: tabletEdit });
		await me.sync();
		await roommate.sync();

		expect(me.vault.get(MILK)).toBe(item(false, "Aisle 7"));
		expect(roommate.vault.get(MILK)).toBe(item(false, "Aisle 7"));
	});

	it("never shares Obsidian Sync's conflict copies", async () => {
		const { me, roommate } = setupPair();
		me.vault.set("Reference/Grocery Items/Milk (Conflicted copy Pixel 202611181430).md", "copy");
		me.vault.set(MILK, note(false));
		expect(await me.sync()).toMatchObject({ pushed: 1 });
		await roommate.sync();
		expect([...roommate.vault.files.keys()]).toEqual([MILK]);
	});

	it("counts waiting changes without touching the saved progress", async () => {
		const { me } = setupPair();
		me.vault.set(MILK, note(false));
		await me.sync();
		me.vault.set(MILK, note(true));
		me.vault.set(BASE, "new");
		const before = JSON.stringify(me.state);
		expect((await scanLocal(me.vault, SCOPE, me.state)).changes.map((c) => c.path).sort()).toEqual([MILK, BASE].sort());
		expect(JSON.stringify(me.state)).toBe(before);
	});
});

describe("deletions that look like a mistake", () => {
	const FOLDER = "Reference/Grocery Items";
	const item = (i: number) => `${FOLDER}/Item ${i}.md`;

	async function pairWith(count: number) {
		const pair = setupPair();
		for (let i = 0; i < count; i++) {
			pair.me.vault.set(item(i), `item ${i}`);
		}
		await pair.me.sync();
		await pair.roommate.sync();
		return pair;
	}

	function loseFolder(device: Device) {
		device.vault.files.clear();
		device.vault.gone.add(FOLDER);
	}

	it("sends nothing when the shared folder is gone, however few files it held", async () => {
		const { me, roommate } = await pairWith(1);
		loseFolder(me);
		const summary = await me.sync();
		expect(summary.hold).toEqual({ missing: [FOLDER], paths: [item(0)] });
		expect(summary.pushed).toBe(0);
		await roommate.sync();
		expect(roommate.vault.get(item(0))).toBe("item 0");
	});

	it("applies nothing while held, so the old folder doesn't come back half full", async () => {
		const { me, roommate } = await pairWith(2);
		loseFolder(me);
		roommate.vault.set(item(9), "new");
		await roommate.sync();
		await me.sync();
		await me.sync();
		expect(me.vault.files.size).toBe(0);
		expect((await me.sync()).hold).not.toBeNull();
	});

	it("deletes for everyone once confirmed", async () => {
		const { me, roommate } = await pairWith(3);
		loseFolder(me);
		me.confirmed = new Set((await me.sync()).hold?.paths);
		expect(await me.sync()).toMatchObject({ pushed: 3, hold: null });
		await roommate.sync();
		expect(roommate.vault.files.size).toBe(0);
	});

	it("brings the files back when asked", async () => {
		const { me } = await pairWith(3);
		loseFolder(me);
		const { hold } = await me.sync();
		forgetFiles(me.state, hold?.paths ?? []);
		expect(await me.sync()).toMatchObject({ pulled: 3, hold: null });
		expect(me.vault.get(item(2))).toBe("item 2");
	});

	it("holds a single shared file that's gone", async () => {
		const { me } = setupPair();
		me.vault.set(BASE, "v1");
		await me.sync();
		await me.vault.remove(BASE);
		expect((await me.sync()).hold?.missing).toEqual([BASE]);
	});

	it("holds many deletions at once but lets a few through", async () => {
		const { me } = await pairWith(12);
		for (let i = 0; i < 4; i++) {
			await me.vault.remove(item(i));
		}
		expect(await me.sync()).toMatchObject({ pushed: 4, hold: null });
		for (let i = 4; i < 9; i++) {
			await me.vault.remove(item(i));
		}
		expect((await me.sync()).hold?.paths).toHaveLength(5);
	});

	it("doesn't mistake moving a subfolder for deleting it", async () => {
		const { me, roommate } = await pairWith(30);
		for (let i = 0; i < 30; i++) {
			await me.vault.remove(item(i));
			me.vault.set(`${FOLDER}/Moved/Item ${i}.md`, `item ${i}`);
		}
		expect((await me.sync()).hold).toBeNull();
		await roommate.sync();
		expect(roommate.vault.files.size).toBe(30);
		expect(roommate.vault.get(`${FOLDER}/Moved/Item 3.md`)).toBe("item 3");
	});

	it("still learns the owner's new paths while held", async () => {
		const { mailbox, me, roommate } = await pairWith(1);
		loseFolder(roommate);
		me.ownerKey = mailbox.ownerCode();
		me.scope = { folders: ["Groceries"], files: [] };
		await me.sync();
		expect(await roommate.sync()).toMatchObject({ remoteScope: me.scope, hold: { missing: [FOLDER] } });
	});
});
