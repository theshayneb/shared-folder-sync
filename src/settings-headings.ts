import { App, setIcon, Setting } from "obsidian";

/** Local storage key for which headings are folded on this device. */
const FOLDED = "shared-folder-sync-folded-settings";

/**
 * The headings of the settings page. All of them fold, and what's folded is
 * remembered on this device (local storage), not synced. The owner's other
 * plugins use the same layout: This device first, everyday settings in view,
 * rarely needed ones under "More" in their own part, and Advanced last, for
 * what affects the whole plugin.
 */
export class FoldingHeadings {
	/** The headings now on the page, for "Expand all" and "Collapse all". */
	private shown: { key: string; show: (open: boolean) => void }[] = [];

	/** `closed` lists the headings that start closed; every "More" does too. */
	constructor(
		private readonly app: App,
		private readonly closed: readonly string[] = [],
		private readonly labels = { expand: "Expand all", collapse: "Collapse all", more: "More" },
	) {}

	/** Starts a new page: call it on the emptied container, before any heading. */
	begin(parent: HTMLElement): void {
		this.shown = [];
		const buttons = parent.createDiv({ cls: "shared-folder-sync-settings-buttons" });
		buttons.createEl("button", { text: this.labels.expand }).addEventListener("click", () => this.setAllOpen(true));
		buttons.createEl("button", { text: this.labels.collapse }).addEventListener("click", () => this.setAllOpen(false));
	}

	/** A heading that folds what's under it; returns the element to draw that in. */
	add(parent: HTMLElement, key: string, name: string, options: { nested?: boolean; desc?: string; forceOpen?: boolean } = {}): HTMLElement {
		const setting = new Setting(parent).setName(name).setHeading().setClass("shared-folder-sync-settings-heading");
		if (options.nested) setting.setClass("is-nested");
		if (options.desc) setting.setDesc(options.desc);
		const chevron = createSpan({ cls: "shared-folder-sync-settings-chevron" });
		setIcon(chevron, "chevron-down");
		setting.nameEl.prepend(chevron);
		const body = parent.createDiv({ cls: "shared-folder-sync-settings-body" });

		const button = setting.infoEl;
		button.setAttribute("role", "button");
		button.setAttribute("tabindex", "0");
		let open = true;
		const show = (value: boolean) => {
			open = value;
			body.toggle(open);
			setting.settingEl.toggleClass("is-collapsed", !open);
			button.setAttribute("aria-expanded", String(open));
		};
		show(options.forceOpen === true || !(this.folded()[key] ?? this.startsClosed(key)));
		const flip = () => {
			show(!open);
			this.app.saveLocalStorage(FOLDED, { ...this.folded(), [key]: !open });
		};
		button.addEventListener("click", flip);
		button.addEventListener("keydown", (event) => {
			if (event.key !== "Enter" && event.key !== " ") return;
			event.preventDefault();
			flip();
		});
		this.shown.push({ key, show });
		return body;
	}

	/** The rarely needed settings of one part of the page. */
	more(parent: HTMLElement, key: string): HTMLElement {
		return this.add(parent, `${key}/more`, this.labels.more, { nested: true });
	}

	private startsClosed(key: string): boolean {
		return key.endsWith("/more") || this.closed.includes(key);
	}

	/** Which headings were folded (true) or unfolded (false) on this device. */
	private folded(): Record<string, boolean> {
		const stored: unknown = this.app.loadLocalStorage(FOLDED);
		return stored && typeof stored === "object" ? (stored as Record<string, boolean>) : {};
	}

	private setAllOpen(open: boolean): void {
		const folded = { ...this.folded() };
		for (const { key, show } of this.shown) {
			show(open);
			folded[key] = !open;
		}
		this.app.saveLocalStorage(FOLDED, folded);
	}
}
