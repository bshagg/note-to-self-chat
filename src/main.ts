
import { MarkdownView, Notice, Plugin, TFile, WorkspaceLeaf } from "obsidian";
import { noteFileOpened } from "./link-suggest";
import { NewChatModal } from "./chat-editor";
import { CHAT_VIEW, ChatView } from "./chat-view";
import { LIST_VIEW, ChatListView } from "./list-view";
import { CHAT_COLOR_EVENT, ME_PATH, isChatFile } from "./common";
import { resolveColor, VAULT_ACCENT, startVaultAccent, stopVaultAccent, syncVaultAccent, vaultAccentChanged } from "./appearance";

interface Draft { text: string; replyTo: string | null; replyPreview: string; }

export default class NoteToSelfChatPlugin extends Plugin {
	drafts = new Map<string, Draft>();
	/** Leaves the user switched to plain Markdown on purpose. */
	private markdownLeaves = new WeakMap<WorkspaceLeaf, string>();
	private converting = new WeakSet<WorkspaceLeaf>();

	async onload(): Promise<void> {
		startVaultAccent(this.app);
		const accentChanged = () => {
			if (!vaultAccentChanged()) return;
			for (const leaf of this.app.workspace.getLeavesOfType(CHAT_VIEW)) {
				if (leaf.view instanceof ChatView) leaf.view.refreshVaultAccent();
			}
			for (const leaf of this.app.workspace.getLeavesOfType(LIST_VIEW)) {
				if (leaf.view instanceof ChatListView) void leaf.view.render();
			}
			window.dispatchEvent(new Event(CHAT_COLOR_EVENT));
		};
		this.registerEvent(this.app.workspace.on("css-change", () => {
			accentChanged();
			syncVaultAccent();
		}));
		this.registerEvent(this.app.workspace.on("window-open", (_win, win) => {
			syncVaultAccent(win.document);
		}));
		const accentObserver = new MutationObserver(accentChanged);
		accentObserver.observe(document.body, { attributes: true, attributeFilter: ["style", "class"] });
		accentObserver.observe(document.documentElement, { attributes: true, attributeFilter: ["style", "class"] });
		this.register(() => accentObserver.disconnect());
		// Give plain Markdown views of chats with no readable color the same fallback, without editing the note.
		this.registerMarkdownPostProcessor((el, ctx) => {
			const file = this.app.vault.getAbstractFileByPath(ctx.sourcePath);
			if (!(file instanceof TFile) || !isChatFile(this.app, file)) return;
			const fm = this.app.metadataCache.getFileCache(file)?.frontmatter ?? {};
			const fallback = resolveColor(fm["color"]) === VAULT_ACCENT;
			el.toggleClass("nts-vault-accent-fallback", fallback);
			el.toggleClass("nts-chat-vault-fallback", fallback);
			if (fallback) el.addClass("nts-chat");
		});
		// Also catch appearance settings that arrive through sync without a CSS event.
		this.registerInterval(window.setInterval(accentChanged, 1000));
		this.registerView(CHAT_VIEW, (leaf) => new ChatView(leaf, this));
		this.registerView(LIST_VIEW, (leaf) => new ChatListView(leaf, this));
		this.addRibbonIcon("message-circle", "Note to Self chats", () => void this.openList());

		this.addCommand({ id: "open-chat-list", name: "Open chat list", callback: () => void this.openList() });
		this.addCommand({ id: "open-me", name: "Open Me chat", callback: () => void this.openMe() });
		this.addCommand({ id: "new-chat", name: "New chat", callback: () => this.newChat() });
		this.addCommand({
			id: "toggle-markdown",
			name: "Switch between chat and plain Markdown",
			checkCallback: (checking) => {
				const leaf = this.app.workspace.getMostRecentLeaf();
				if (!leaf) return false;
				const v = leaf.view;
				if (v instanceof ChatView) { if (!checking) void this.showMarkdown(leaf, v.file); return true; }
				if (v instanceof MarkdownView && isChatFile(this.app, v.file)) { if (!checking) void this.showChat(leaf, v.file!); return true; }
				return false;
			},
		});

		this.registerEvent(this.app.vault.on("rename", (file, oldPath) => {
			if (!(file instanceof TFile)) {
				// A renamed folder also moves the drafts of chats inside it.
				for (const [path, draft] of Array.from(this.drafts)) {
					if (path.startsWith(oldPath + "/")) {
						this.drafts.delete(path);
						this.drafts.set(file.path + path.slice(oldPath.length), draft);
					}
				}
				return;
			}
			const draft = this.drafts.get(oldPath);
			if (draft) {
				this.drafts.delete(oldPath);
				this.drafts.set(file.path, draft);
			}
			for (const leaf of this.app.workspace.getLeavesOfType(CHAT_VIEW)) {
				const view = leaf.view;
				if (view instanceof ChatView && view.file === file) view.refreshAppearance();
			}
		}));
		this.registerEvent(this.app.workspace.on("file-open", (file) => { noteFileOpened(this.app, file); this.convertOpenLeaves(); }));
		this.registerEvent(this.app.workspace.on("active-leaf-change", () => this.convertOpenLeaves()));
		this.registerEvent(this.app.metadataCache.on("changed", () => this.convertOpenLeaves()));
		this.app.workspace.onLayoutReady(() => this.convertOpenLeaves());

		// "Show as chat" button in the header of a chat note opened as plain Markdown
		this.registerEvent(this.app.workspace.on("file-open", () => this.addMarkdownActions()));
		this.registerEvent(this.app.workspace.on("layout-change", () => this.addMarkdownActions()));
		this.registerEvent(this.app.workspace.on("layout-change", () => this.markDashboardLeaves()));
		this.registerEvent(this.app.workspace.on("file-open", () => this.markDashboardLeaves()));
		this.registerEvent(this.app.metadataCache.on("changed", () => this.markDashboardLeaves()));
		this.app.workspace.onLayoutReady(() => this.markDashboardLeaves());
	}

