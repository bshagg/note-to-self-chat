import { currentFrontmatter } from "./saved-appearance";

import { ItemView, Menu, Platform, TFile, WorkspaceLeaf, setIcon } from "obsidian";
import { NewChatModal } from "./chat-editor";
import type NoteToSelfChatPlugin from "./main";
import { messages, parseChat, previewText } from "./format";
import { renderFileAvatar } from "./avatar";
import { bottomNavigationTop, ChatInfo, chatFiles, chatInfo, createInsetProbe, formatListTime, paneInsets, resolveColor } from "./common";

export const LIST_VIEW = "note-to-self-chat-list";

export class ChatListView extends ItemView {
	plugin: NoteToSelfChatPlugin;
	private query = "";
	private listEl!: HTMLElement;
	private searchEl!: HTMLInputElement;
	private seq = 0;

	constructor(leaf: WorkspaceLeaf, plugin: NoteToSelfChatPlugin) {
		super(leaf);
		this.plugin = plugin;
	}
	getViewType(): string { return LIST_VIEW; }
	getDisplayText(): string { return "Note to Self"; }
	getIcon(): string { return "message-circle"; }

	async onOpen(): Promise<void> {
		const c = this.contentEl;
		c.empty();
		this.containerEl.querySelectorAll(".ntsc-chat-only-action, .ntsc-md-action, .ntsc-chat-list-button, .ntsc-header-avatar, .ntsc-profile-button").forEach((e) => e.remove());
		this.registerEvent(this.app.workspace.on("active-leaf-change", () => this.plugin.refreshListActions()));
		c.addClass("ntsc-list-view");
		c.addClass("ntsc-list-positioned");
		const probe = createInsetProbe(c);
		const layout = () => {
			if (!c.isConnected || !c.clientWidth) return;
			const insets = paneInsets(c, probe);
			const available = c.clientWidth - insets.left - insets.right;
			const centering = Math.max(0, (available - 760) / 2);
			c.style.setProperty("--ntsc-list-left", (insets.left + centering) + "px");
			c.style.setProperty("--ntsc-list-right", (insets.right + centering) + "px");
			let listBottom = insets.bottom + 64;
			if (Platform.isMobile) {
				const doc = c.ownerDocument;
				const win = doc.defaultView ?? window;
				const kh = parseFloat(win.getComputedStyle(doc.documentElement).getPropertyValue("--keyboard-height")) ||
					parseFloat(win.getComputedStyle(doc.body).getPropertyValue("--keyboard-height")) || 0;
				const navTop = kh > 0 || doc.body.hasClass("mod-toolbar-open") ? null : bottomNavigationTop(probe);
				if (navTop !== null) {
					const below = Math.max(0, c.getBoundingClientRect().bottom - navTop);
					listBottom = Math.max(insets.bottom + 16, Math.ceil(below + 8));
				} else if (kh > 0 || doc.body.hasClass("mod-toolbar-open")) {
					// Keep the last rows clear of the X displayed above the keyboard, without adding bottom-nav space.
					listBottom = Math.max(72, (parseFloat(win.getComputedStyle(doc.body).getPropertyValue("--native-button-size")) || 52) + 20);
				} else {
					listBottom = insets.bottom + 16;
				}
			}
			const value = listBottom + "px";
			if (c.style.getPropertyValue("--ntsc-list-bottom") !== value) c.style.setProperty("--ntsc-list-bottom", value);
		};
		const ro = new ResizeObserver(layout);
		ro.observe(c);
		const observer = new MutationObserver(layout);
		observer.observe(c.ownerDocument.body, { attributes: true, attributeFilter: ["class", "style"] });
		observer.observe(c.ownerDocument.documentElement, { attributes: true, attributeFilter: ["class", "style"] });
		const listWin = c.ownerDocument.defaultView ?? window;
		listWin.addEventListener("resize", layout);
		listWin.addEventListener("orientationchange", layout);
		this.register(() => {
			ro.disconnect(); observer.disconnect();
			listWin.removeEventListener("resize", layout);
			listWin.removeEventListener("orientationchange", layout);
		});
		window.requestAnimationFrame(layout);
		const head = c.createDiv({ cls: "ntsc-list-head" });
		head.createEl("h2", { text: "Note to Self" });
		const nb = head.createEl("button", { cls: "ntsc-new-btn", attr: { type: "button" } });
		const ic = nb.createSpan();
		setIcon(ic, "plus");
		nb.createSpan({ text: "New chat" });
		nb.addEventListener("click", () => this.plugin.newChat());
		const sw = c.createDiv({ cls: "ntsc-search" });
		const si = sw.createSpan({ cls: "ntsc-search-icon" });
		setIcon(si, "search");
		this.searchEl = sw.createEl("input", { attr: { type: "search", placeholder: "Search chats and messages", "aria-label": "Search chats and messages" } });
		this.searchEl.value = this.query;
		this.searchEl.addEventListener("input", () => { this.query = this.searchEl.value; void this.render(); });
		this.listEl = c.createDiv({ cls: "ntsc-list" });
		const refresh = () => void this.render();
		this.registerEvent(this.app.vault.on("modify", refresh));
		this.registerEvent(this.app.vault.on("create", refresh));
		this.registerEvent(this.app.vault.on("delete", refresh));
		this.registerEvent(this.app.vault.on("rename", refresh));
		this.registerEvent(this.app.metadataCache.on("changed", refresh));
		await this.render();
		this.plugin.refreshListActions();
		this.containerEl.ownerDocument.defaultView?.setTimeout(() => {
			if (this.containerEl.isConnected && this.leaf.view === this) this.plugin.refreshListActions();
		}, 100);
	}