	/** Mark leaves whose Markdown source view is a dashboard, replacing a former :has() selector in styles.css. */
	private markDashboardLeaves(): void {
		this.app.workspace.iterateAllLeaves((leaf) => {
			const c = leaf.view.containerEl;
			c.toggleClass("ntsc-dashboard-source", !!c.querySelector(".markdown-source-view.nts-dashboard"));
		});
	}

	onunload(): void {
		stopVaultAccent();
		// Obsidian restores custom views itself when the plugin is updated.
		this.app.workspace.iterateAllLeaves((leaf) => {
			const holder = leaf.view as unknown as { ntscAction?: HTMLElement };
			holder.ntscAction?.remove();
			if (holder.ntscAction) delete holder.ntscAction;
		});
		for (const el of Array.from(activeDocument.querySelectorAll(".ntsc-has-md-action, .ntsc-dashboard-source"))) {
			el.removeClass("ntsc-has-md-action");
			el.removeClass("ntsc-dashboard-source");
		}
	}

	private convertOpenLeaves(): void {
		this.app.workspace.iterateAllLeaves((leaf) => {
			const v = leaf.view;
			if (!(v instanceof MarkdownView) || !v.file) return;
			if (!isChatFile(this.app, v.file)) return;
			if (this.markdownLeaves.get(leaf) === v.file.path) return;
			if (this.converting.has(leaf)) return;
			this.converting.add(leaf);
			const file = v.file;
			const state = leaf.getViewState();
			void leaf.setViewState({ type: CHAT_VIEW, state: { ...(state.state ?? {}), file: file.path } }).finally(() => this.converting.delete(leaf));
		});
	}