	async render(): Promise<void> {
		const seq = ++this.seq;
		const infos: ChatInfo[] = [];
		for (const f of chatFiles(this.app)) infos.push(await chatInfo(this.app, f));
		infos.sort((a, b) => (Number(b.pinned) - Number(a.pinned)) || ((b.lastTime?.getTime() ?? 0) - (a.lastTime?.getTime() ?? 0)));
		const q = this.query.trim().toLowerCase();
		const frag = createFragment();
		const chats = q ? infos.filter((i) => i.file.basename.toLowerCase().includes(q)) : infos;
		if (!infos.length) frag.createDiv({ cls: "ntsc-empty", text: "No chats yet. Tap New chat." });
		for (const info of chats) frag.appendChild(this.chatRow(info));
		if (q) {
			const hits: { file: TFile; emoji: string; body: string; time: string }[] = [];
			for (const info of infos) {
				for (const m of messages(parseChat(info.text))) {
					if (m.body.toLowerCase().includes(q)) hits.push({ file: info.file, emoji: info.emoji, body: m.body, time: m.timestamp });
				}
			}
			const h = frag.createDiv({ cls: "ntsc-section-title", text: hits.length ? "Messages (" + hits.length + ")" : "No messages match" });
			void h;
			for (const hit of hits.slice(0, 200)) {
				const row = frag.createEl("button", { cls: "ntsc-hit", attr: { type: "button" } });
				const top = row.createDiv({ cls: "ntsc-hit-top" });
				const title = top.createSpan({ cls: "ntsc-hit-title" });
				const av = row.createSpan({ cls: "ntsc-avatar" });
				row.prepend(av);
				const f = currentFrontmatter(hit.file, this.app.metadataCache.getFileCache(hit.file)?.frontmatter);
				av.style.setProperty("--ntsc-color", resolveColor(f["color"]));
				renderFileAvatar(this.app, av, hit.file);
				title.createSpan({ text: hit.file.basename });
				top.createSpan({ cls: "ntsc-hit-time", text: hit.time });
				const body = row.createDiv({ cls: "ntsc-hit-body" });
				const text = previewText(hit.body);
				const idx = text.toLowerCase().indexOf(q);
				if (idx >= 0) {
					const start = Math.max(0, idx - 30);
					body.appendText((start ? "…" : "") + text.slice(start, idx));
					body.createEl("mark", { text: text.slice(idx, idx + q.length) });
					body.appendText(text.slice(idx + q.length, idx + q.length + 80));
				} else body.setText(text.slice(0, 120));
				row.addEventListener("click", () => void this.plugin.openChat(hit.file));
			}
		}
		if (seq !== this.seq) return;
		this.listEl.empty();
		this.listEl.appendChild(frag);
	}

	private chatRow(info: ChatInfo): HTMLElement {
		const row = createEl("button", { cls: "ntsc-chat-row", attr: { type: "button" } });
		const av = row.createDiv({ cls: "ntsc-avatar" });
		av.style.setProperty("--ntsc-color", info.color);
		renderFileAvatar(this.app, av, info.file);
		const mid = row.createDiv({ cls: "ntsc-chat-mid" });
		const top = mid.createDiv({ cls: "ntsc-chat-top" });
		top.createSpan({ cls: "ntsc-chat-name", text: info.file.basename });
		if (info.pinned) { const p = top.createSpan({ cls: "ntsc-chat-pin" }); setIcon(p, "pin"); }
		top.createSpan({ cls: "ntsc-chat-time", text: formatListTime(info.lastTime) });
		mid.createDiv({ cls: "ntsc-chat-preview", text: info.preview || (info.count ? "" : "No messages yet") });
		let timer = 0;
		let sx = 0, sy = 0;
		let suppress = false;
		let lastTouch = 0;
		const cancel = () => {
			if (timer) window.clearTimeout(timer);
			timer = 0;
		};
		const menu = (x: number, y: number) => {
			if (!row.isConnected) return;
			const m = new Menu();
			m.addItem((i) => i.setTitle("Edit chat").setIcon("palette").onClick(() => new NewChatModal(this.app, this.plugin, info.file).open()));
			m.showAtPosition({ x, y });
		};
		row.addEventListener("touchstart", (e) => {
			cancel();
			suppress = false;
			lastTouch = Date.now();
			if (e.touches.length !== 1) return;
			const t = e.touches[0];
			sx = t.clientX; sy = t.clientY;
			timer = window.setTimeout(() => {
				timer = 0;
				suppress = true;
				menu(sx, sy);
			}, 550);
		}, { passive: true });
		row.addEventListener("touchmove", (e) => {
			const t = e.touches[0];
			if (!t || Math.abs(t.clientX - sx) > 10 || Math.abs(t.clientY - sy) > 10) cancel();
		}, { passive: true });
		row.addEventListener("touchend", () => { cancel(); lastTouch = Date.now(); }, { passive: true });
		row.addEventListener("touchcancel", cancel, { passive: true });
		row.addEventListener("pointerdown", (e) => { if (e.pointerType === "mouse") suppress = false; });
		row.addEventListener("contextmenu", (e) => {
			e.preventDefault();
			e.stopPropagation();
			if (Date.now() - lastTouch < 1000) return;
			cancel();
			menu(e.clientX, e.clientY);
		});
		row.addEventListener("click", (e) => {
			if (suppress && e.detail !== 0) {
				suppress = false;
				e.preventDefault();
				e.stopPropagation();
				return;
			}
			void this.plugin.openChat(info.file);
		});
		return row;
	}
}