	private addMarkdownActions(): void {
		this.app.workspace.iterateAllLeaves((leaf) => {
			const v = leaf.view;
			if (!(v instanceof MarkdownView) || !v.file || !isChatFile(this.app, v.file)) {
				const holder = v as unknown as { ntscAction?: HTMLElement };
				holder.ntscAction?.remove();
				if (holder.ntscAction) delete holder.ntscAction;
				v.containerEl.querySelector(".view-header .view-actions.ntsc-has-md-action")?.removeClass("ntsc-has-md-action");
				if (!(v instanceof ChatView)) {
					v.containerEl.querySelectorAll(".ntsc-chat-only-action, .ntsc-md-action, .ntsc-chat-list-button, .ntsc-header-avatar, .ntsc-profile-button").forEach((e) => e.remove());
				}
				if (v instanceof ChatListView) {
					// The list never owns chat actions. Remove any copied controls left by a previous view.
					for (const action of Array.from(v.containerEl.querySelectorAll<HTMLElement>(".view-header .view-actions [aria-label]"))) {
						const label = action.getAttribute("aria-label");
						if (label === "Chat list" || label === "Show plain Markdown" || label === "Show as chat") action.remove();
					}
				}
				return;
			}
			const holder = v as unknown as { ntscAction?: HTMLElement };
			if (holder.ntscAction && holder.ntscAction.isConnected) { holder.ntscAction.parentElement?.addClass("ntsc-has-md-action"); return; }
			const file = v.file;
			const el = v.addAction("message-circle", "Show as chat", () => void this.showChat(leaf, file));
			el.addClass("ntsc-md-action");
			el.parentElement?.addClass("ntsc-has-md-action");
			holder.ntscAction = el;
		});
	}

	async showMarkdown(leaf: WorkspaceLeaf, file: TFile | null): Promise<void> {
		if (!file) return;
		this.markdownLeaves.set(leaf, file.path);
		await leaf.setViewState({ type: "markdown", state: { file: file.path, mode: "source" } });
		this.addMarkdownActions();
	}

	async showChat(leaf: WorkspaceLeaf, file: TFile): Promise<void> {
		this.markdownLeaves.delete(leaf);
		await leaf.setViewState({ type: CHAT_VIEW, state: { file: file.path } });
	}

	async openChat(file: TFile, leaf?: WorkspaceLeaf): Promise<void> {
		const target = leaf ?? this.app.workspace.getLeaf(false);
		this.markdownLeaves.delete(target);
		await target.setViewState({ type: CHAT_VIEW, state: { file: file.path }, active: true });
		await this.app.workspace.revealLeaf(target);
	}

	async openMe(): Promise<void> {
		const f = this.app.vault.getAbstractFileByPath(ME_PATH);
		if (f instanceof TFile) await this.openChat(f);
		else new Notice("Note to Self/Me.md was not found.");
	}

	async openList(): Promise<void> {
		await this.showList();
		this.refreshListActions();
	}

	private async showList(): Promise<void> {
		const existing = this.app.workspace.getLeavesOfType(LIST_VIEW);
		if (existing.length) { await this.app.workspace.revealLeaf(existing[0]); return; }
		const leaf = this.app.workspace.getLeaf(false);
		await leaf.setViewState({ type: LIST_VIEW, active: true });
		await this.app.workspace.revealLeaf(leaf);
	}

	refreshChat(file: TFile): void {
		for (const leaf of this.app.workspace.getLeavesOfType(CHAT_VIEW)) {
			const view = leaf.view;
			if (view instanceof ChatView && view.file?.path === file.path) view.refreshAppearance();
		}
		for (const leaf of this.app.workspace.getLeavesOfType(LIST_VIEW)) {
			if (leaf.view instanceof ChatListView) void leaf.view.render();
		}
	}

	refreshListActions(): void {
		this.addMarkdownActions();
		// Refresh Obsidian's mirrored native controls after switching between chat and list.
		const native = (this.app as unknown as { nativeChrome?: { post?: () => void } }).nativeChrome;
		try { native?.post?.(); } catch { /* Native chrome refresh is optional. */ }
	}

	newChat(): void {
		new NewChatModal(this.app, this).open();
	}

	reminderAvailable(): boolean {
		const cmds = (this.app as unknown as { commands?: { commands?: Record<string, unknown> } }).commands?.commands;
		return !!cmds && !!cmds["obsidian-reminder-plugin:set-note-reminder"];
	}

	async setReminder(leaf: WorkspaceLeaf, file: TFile): Promise<void> {
		this.app.workspace.setActiveLeaf(leaf, { focus: true });
		const ok = (this.app as unknown as { commands: { executeCommandById(id: string): boolean } }).commands.executeCommandById("obsidian-reminder-plugin:set-note-reminder");
		if (!ok) new Notice("The Reminder plugin is not available.");
		void file;
	}
}
