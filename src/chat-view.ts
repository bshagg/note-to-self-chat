
import { FileView, getLinkpath, Keymap, MarkdownRenderer, Menu, Notice, Platform, TFile, WorkspaceLeaf, normalizePath, setIcon } from "obsidian";
import { LinkSuggest } from "./link-suggest";
import { readTagline } from "./tagline";
import { currentFrontmatter } from "./saved-appearance";
import type NoteToSelfChatPlugin from "./main";
import { KeyboardMotion } from "./keyboard-motion";
import { NewChatModal } from "./chat-editor";
import { applyChatColor } from "./appearance";
import { avatarText, renderFileAvatar } from "./avatar";
import { MessageSegment, appendMessage, cutMessage, deleteMessage, editMessage, formatTimestamp, messages, nextId, parseChat, parseTimestamp, pasteBlock, setPinned } from "./format";
import { bottomNavigationTop, createInsetProbe, paneInsets, ATTACH_DIR, ConfirmModal, EditModal, MoveModal, chatInfo, dayLabel, ensureFolder, isChatFile } from "./common";

export const CHAT_VIEW = "note-to-self-chat-view";

interface Draft { text: string; replyTo: string | null; replyPreview: string; }

function clearHeaderShift(header: HTMLElement): void {
	if (!header.hasAttribute("data-ntsc-shift")) return;
	header.style.removeProperty("translate");
	const original = header.getAttribute("data-ntsc-translate") ?? "";
	if (original) header.style.setProperty("translate", original);
	header.removeAttribute("data-ntsc-shift");
	header.removeAttribute("data-ntsc-translate");
}

const pendingSubpaths = new WeakMap<WorkspaceLeaf, string>();

export class ChatView extends FileView {
	plugin: NoteToSelfChatPlugin;
	private root!: HTMLElement;
	private pinnedEl!: HTMLElement;
	private scrollEl!: HTMLElement;
	private composerEl!: HTMLElement;
	private replyBar!: HTMLElement;
	private inputEl!: HTMLTextAreaElement;
	private fileInput!: HTMLInputElement;
	private renderSeq = 0;
	private lastText = "";
	private atBottom = true;
	private keyboardShown = false;
	private layoutFrame = 0;
	private cancelPress: (() => void) | null = null;
	private insetProbe!: HTMLElement;
	private scrollAnchor: { id: string; offset: number } | null = null;
	private layoutSize = "";
	private themeMode = "";
	private listButton: HTMLButtonElement | null = null;
	private profileBar: HTMLElement | null = null;
	private taglineEl: HTMLButtonElement | null = null;
	private markdownAction: HTMLElement | null = null;
	private messagesEl!: HTMLElement;
	private motion!: KeyboardMotion;
	private motionState: { composer: number; message: number | null; keyboard: boolean; width: number; height: number; rootWidth: number; keyboardHeight: number } | null = null;
	private keyboardTransitionUntil = 0;
	private geometryChangedAt = -1000;
	private linkSuggest: LinkSuggest | null = null;

	constructor(leaf: WorkspaceLeaf, plugin: NoteToSelfChatPlugin) {
		super(leaf);
		this.plugin = plugin;
		this.navigation = true;
	}
	getViewType(): string { return CHAT_VIEW; }
	getIcon(): string { return "message-circle"; }
	getDisplayText(): string {
		if (!this.file) return "Chat";
		const fm = this.app.metadataCache.getFileCache(this.file)?.frontmatter;
		// The picture is drawn once, beside the title, by the header avatar.
		if (this.containerEl.querySelector(".ntsc-profile-bar .ntsc-header-avatar, .view-header .ntsc-header-avatar")) return this.file.basename;
		const emoji = fm ? avatarText(fm) : "";
		return (emoji ? emoji + " " : "") + this.file.basename;
	}
	canAcceptExtension(extension: string): boolean { return extension === "md"; }

	async onOpen(): Promise<void> {
		const c = this.contentEl;
		c.empty();
		c.addClass("ntsc-view");
		this.root = c.createDiv({ cls: "ntsc-root" });
		this.pinnedEl = this.root.createDiv({ cls: "ntsc-pinned" });
		this.scrollEl = this.root.createDiv({ cls: "ntsc-scroll" });
		this.messagesEl = this.scrollEl.createDiv({ cls: "ntsc-messages" });
		this.composerEl = this.root.createDiv({ cls: "ntsc-composer" });
		this.buildComposer();
		this.attachLinkHandlers();
		this.insetProbe = createInsetProbe(this.root);
		this.motion = new KeyboardMotion(this.root, c, this.scrollEl, this.messagesEl, this.composerEl, () => {
			this.keyboardTransitionUntil = 0;
			this.saveScrollAnchor();
		});
		this.scrollEl.addEventListener("scroll", () => {
			const s = this.scrollEl;
			const size = this.root.clientWidth + "x" + this.root.clientHeight;
			if (this.layoutSize && size !== this.layoutSize) { this.scheduleLayout(); return; }
			if (this.motion?.active) {
				if (this.motion.keepBottom) this.atBottom = true;
				else {
					this.atBottom = s.scrollHeight - s.scrollTop - s.clientHeight < 60;
				}
				return;
			}
			this.atBottom = s.scrollHeight - s.scrollTop - s.clientHeight < 60;
			this.saveScrollAnchor();
		});
		this.registerEvent(this.app.vault.on("modify", (f) => { if (this.file && f.path === this.file.path) void this.reload(false); }));
		this.registerEvent(this.app.workspace.on("css-change", () => this.applyHeader()));
		const themeObserver = new MutationObserver(() => {
			const mode = this.containerEl.ownerDocument.body.hasClass("theme-dark") ? "dark" : "light";
			if (mode !== this.themeMode) { this.themeMode = mode; this.applyHeader(); }
		});
		themeObserver.observe(this.containerEl.ownerDocument.body, { attributes: true, attributeFilter: ["class"] });
		this.register(() => themeObserver.disconnect());
		this.registerEvent(this.app.metadataCache.on("changed", (f) => { if (this.file && f.path === this.file.path) this.applyHeader(); }));
		const vv = window.visualViewport;
		if (vv) {
			const upd = () => this.updateKeyboard();
			vv.addEventListener("resize", upd);
			vv.addEventListener("scroll", upd);
			this.register(() => { vv.removeEventListener("resize", upd); vv.removeEventListener("scroll", upd); });
		}
		const doc = this.containerEl.ownerDocument;
		const win = doc.defaultView ?? window;
		const onResize = () => { this.autoGrow(); this.scheduleLayout(); };
		win.addEventListener("resize", onResize);
		this.register(() => win.removeEventListener("resize", onResize));

		const keyboardEvent = () => {
			if (this.layoutFrame) { window.cancelAnimationFrame(this.layoutFrame); this.layoutFrame = 0; }
			this.updateKeyboard();
			win.setTimeout(() => this.scheduleLayout(), 350);
		};
		const show = () => { this.keyboardShown = true; keyboardEvent(); };
		const hide = () => { this.keyboardShown = false; keyboardEvent(); };
		const changed = (e?: Event) => {
			if (e?.type === "transitionend" && (e.target === this.composerEl || e.target === this.messagesEl)) return;
			this.scheduleLayout();
		};
		const geometry = () => {
			this.geometryChangedAt = win.performance.now();
			this.motion?.stop();
			this.keyboardTransitionUntil = 0;
			this.scheduleLayout();
		};
		win.addEventListener("keyboardWillShow", show);
		win.addEventListener("keyboardWillHide", hide);
		win.addEventListener("orientationchange", geometry);
		for (const name of ["focusin", "focusout", "transitionend"]) doc.addEventListener(name, changed, true);
		this.register(() => {
			win.removeEventListener("keyboardWillShow", show);
			win.removeEventListener("keyboardWillHide", hide);
			win.removeEventListener("orientationchange", geometry);
			this.motion?.stop();
			for (const name of ["focusin", "focusout", "transitionend"]) doc.removeEventListener(name, changed, true);
			if (this.layoutFrame) win.cancelAnimationFrame(this.layoutFrame);
			this.layoutFrame = 0;
			this.cancelPress?.();
		});
		const observer = new MutationObserver(() => this.scheduleLayout());
		observer.observe(doc.documentElement, { attributes: true, attributeFilter: ["style", "class"] });
		observer.observe(doc.body, { attributes: true, attributeFilter: ["style", "class"] });
		const appContainer = this.containerEl.closest(".app-container");
		if (appContainer) observer.observe(appContainer, { childList: true });
		const ro = new ResizeObserver(() => this.scheduleLayout());
		ro.observe(this.root);
		this.register(() => { observer.disconnect(); ro.disconnect(); });
		this.registerEvent(this.app.workspace.on("layout-change", changed));

		this.listButton = this.containerEl.createEl("button", {
			cls: "ntsc-chat-list-button",
			attr: { type: "button", "aria-label": "Chat list", title: "Chat list" },
		});
		setIcon(this.listButton, "list");
		this.listButton.addEventListener("click", () => void this.plugin.openList());
		this.containerEl.addClass("ntsc-has-list-button");
		this.ensureProfileBar();
		this.markdownAction = this.addAction("file-text", "Show plain Markdown", () => void this.plugin.showMarkdown(this.leaf, this.file));
		this.markdownAction.addClass("ntsc-chat-only-action");
		this.scheduleLayout();
	}

	private saveScrollAnchor(): void {
		if (!this.scrollEl || !this.scrollEl.isConnected) return;
		const top = this.scrollEl.getBoundingClientRect().top;
		const shift = this.motion?.messagesOffset() ?? 0;
		const row = Array.from(this.scrollEl.querySelectorAll<HTMLElement>(".ntsc-row")).find((r) => r.getBoundingClientRect().bottom - shift > top);
		this.scrollAnchor = row ? { id: row.dataset.id ?? "", offset: row.getBoundingClientRect().top - shift - top } : null;
	}

	private scheduleLayout(): void {
		if (this.layoutFrame) return;
		this.layoutFrame = window.requestAnimationFrame(() => {
			this.layoutFrame = 0;
			this.updateKeyboard();
		});
	}

	async onLoadFile(file: TFile): Promise<void> {
		this.linkSuggest?.close();
		// A leaf showing a chat can be reused to open another note. Non-chat notes go back to the Markdown view.
		if (!isChatFile(this.app, file)) {
			const leaf = this.leaf;
			const state = leaf.getViewState();
			window.setTimeout(() => {
				void leaf.setViewState({ type: "markdown", state: { ...(state.state ?? {}), file: file.path }, active: true }).then(() => {
					// Remove the intermediate chat-view entry so one Back returns to the original chat.
					const history = (leaf as unknown as { history?: { backHistory?: { state?: { type?: string; state?: { file?: string } } }[] } }).history;
					const back = history?.backHistory;
					const last = back?.[back.length - 1];
					if (back && last?.state?.type === CHAT_VIEW && last.state.state?.file === file.path) back.pop();
					const subpath = pendingSubpaths.get(leaf);
					pendingSubpaths.delete(leaf);
					if (subpath) leaf.setEphemeralState({ subpath });
				});
			}, 0);
			return;
		}
		this.motion?.stop();
		this.motionState = null;
		this.keyboardTransitionUntil = 0;
		this.applyHeader();
		const d = this.plugin.drafts.get(file.path);
		this.inputEl.value = d?.text ?? "";
		this.showReply(d ?? null);
		this.autoGrow();
		this.atBottom = true;
		await this.reload(true);
	}

	async onUnloadFile(): Promise<void> {
		this.linkSuggest?.close();
		this.saveDraft();
	}

	refreshAppearance(): void { if (this.root && this.root.isConnected) this.applyHeader(); }
	refreshVaultAccent(): void { if (this.root) this.applyHeader(); }

	private placeListButton(): void {
		const b = this.listButton;
		if (!b || !this.root?.isConnected) return;
		const host = this.containerEl;
		const doc = host.ownerDocument;
		const win = doc.defaultView ?? window;
		const hostRect = host.getBoundingClientRect();
		if (!hostRect.width) return;
		const header = host.querySelector<HTMLElement>(":scope > .view-header");
		const title = header?.querySelector<HTMLElement>(".view-header-title-container");
		const ps = win.getComputedStyle(this.insetProbe);
		const n = (v: string) => parseFloat(v) || 0;
		const mobile = Platform.isMobile;
		const safeLeft = mobile ? n(ps.paddingLeft) : 0;
		const safeTop = mobile ? n(ps.paddingTop) : 0;
		// Follow the same column as the photo button and the messages.
		const composer = this.composerEl;
		const contentLeft = n(this.root.style.getPropertyValue("--ntsc-content-left"));
		const column = composer
			? composer.getBoundingClientRect().left + composer.clientLeft + contentLeft
			: hostRect.left + 12;
		let x = Math.max(Math.max(hostRect.left, safeLeft) + 12, column);
		let y: number;

		if (header && header.getBoundingClientRect().height > 0 && win.getComputedStyle(header).display !== "none") {
			const h = header.getBoundingClientRect();
			// Add to the theme's own position, preserving its margins.
			const applied = n(header.getAttribute("data-ntsc-shift") ?? "");
			const naturalY = h.top - applied + (h.height - 44) / 2;
			const nativeTop = parseFloat(win.getComputedStyle(doc.body).getPropertyValue("--native-header-top"));
			const hasNativeTop = mobile && doc.body.hasClass("has-native-chrome") && Number.isFinite(nativeTop);
			let upper = Math.max(hostRect.top, safeTop);
			// iOS can place the native header above the general safe-area value (unfolded portrait).
			if (hasNativeTop) upper = Math.max(hostRect.top, nativeTop);
			const sideControls = doc.body.hasClass("has-native-bar");
			const nativeTopControls = mobile && doc.body.hasClass("has-native-chrome") && !sideControls;
			// Leave a little extra room near the rounded corner in landscape.
			const landscape = win.innerWidth > win.innerHeight;
			const comfortable = sideControls && landscape && win.innerHeight >= 600 ? 16 : 12;
			let shift = 0;
			if (mobile && !nativeTopControls) {
				shift = Math.max(0, Math.ceil(upper + comfortable - naturalY));
			} else if (mobile && naturalY < upper) {
				shift = Math.max(0, Math.ceil(upper - naturalY));
			}
			if (shift !== applied) {
				clearHeaderShift(header);
				if (shift > 0) {
					header.setAttribute("data-ntsc-translate", header.style.getPropertyValue("translate"));
					// Disable only the header's transition while measuring and shifting.
					header.setAttribute("data-ntsc-shift", String(shift));
					header.style.setProperty("translate", "0 " + shift + "px", "important");
				}
			}
			const moved = header.getBoundingClientRect();
			y = moved.top - shift + n(header.getAttribute("data-ntsc-shift") ?? "") + (moved.height - 44) / 2;
			// Folded iPhone Duo puts Obsidian's sidebar controls in the side rail.
			const sideRail = mobile && doc.body.hasClass("has-native-bar");
			if (!sideRail) {
				for (const control of Array.from(header.querySelectorAll<HTMLElement>(".view-header-left .clickable-icon, .view-header-left button, .view-header-nav-buttons button"))) {
					const r = control.getBoundingClientRect();
					const st = win.getComputedStyle(control);
					if (!r.width || !r.height || st.display === "none") continue;
					const nativeMirror = doc.body.hasClass("has-native-chrome");
					if (st.visibility === "hidden" && !nativeMirror) continue;
					if (r.right <= x - 8 || r.left > hostRect.left + hostRect.width / 2) continue;
					let right = r.right;
					if (nativeMirror && control.hasClass("mod-left-split-toggle")) {
						// Native sidebar button in the unfolded portrait screenshot ends about 69 pt from the left.
						right = Math.max(right, hostRect.left + Math.max(0, safeLeft - hostRect.left) + 69);
					}
					x = Math.max(x, right + 8);
				}
			}
		} else {
			y = this.root.getBoundingClientRect().top;
		}
		if (mobile) {
			const nativeTop = parseFloat(win.getComputedStyle(doc.body).getPropertyValue("--native-header-top"));
			const upper = doc.body.hasClass("has-native-chrome") && Number.isFinite(nativeTop) ? nativeTop : safeTop;
			y = Math.max(y, upper);
		}

		const set = (el: HTMLElement, prop: string, value: string) => {
			if (el.style.getPropertyValue(prop) !== value) el.style.setProperty(prop, value);
		};
		const offsetParent = (b.offsetParent as HTMLElement | null);
		const base = offsetParent ? offsetParent.getBoundingClientRect() : hostRect;
		set(b, "left", (Math.round((x - base.left - (offsetParent?.clientLeft ?? 0) + (offsetParent?.scrollLeft ?? 0)) * 100) / 100) + "px");
		set(b, "top", Math.round(y - base.top - (offsetParent?.clientTop ?? 0) + (offsetParent?.scrollTop ?? 0)) + "px");

		// Some themes start the content a few pixels under the fixed header.
		const overlap = header && header.getBoundingClientRect().height > 0
			? Math.max(0, Math.ceil(y + 44 + 12 - this.root.getBoundingClientRect().top)) : 0;
		set(this.root, "padding-top", overlap + "px");

		this.reserveNativeHeaderSpace();
		if (title) {
			// Reserve horizontal room in Obsidian's title area without adding another row.
			const current = n(title.style.marginLeft);
			const tr = title.getBoundingClientRect();
			const originalLeft = tr.left - current;
			const needed = Math.max(0, Math.ceil(x + 44 + 8 - originalLeft));
			if (needed > 0) set(title, "margin-left", needed + "px");
			else if (title.style.marginLeft) title.style.removeProperty("margin-left");
			// Check the rendered profile targets as well, since themes can center the title.
			for (let i = 0; i < 2; i++) {
				let correction = 0;
				for (const profile of Array.from(header!.querySelectorAll<HTMLElement>(".ntsc-profile-button"))) {
					const r = profile.getBoundingClientRect();
					if (r.width && r.height && r.top < y + 44 && r.bottom > y) {
						correction = Math.max(correction, x + 44 + 8 - r.left);
					}
				}
				if (correction < 0.5) break;
				set(title, "margin-left", Math.ceil(n(title.style.marginLeft) + correction) + "px");
			}
		}
		this.placeProfileBar(x, y);
	}

	private placeProfileBar(listX: number, listY: number): void {
		const bar = this.profileBar;
		if (!bar || !bar.isConnected || !this.root?.isConnected) return;
		const host = this.containerEl;
		const win = host.ownerDocument.defaultView ?? window;
		const hostRect = host.getBoundingClientRect();
		if (!hostRect.width) return;
		const n = (v: string) => parseFloat(v) || 0;
		const contentLeft = n(this.root.style.getPropertyValue("--ntsc-content-left"));
		const contentRight = n(this.root.style.getPropertyValue("--ntsc-content-right"));
		const composer = this.composerEl;
		const columnLeft = composer
			? composer.getBoundingClientRect().left + composer.clientLeft + contentLeft
			: hostRect.left + 12;
		const columnRight = composer
			? composer.getBoundingClientRect().right - composer.clientLeft - contentRight
			: hostRect.right - 12;
		const listRight = listX + 44;
		const minLeft = Math.max(columnLeft, listRight + 8);
		let maxRight = Math.max(minLeft + 88, columnRight);
		const doc = host.ownerDocument;
		const mobile = Platform.isMobile;
		if (mobile && doc.body.hasClass("has-native-chrome") && !doc.body.hasClass("has-native-bar")) {
			const header = host.querySelector<HTMLElement>(":scope > .view-header");
			const actions = header?.querySelector<HTMLElement>(":scope > .view-actions");
			const nativeWidth = parseFloat(win.getComputedStyle(doc.body).getPropertyValue("--native-header-actions-width")) || 0;
			let limit = columnRight;
			if (actions) {
				const ar = actions.getBoundingClientRect();
				if (ar.width > 0 && ar.left > hostRect.left + hostRect.width / 2) limit = Math.min(limit, ar.left - 8);
			}
			if (nativeWidth > 0) limit = Math.min(limit, win.innerWidth - nativeWidth - 8);
			// Unfolded iPhone Duo portrait: the native action pill starts about 143 pt from the right, plus the pill itself.
			// The unfolded portrait action pill can start farther left than the hidden web actions.
			// Profile test placement: the pill begins about 308 pt from the right edge.
			limit = Math.min(limit, win.innerWidth - 308 - 8);
			maxRight = Math.max(minLeft + 44, Math.min(maxRight, limit));
		}
		const avail = Math.max(88, maxRight - minLeft);
		bar.style.maxWidth = Math.round(avail) + "px";
		const nameButton = bar.querySelector<HTMLElement>(".ntsc-profile-name-button");
		if (nameButton) nameButton.style.maxWidth = Math.max(44, Math.round(avail - 46)) + "px";
		const width = Math.min(bar.scrollWidth || bar.getBoundingClientRect().width || 88, avail);
		const center = (minLeft + maxRight) / 2;
		let left = center - width / 2;
		if (left < minLeft) left = minLeft;
		if (left + width > maxRight) left = Math.max(minLeft, maxRight - width);
		const offsetParent = bar.offsetParent as HTMLElement | null;
		const base = offsetParent ? offsetParent.getBoundingClientRect() : hostRect;
		const leftPx = left - base.left - (offsetParent?.clientLeft ?? 0) + (offsetParent?.scrollLeft ?? 0);
		const topPx = listY - base.top - (offsetParent?.clientTop ?? 0) + (offsetParent?.scrollTop ?? 0);
		bar.style.left = (Math.round(leftPx * 100) / 100) + "px";
		bar.style.top = Math.round(topPx) + "px";
		this.placeTagline(minLeft, maxRight);
	}

	private placeTagline(minLeft: number, maxRight: number): void {
		const tag = this.taglineEl;
		const bar = this.profileBar;
		if (!tag || !tag.isConnected || !bar) return;
		const host = this.containerEl;
		const doc = host.ownerDocument;
		const win = doc.defaultView ?? window;
		const avatar = bar.querySelector<HTMLElement>(".ntsc-header-avatar");
		const avatarButton = bar.querySelector<HTMLElement>(".ntsc-profile-avatar-button");
		const name = bar.querySelector<HTMLElement>(".ntsc-profile-name");
		const nameButton = bar.querySelector<HTMLElement>(".ntsc-profile-name-button");
		if (!avatar || !avatarButton || !name || !nameButton) return;
		const ab = avatarButton.getBoundingClientRect(), nb = nameButton.getBoundingClientRect();
		const ar = avatar.getBoundingClientRect(), nr = name.getBoundingClientRect();
		const br = bar.getBoundingClientRect();
		// Center beneath the visible picture and name as a single pair.
		const pairLeft = ar.width ? ar.left : ab.left;
		const pairRight = nr.width ? Math.min(nr.right, nb.right) : nb.right;
		const pairCenter = (pairLeft + pairRight) / 2;

		let right = maxRight;
		const header = host.querySelector<HTMLElement>(":scope > .view-header");
		if (Platform.isMobile && !doc.body.hasClass("has-native-bar")) {
			const actions = header?.querySelector<HTMLElement>(":scope > .view-actions");
			if (actions) {
				const r = actions.getBoundingClientRect();
				if (r.width && r.left > host.getBoundingClientRect().left + host.clientWidth / 2) right = Math.min(right, r.left - 8);
			}
		}
		const nameSize = parseFloat(win.getComputedStyle(nameButton).fontSize) || 16;
		tag.style.fontSize = Math.min(13, Math.max(12, nameSize - 2)) + "px";
		const available = Math.max(44, right - minLeft);
		tag.style.maxWidth = Math.floor(available) + "px";
		tag.style.removeProperty("width");
		const width = Math.min(Math.floor(available), Math.ceil(tag.getBoundingClientRect().width));
		tag.style.width = width + "px";
		let left = pairCenter - width / 2;
		if (left < minLeft) left = minLeft;
		if (left + width > right) left = Math.max(minLeft, right - width);
		// The picture is 34 px inside a 44 px button; start just below the picture and name.
		const top = br.top + 41;
		const parent = tag.offsetParent as HTMLElement | null;
		const base = (parent ?? host).getBoundingClientRect();
		tag.style.left = (Math.round((left - base.left - (parent?.clientLeft ?? 0) + (parent?.scrollLeft ?? 0)) * 100) / 100) + "px";
		tag.style.top = Math.round(top - base.top - (parent?.clientTop ?? 0) + (parent?.scrollTop ?? 0)) + "px";

		let contentTop = tag.getBoundingClientRect().bottom + 8;
		if (Platform.isMobile && doc.body.hasClass("has-native-chrome") && !doc.body.hasClass("has-native-bar") && header) {
			const hr = header.getBoundingClientRect();
			if (hr.height && win.getComputedStyle(header).display !== "none") contentTop = Math.max(contentTop, hr.bottom + 4);
		}
		const current = parseFloat(this.root.style.paddingTop) || 0;
		const needed = Math.max(current, Math.ceil(contentTop - this.root.getBoundingClientRect().top));
		if (needed !== current) this.root.style.setProperty("padding-top", needed + "px");
	}

	private removeChatActions(): void {
		this.listButton?.remove();
		this.listButton = null;
		this.profileBar?.remove();
		this.profileBar = null;
		this.taglineEl?.remove();
		this.taglineEl = null;
		this.markdownAction?.remove();
		this.markdownAction = null;
		this.containerEl.removeClass("ntsc-has-list-button");
		this.containerEl.querySelector<HTMLElement>(".view-header-title-container")?.style.removeProperty("margin-left");
		const header = this.containerEl.querySelector<HTMLElement>(":scope > .view-header");
		if (header) clearHeaderShift(header);
	}

	async onClose(): Promise<void> {
		this.linkSuggest?.destroy();
		this.linkSuggest = null;
		this.removeChatActions();
		this.motion?.stop();
		this.motionState = null;
		this.saveDraft();
		this.containerEl.querySelectorAll(".ntsc-profile-button, .ntsc-header-avatar, .ntsc-profile-bar").forEach((e) => e.remove());
		this.profileBar = null;
		const titleHeader = this.containerEl.querySelector<HTMLElement>(".view-header .ntsc-profile-header");
		titleHeader?.removeClass("ntsc-profile-header");
		titleHeader?.style.removeProperty("margin-right");
		this.contentEl.empty();
	}

	preserveDraft(): void { this.saveDraft(); }

	private saveDraft(): void {
		if (!this.file || !this.inputEl) return;
		const prev = this.plugin.drafts.get(this.file.path);
		const text = this.inputEl.value;
		if (!text && !prev?.replyTo) this.plugin.drafts.delete(this.file.path);
		else this.plugin.drafts.set(this.file.path, { text, replyTo: prev?.replyTo ?? null, replyPreview: prev?.replyPreview ?? "" });
	}

	private editor: NewChatModal | null = null;

	private openEditor(): void {
		const file = this.file;
		if (!file || !isChatFile(this.app, file)) return;
		if (this.editor && this.editor.containerEl.isConnected) return;
		this.saveScrollAnchor();
		this.saveDraft();
		this.editor = new NewChatModal(this.app, this.plugin, file);
		this.editor.open();
	}

	private ensureProfileBar(): HTMLElement {
		if (this.profileBar?.isConnected) return this.profileBar;
		this.containerEl.querySelectorAll(":scope > .ntsc-profile-bar").forEach((e) => e.remove());
		const bar = this.containerEl.createDiv({ cls: "ntsc-profile-bar", attr: { "data-ntsc-owned": "profile" } });
		this.profileBar = bar;
		return bar;
	}

	private makeProfileButton(cls: string): HTMLButtonElement {
		const button = createEl("button", { cls: "ntsc-profile-button " + cls, attr: { type: "button", "aria-haspopup": "dialog" } });
		button.addEventListener("click", (e) => {
			e.preventDefault();
			e.stopPropagation();
			this.openEditor();
		});
		button.addEventListener("pointerdown", () => button.addClass("is-pressed"));
		for (const type of ["pointerup", "pointercancel", "pointerleave", "blur"]) {
			button.addEventListener(type, () => {
				if (type === "pointerup") button.ownerDocument.defaultView?.setTimeout(() => button.removeClass("is-pressed"), 100);
				else button.removeClass("is-pressed");
			});
		}
		button.addEventListener("mousedown", (e) => e.preventDefault());
		return button;
	}

	private applyHeader(): void {
		if (!this.file) return;
		const fm = currentFrontmatter(this.file, this.app.metadataCache.getFileCache(this.file)?.frontmatter);
		applyChatColor(this.root, fm["color"]);
		// Picture and name live in a bar this view owns, outside Obsidian's header.
		// Native chrome can hide, fade, or rebuild the view header without taking them with it.
		this.containerEl.querySelectorAll(".view-header .ntsc-profile-button, .view-header .ntsc-header-avatar").forEach((e) => e.remove());
		const titleHeader = this.containerEl.querySelector<HTMLElement>(".view-header .view-header-title-container");
		titleHeader?.addClass("ntsc-profile-header");
		const bar = this.ensureProfileBar();
		let profile = bar.querySelector<HTMLButtonElement>(":scope > .ntsc-profile-avatar-button");
		let nameButton = bar.querySelector<HTMLButtonElement>(":scope > .ntsc-profile-name-button");
		if (!profile) {
			profile = this.makeProfileButton("ntsc-profile-avatar-button");
			profile.createSpan({ cls: "ntsc-avatar ntsc-header-avatar", attr: { "aria-hidden": "true" } });
			bar.prepend(profile);
		}
		if (!nameButton) {
			nameButton = this.makeProfileButton("ntsc-profile-name-button");
			nameButton.createSpan({ cls: "ntsc-profile-name" });
			bar.appendChild(nameButton);
		}
		if (bar.firstElementChild !== profile) bar.prepend(profile);
		if (profile.nextElementSibling !== nameButton) bar.appendChild(nameButton);
		const avatar = profile.querySelector<HTMLElement>(".ntsc-avatar")!;
		renderFileAvatar(this.app, avatar, this.file);
		profile.toggleClass("ntsc-has-emoji-avatar", avatar.hasClass("is-emoji"));
		for (const c of Array.from(this.containerEl.querySelectorAll<HTMLElement>(".view-header .view-header-title-container"))) {
			c.toggleClass("ntsc-has-header-avatar", !!c.querySelector(".ntsc-header-avatar"));
		}
		nameButton.querySelector<HTMLElement>(".ntsc-profile-name")!.setText(this.file.basename);
		const tagline = readTagline(fm["tagline"]);
		if (tagline) {
			if (!this.taglineEl?.isConnected) {
				this.containerEl.querySelectorAll(":scope > .ntsc-profile-tagline").forEach((e) => e.remove());
				const tag = this.containerEl.createEl("button", { cls: "ntsc-profile-tagline", attr: { type: "button", "aria-haspopup": "dialog", "data-ntsc-owned": "tagline" } });
				tag.createSpan({ cls: "ntsc-profile-tagline-text" });
				tag.addEventListener("click", (e) => { e.preventDefault(); e.stopPropagation(); this.openEditor(); });
				tag.addEventListener("mousedown", (e) => e.preventDefault());
				this.taglineEl = tag;
			}
			const text = this.taglineEl.querySelector<HTMLElement>(".ntsc-profile-tagline-text")!;
			if (text.textContent !== tagline) text.setText(tagline);
			this.taglineEl.setAttribute("aria-label", "Edit chat " + this.file.basename + ": " + tagline);
			this.taglineEl.setAttribute("title", tagline);
		} else {
			this.taglineEl?.remove();
			this.taglineEl = null;
		}
		const label = "Edit chat " + this.file.basename;
		for (const button of [profile, nameButton]) {
			button.setAttribute("aria-label", label);
			button.setAttribute("title", label);
		}
		(this.leaf as unknown as { updateHeader?: () => void }).updateHeader?.();
		this.placeListButton();
		const v = this as unknown as { moreButton?: { setMenuVersion?: (version: string) => void } };
		v.moreButton?.setMenuVersion?.(JSON.stringify({ file: this.file.path, pinned: fm["pinned"] === true, reminder: this.plugin.reminderAvailable() }));
	}

	private motionSnapshot(): NonNullable<ChatView["motionState"]> {
		const win = this.root.ownerDocument.defaultView ?? window;
		const doc = this.root.ownerDocument;
		const row = this.composerEl.querySelector<HTMLElement>(".ntsc-composer-row") ?? this.composerEl;
		const rows = this.messagesEl.querySelectorAll<HTMLElement>(".ntsc-row");
		const last = rows.length ? rows[rows.length - 1] : null;
		const kh = parseFloat(win.getComputedStyle(doc.documentElement).getPropertyValue("--keyboard-height")) ||
			parseFloat(win.getComputedStyle(doc.body).getPropertyValue("--keyboard-height")) || 0;
		return {
			composer: row.getBoundingClientRect().top - (this.motion?.composerOffset() ?? 0),
			message: last ? last.getBoundingClientRect().bottom - (this.motion?.messagesOffset() ?? 0) : null,
			keyboard: this.root.hasClass("is-keyboard-open"),
			width: win.innerWidth,
			height: win.innerHeight,
			rootWidth: this.root.clientWidth,
			keyboardHeight: kh,
		};
	}

	private rememberStaticMotion(): void {
		if (!this.motionState || !this.root?.isConnected || this.motion?.active || this.layoutFrame) return;
		const next = this.motionSnapshot();
		const prev = this.motionState;
		if (next.keyboard === prev.keyboard && next.keyboardHeight === prev.keyboardHeight &&
			next.width === prev.width && next.height === prev.height) this.motionState = next;
	}

	private updateKeyboard(): void {
		this.updateKeyboardLayout();
		this.placeListButton();
		this.reserveNativeHeaderSpace();
	}

	/** Keep the profile buttons and the breadcrumb left of iOS's native action pill. */
	private reserveNativeHeaderSpace(): void {
		const host = this.containerEl;
		const doc = host.ownerDocument;
		const win = doc.defaultView ?? window;
		const header = host.querySelector<HTMLElement>(":scope > .view-header");
		const title = header?.querySelector<HTMLElement>(".view-header-title-container.ntsc-profile-header");
		if (!header || !title) return;
		let needed = 0;
		if (Platform.isMobile && doc.body.hasClass("has-native-chrome") && !doc.body.hasClass("has-native-bar")) {
			// Obsidian publishes the width its native action pill reserves in the header.
			const actions = header.querySelector<HTMLElement>(":scope > .view-actions");
			const nativeWidth = parseFloat(win.getComputedStyle(doc.body).getPropertyValue("--native-header-actions-width")) || 0;
			let limit: number;
			if (actions && nativeWidth > 0) {
				limit = win.innerWidth - nativeWidth;
			} else {
				// Measured on the unfolded iPhone Duo in portrait: the pill ends about 143 pt from the right.
				limit = win.innerWidth - 143 - 3 * 55;
			}
			const current = parseFloat(title.style.marginRight) || 0;
			const r = title.getBoundingClientRect();
			const originalRight = r.right + current;
			needed = Math.max(0, Math.ceil(originalRight - (limit - 8)));
		}
		const value = needed > 0 ? needed + "px" : "";
		if (title.style.marginRight !== value) {
			if (value) title.style.setProperty("margin-right", value, "important");
			else title.style.removeProperty("margin-right");
		}
	}

	private updateKeyboardLayout(): void {
		if (!this.root || !this.root.isConnected || !this.composerEl) return;
		const prev = this.motionState;
		const win = this.root.ownerDocument.defaultView ?? window;
		const composerOffset = this.motion?.composerOffset() ?? 0;
		const messagesOffset = this.motion?.messagesOffset() ?? 0;
		const wasAnimating = !!this.motion?.active;
		const keepBottom = this.atBottom;

		this.layoutKeyboard();

		if (!this.root.getBoundingClientRect().width) return;
		const keyboard = this.root.hasClass("is-keyboard-open");
		const now = win.performance.now();
		const changed = !!prev && prev.keyboard !== keyboard;
		const doc = this.root.ownerDocument;
		const kh = parseFloat(win.getComputedStyle(doc.documentElement).getPropertyValue("--keyboard-height")) ||
			parseFloat(win.getComputedStyle(doc.body).getPropertyValue("--keyboard-height")) || 0;
		const heightChanged = !!prev && Platform.isMobile && prev.keyboardHeight !== kh;
		const geometryChanged = !!prev && (
			Math.abs(prev.width - win.innerWidth) > 1 ||
			now - this.geometryChangedAt < 100 ||
			(Math.abs(prev.height - win.innerHeight) > 1 && !changed && !heightChanged && now > this.keyboardTransitionUntil) ||
			(Math.abs(prev.rootWidth - this.root.clientWidth) > 1 && !changed && !heightChanged)
		);

		if (!prev || geometryChanged || !Platform.isMobile) {
			if (wasAnimating) this.motion.stop();
			this.keyboardTransitionUntil = 0;
			this.motionState = this.motionSnapshot();
			return;
		}

		if (changed || heightChanged || (wasAnimating && now <= this.keyboardTransitionUntil)) {
			if (changed || heightChanged) this.keyboardTransitionUntil = now + 450;
			if (keepBottom && (changed || heightChanged)) {
				this.atBottom = true;
				this.scrollEl.scrollTop = this.scrollEl.scrollHeight;
			}
			const next = this.motionSnapshot();
			const composerChanged = Math.abs(next.composer - prev.composer) >= 1;
			const messageChanged = next.message !== null && prev.message !== null && Math.abs(next.message - prev.message) >= 1;

			if (composerChanged || (!wasAnimating && messageChanged && keepBottom)) {
				const reduced = win.matchMedia("(prefers-reduced-motion: reduce)").matches;
				if (reduced) {
					this.motion.stop();
				} else {
					const fromComposer = prev.composer + composerOffset - next.composer;
					let fromMessages = 0;
					if (keepBottom && prev.message !== null && next.message !== null) {
						fromMessages = prev.message + messagesOffset - next.message;
					} else if (wasAnimating) {
						fromMessages = messagesOffset;
					}

					// Stop the old geometry first so a new expansion is measured from final layout.
					// Preserve current scroll; restart immediately before the browser paints.
					const sameDirection = !changed && wasAnimating;
					if (wasAnimating && (changed || heightChanged || composerChanged)) {
						this.motion.keepBottom = keepBottom;
						this.motion.stop();
						if (keepBottom) this.scrollEl.scrollTop = this.scrollEl.scrollHeight;
					}
					this.motion.keepBottom = keepBottom;
					this.motion.start(fromComposer, fromMessages, keyboard, sameDirection);
				}
			}
			this.motionState = this.motionSnapshot();
			return;
		}
		if (!wasAnimating) this.motionState = this.motionSnapshot();
	}

	private layoutKeyboard(): void {
		if (!this.root || !this.root.isConnected || !this.composerEl) return;
		const doc = this.containerEl.ownerDocument;
		const vv = window.visualViewport;
		const rect = this.root.getBoundingClientRect();
		if (!rect.width || !rect.height) return;
		const overlap = vv ? Math.max(0, rect.bottom - (vv.offsetTop + vv.height)) : 0;
		const kb = overlap > 40 ? overlap : 0;
		const bodyStyle = getComputedStyle(doc.body);
		const cssPx = (name: string, fallback = 0): number => {
			const n = parseFloat(bodyStyle.getPropertyValue(name));
			return Number.isFinite(n) ? n : fallback;
		};
		const keyboardHeight = cssPx("--keyboard-height") || parseFloat(getComputedStyle(doc.documentElement).getPropertyValue("--keyboard-height")) || 0;
		const keyboardOpen = Platform.isMobile && (keyboardHeight > 0 || this.keyboardShown || (kb > 0 && doc.activeElement === this.inputEl));
		this.root.style.setProperty("--ntsc-kb", kb + "px");
		this.root.toggleClass("is-keyboard-open", keyboardOpen);

		let right = 0, left = 0, bottom = 0;
		const gap = 8;
		const composer = this.composerEl;
		// Normal content box inside the composer, before the extra avoidance spacing.
		const shifted = composer.getBoundingClientRect();
		const motionOffset = this.motion?.composerOffset() ?? 0;
		const c = {
			left: shifted.left, right: shifted.right, width: shifted.width, height: shifted.height,
			top: shifted.top - motionOffset, bottom: shifted.bottom - motionOffset,
		};
		const sizeKey = this.root.clientWidth + "x" + this.root.clientHeight;
		const resized = this.layoutSize !== "" && this.layoutSize !== sizeKey;
		this.layoutSize = sizeKey;
		const anchor = this.scrollAnchor;
		const keepBottom = this.atBottom;
		const short = rect.height - kb < 320;
		this.root.toggleClass("is-short", short);
		const insets = paneInsets(this.root, this.insetProbe);
		const safeBottom = keyboardOpen ? 0 : insets.bottom;
		const baseBottom = Platform.isMobile ? (short ? 4 : 6) + safeBottom : 30;
		const available = c.width - insets.left - insets.right;
		const edge = 12;
		const centering = Math.max(0, (available - 760) / 2);
		const baseLeft = edge + insets.left + centering;
		const baseRight = edge + insets.right + centering;
		this.root.style.setProperty("--ntsc-content-left", (insets.left + centering + edge) + "px");
		this.root.style.setProperty("--ntsc-content-right", (insets.right + centering + edge) + "px");
		this.autoGrow();
		const row = composer.querySelector<HTMLElement>(".ntsc-composer-row");
		const rowHeight = row?.getBoundingClientRect().height || 44;
		const end = c.bottom - baseBottom;
		const replyHeight = this.replyBar && this.replyBar.getBoundingClientRect().height ? this.replyBar.getBoundingClientRect().height : 0;
		const top = end - rowHeight - replyHeight;

		type Obstacle = { left: number; right: number; top: number; bottom: number };
		const obstacles: { o: Obstacle; above: boolean }[] = [];
		// Native chrome mirrors web controls; measure the web counterpart even when iOS hides it.
		const visible = (e: HTMLElement, nativeMirror = false): boolean => {
			if (!e.isConnected) return false;
			const r = e.getBoundingClientRect();
			if (r.width <= 0 || r.height <= 0) return false;
			for (let n: HTMLElement | null = e; n; n = n.parentElement) {
				const st = getComputedStyle(n);
				if (st.display === "none" || Number(st.opacity) === 0) return false;
				if (st.visibility === "hidden" && !nativeMirror) return false;
			}
			return true;
		};
		const avoid = (o: Obstacle, preferAbove = false): void => {
			const l = c.left + baseLeft, r = c.right - baseRight;
			obstacles.push({ o, above: preferAbove || (o.right - o.left) > (r - l) * 0.5 });
		};

		if (Platform.isMobile) {
			const nativeChrome = doc.body.hasClass("has-native-chrome");
			for (const e of Array.from(doc.querySelectorAll<HTMLElement>(".mobile-toolbar"))) {
				const floating = e.querySelector<HTMLElement>(".mobile-toolbar-floating-options");
				if (!keyboardOpen) continue;
				const list = e.querySelector<HTMLElement>(".mobile-toolbar-options-list-container");
				const hasList = !!list && visible(list, nativeChrome) && list.querySelectorAll(".mobile-toolbar-option:not([hidden])").length > 0;
				if (floating && visible(floating)) {
					avoid(floating.getBoundingClientRect());
				}
				if (hasList && list) avoid(list.getBoundingClientRect(), !doc.body.hasClass("has-trailing-rail") && !doc.body.hasClass("has-leading-rail"));
				if (!floating && !hasList) {
					const oldList = e.querySelector<HTMLElement>(".mobile-toolbar-options-container");
					if (oldList && visible(oldList) && oldList.querySelector(".mobile-toolbar-option")) avoid(oldList.getBoundingClientRect(), true);
				}
			}
			// When the keyboard is closed, reserve space for either the web or the native bottom navigation.
			if (!keyboardOpen) {
				const navTop = bottomNavigationTop(this.insetProbe);
				if (navTop !== null) {
					bottom = Math.max(bottom, 0, Math.min(c.bottom, end) - (navTop - gap));
				}
				for (const nav of Array.from(doc.querySelectorAll<HTMLElement>(".mobile-navbar"))) {
					if (doc.body.hasClass("is-hidden-nav") || doc.body.hasClass("has-native-bar") || !visible(nav)) continue;
					const n = nav.getBoundingClientRect();
					avoid(n, true);
				}
			}
		}
		if (Platform.isMobile) {
			const l = c.left + baseLeft, r = c.right - baseRight;
			const overlaps = (o: Obstacle, shift: number): boolean =>
				!(o.right <= l || o.left >= r || o.bottom + gap <= top - shift || o.top - gap >= end - shift);
			for (const { o, above } of obstacles) {
				if (above && overlaps(o, 0)) bottom = Math.max(bottom, end - o.top + gap);
			}
			for (const { o, above } of obstacles) {
				if (above || !overlaps(o, bottom)) continue;
				if ((o.left + o.right) / 2 >= (c.left + c.right) / 2) right = Math.max(right, r - o.left + gap);
				else left = Math.max(left, o.right - l + gap);
			}
			const measuredX = Array.from(doc.querySelectorAll<HTMLElement>(".mobile-toolbar-floating-options")).some((e) => visible(e));
			if (keyboardOpen && !measuredX) {
				// iOS draws the same toolbar:keyboard button natively; its web counterpart is hidden.
				const native = doc.body.hasClass("has-native-chrome");
				const size = Math.max(cssPx("--touch-size-m", 44), native ? Math.max(52, cssPx("--native-button-size", 52)) : 44);
				// If a full editing toolbar already moved the composer above the keyboard controls,
				// no additional horizontal space is needed.
				if (bottom < size + gap) {
					// Native X sits near the right edge of the usable screen.
					const xRight = c.right - insets.right - 8;
					const xLeft = xRight - size;
					right = Math.max(right, Math.max(0, r - xLeft + gap));
				}
			}
		}
		const before = [this.root.style.getPropertyValue("--ntsc-avoid-left"), this.root.style.getPropertyValue("--ntsc-avoid-right"), this.root.style.getPropertyValue("--ntsc-avoid-bottom")].join("|");
		this.composerEl.style.paddingLeft = (baseLeft + Math.ceil(left)) + "px";
		this.composerEl.style.paddingRight = (baseRight + Math.ceil(right)) + "px";
		if (Platform.isMobile) this.composerEl.style.paddingBottom = (baseBottom + Math.ceil(bottom)) + "px";
		this.root.style.setProperty("--ntsc-avoid-left", Math.ceil(left) + "px");
		this.root.style.setProperty("--ntsc-avoid-right", Math.ceil(right) + "px");
		this.root.style.setProperty("--ntsc-avoid-bottom", Math.ceil(bottom) + "px");
		const after = [this.root.style.getPropertyValue("--ntsc-avoid-left"), this.root.style.getPropertyValue("--ntsc-avoid-right"), this.root.style.getPropertyValue("--ntsc-avoid-bottom")].join("|");
		this.root.toggleClass("has-bottom-nav", Platform.isMobile && !keyboardOpen && (bottom > 0));
		if (resized || (before !== after && !keepBottom)) {
			if (keepBottom) this.scrollToBottom();
			else if (anchor) {
				const row = Array.from(this.scrollEl.querySelectorAll<HTMLElement>(".ntsc-row")).find((r) => r.dataset.id === anchor.id);
				if (row) {
					const delta = row.getBoundingClientRect().top - (this.motion?.messagesOffset() ?? 0) - this.scrollEl.getBoundingClientRect().top - anchor.offset;
					this.scrollEl.scrollTop += delta;
				}
			}
		} else if (before !== after && this.atBottom) this.scrollToBottom();
	}

	private buildComposer(): void {
		this.replyBar = this.composerEl.createDiv({ cls: "ntsc-reply-bar" });
		this.replyBar.hide();
		const row = this.composerEl.createDiv({ cls: "ntsc-composer-row" });
		const attach = row.createEl("button", { cls: "ntsc-icon-btn ntsc-attach", attr: { "aria-label": "Attach photo", type: "button" } });
		setIcon(attach, "image-plus");
		this.fileInput = row.createEl("input", { cls: "ntsc-file-input", attr: { type: "file", accept: "image/*", multiple: "true" } });
		attach.addEventListener("click", () => this.fileInput.click());
		this.fileInput.addEventListener("change", () => {
			const files = Array.from(this.fileInput.files ?? []);
			this.fileInput.value = "";
			if (files.length) void this.addImages(files);
		});
		this.inputEl = row.createEl("textarea", { cls: "ntsc-input", attr: { rows: "1", placeholder: "Message", "aria-label": "Message", enterkeyhint: "enter" } });
		this.inputEl.addEventListener("input", () => { this.autoGrow(); this.saveDraft(); });
		this.inputEl.addEventListener("keydown", (e) => {
			if (e.key === "Enter" && !e.shiftKey && !e.isComposing && !Platform.isMobile) { e.preventDefault(); void this.send(); }
		});
		this.inputEl.addEventListener("paste", (e) => {
			const items = Array.from(e.clipboardData?.items ?? []);
			const imgs = items.filter((i) => i.kind === "file" && i.type.startsWith("image/")).map((i) => i.getAsFile()).filter((f): f is File => !!f);
			if (imgs.length) { e.preventDefault(); void this.addImages(imgs); }
		});
		this.inputEl.addEventListener("focus", () => { window.setTimeout(() => { this.updateKeyboard(); if (this.atBottom) this.scrollToBottom(); }, 300); });
		const send = row.createEl("button", { cls: "ntsc-icon-btn ntsc-send", attr: { "aria-label": "Send", type: "button" } });
		setIcon(send, "arrow-up");
		send.addEventListener("click", () => void this.send());
		this.linkSuggest = new LinkSuggest(this.app, this.inputEl, () => this.file?.path ?? "", () => this.composerEl, () => this.scope ?? null);
	}

	private markLinks(scope: HTMLElement = this.scrollEl): void {
		const source = this.file?.path;
		if (!source) return;
		scope.querySelectorAll<HTMLElement>("a.internal-link").forEach((a) => {
			const href = a.getAttribute("data-href") || a.getAttribute("href") || "";
			const path = getLinkpath(href);
			const resolved = !path || !!this.app.metadataCache.getFirstLinkpathDest(path, source);
			a.toggleClass("is-unresolved", !resolved);
		});
		scope.querySelectorAll<HTMLElement>(".internal-embed").forEach((embed) => {
			const src = embed.getAttribute("src") || "";
			if (!src) return;
			const path = getLinkpath(src);
			embed.toggleClass("is-unresolved", !!path && !this.app.metadataCache.getFirstLinkpathDest(path, source));
		});
	}

	private prepareLinks(scope: HTMLElement): void {
		this.markLinks(scope);
		scope.querySelectorAll<HTMLElement>(".internal-embed.markdown-embed").forEach((embed) => {
			if (embed.querySelector(":scope > .ntsc-embed-link")) return;
			const src = embed.getAttribute("src") || "";
			if (!src) return;
			const a = createEl("a", { cls: "internal-link ntsc-embed-link", text: embed.getAttribute("alt") || src, attr: { href: src, "data-href": src } });
			embed.prepend(a);
		});
	}

	private attachLinkHandlers(): void {
		const root = this.root;
		root.addEventListener("click", (e) => {
			if (e.button !== 0) return;
			this.followLink(e);
		});
		root.addEventListener("auxclick", (e) => {
			if (e.button === 1) this.followLink(e);
		});
		this.registerEvent(this.app.metadataCache.on("resolved", () => this.markLinks()));
	}

	private followLink(e: MouseEvent): void {
		const file = this.file;
		if (!file) return;
		const target = e.target as Element | null;
		if (!target || typeof target.closest !== "function" || !this.scrollEl.contains(target)) return;
		const a = target.closest<HTMLElement>("a.internal-link, a.external-link, a[href]");
		const missingEmbed = !a ? target.closest<HTMLElement>(".internal-embed.is-unresolved") : null;
		if (!a && !missingEmbed) return;
		const href = a ? (a.getAttribute("data-href") || a.getAttribute("href") || "") : (missingEmbed!.getAttribute("src") || "");
		if (!href) return;
		const internal = !!missingEmbed || !!a?.classList.contains("internal-link");
		// Footnote jumps inside the rendered message can keep their normal behavior.
		if (!internal && href.startsWith("#")) return;
		e.preventDefault();
		e.stopPropagation();
		this.linkSuggest?.close();
		if (internal) {
			this.saveDraft();
			this.inputEl.blur();
			const hash = href.indexOf("#");
			const dest = this.app.metadataCache.getFirstLinkpathDest(getLinkpath(href), file.path);
			if (hash >= 0 && dest && !isChatFile(this.app, dest)) pendingSubpaths.set(this.leaf, href.slice(hash));
			else pendingSubpaths.delete(this.leaf);
			const mod = Keymap.isModEvent(e);
			const source = file.path;
			let action: Promise<void>;
			if (mod) action = this.app.workspace.openLinkText(href, source, mod);
			else {
				this.app.workspace.setActiveLeaf(this.leaf);
				action = this.app.workspace.openLinkText(href, source, false);
			}
			void action.catch(() => { new Notice("Could not open this link."); });
			return;
		}
		if (/^(https?:|mailto:|tel:|obsidian:)/i.test(href)) {
			const mod = Keymap.isModEvent(e);
			this.root.ownerDocument.defaultView?.open(href, typeof mod === "string" && mod ? mod : "", "noopener");
		} else new Notice("Could not open this link.");
	}

	private autoGrow(): void {
		const el = this.inputEl;
		el.style.removeProperty("height");
		const rootHeight = this.root?.clientHeight || window.innerHeight;
		const max = rootHeight < 320 ? Math.max(44, Math.min(88, Math.floor(rootHeight * 0.3))) : 160;
		el.style.height = Math.min(el.scrollHeight, max) + "px";
	}

	private showReply(d: Draft | null): void {
		this.replyBar.empty();
		if (!d || !d.replyTo) { this.replyBar.hide(); return; }
		this.replyBar.show();
		this.replyBar.createSpan({ cls: "ntsc-reply-text", text: "Replying to: " + d.replyPreview });
		const x = this.replyBar.createEl("button", { cls: "ntsc-icon-btn ntsc-reply-cancel", attr: { "aria-label": "Cancel reply", type: "button" } });
		setIcon(x, "x");
		x.addEventListener("click", () => {
			if (!this.file) return;
			const cur = this.plugin.drafts.get(this.file.path);
			this.plugin.drafts.set(this.file.path, { text: this.inputEl.value, replyTo: null, replyPreview: "" });
			void cur;
			this.showReply(null);
		});
	}

	private async send(): Promise<void> {
		const file = this.file;
		if (!file) return;
		const text = this.inputEl.value.replace(/\s+$/, "");
		if (!text.trim()) return;
		const draft = this.plugin.drafts.get(file.path);
		const replyTo = draft?.replyTo ?? null;
		this.inputEl.value = "";
		this.plugin.drafts.delete(file.path);
		this.showReply(null);
		this.autoGrow();
		try {
			await this.app.vault.process(file, (data) => {
				const doc = parseChat(data);
				return appendMessage(data, { id: nextId(doc), author: "Me", timestamp: formatTimestamp(new Date()), body: text, replyTo });
			});
		} catch {
			this.inputEl.value = text;
			new Notice("Could not send the message.");
		}
		this.atBottom = true;
		await this.reload(true);
		this.inputEl.focus();
	}

	private async addImages(files: File[]): Promise<void> {
		const file = this.file;
		if (!file) return;
		await ensureFolder(this.app, ATTACH_DIR);
		const links: string[] = [];
		for (const f of files) {
			const ext = (f.name.split(".").pop() || "png").toLowerCase().replace(/[^a-z0-9]/g, "") || "png";
			const stamp = formatTimestamp(new Date()).replace(/[. :]/g, "");
			let name = "IMG-" + stamp + "-" + Math.random().toString(36).slice(2, 6) + "." + (ext === "jpeg" ? "jpg" : ext);
			let path = normalizePath(ATTACH_DIR + "/" + name);
			let n = 1;
			while (this.app.vault.getAbstractFileByPath(path)) { path = normalizePath(ATTACH_DIR + "/" + name.replace(/\.(\w+)$/, "-" + n++ + ".$1")); }
			const data = await f.arrayBuffer();
			await this.app.vault.createBinary(path, data);
			links.push("![[" + path + "]]");
		}
		const caption = this.inputEl.value.replace(/\s+$/, "");
		const body = (caption ? caption + "\n" : "") + links.join("\n");
		const draft = this.plugin.drafts.get(file.path);
		this.inputEl.value = "";
		this.plugin.drafts.delete(file.path);
		this.showReply(null);
		this.autoGrow();
		await this.app.vault.process(file, (data) => appendMessage(data, { id: nextId(parseChat(data)), author: "Me", timestamp: formatTimestamp(new Date()), body, replyTo: draft?.replyTo ?? null }));
		this.atBottom = true;
		await this.reload(true);
	}

	async reload(force: boolean): Promise<void> {
		const file = this.file;
		if (!file) return;
		const text = await this.app.vault.read(file);
		if (!force && text === this.lastText) return;
		this.lastText = text;
		await this.render(text);
	}

	private async render(text: string): Promise<void> {
		const file = this.file;
		if (!file) return;
		const seq = ++this.renderSeq;
		const doc = parseChat(text);
		const ms = messages(doc);
		const scrollTop = this.scrollEl.scrollTop;
		const wasBottom = this.atBottom;
		const frag = createFragment();
		const byId = new Map<string, MessageSegment>();
		for (const m of ms) if (!byId.has(m.id)) byId.set(m.id, m);

		// pinned strip
		this.pinnedEl.empty();
		const pinned = ms.filter((m) => m.pinned);
		this.pinnedEl.toggleClass("has-pinned", pinned.length > 0);
		if (pinned.length) {
			const head = this.pinnedEl.createDiv({ cls: "ntsc-pinned-head" });
			const ic = head.createSpan({ cls: "ntsc-pinned-icon" });
			setIcon(ic, "pin");
			head.createSpan({ text: pinned.length === 1 ? "1 pinned message" : pinned.length + " pinned messages" });
			const list = this.pinnedEl.createDiv({ cls: "ntsc-pinned-list" });
			for (const m of pinned) {
				const item = list.createEl("button", { cls: "ntsc-pinned-item", attr: { type: "button" } });
				item.createSpan({ cls: "ntsc-pinned-text", text: previewOf(m.body) || "…" });
				item.addEventListener("click", () => this.scrollToMessage(m));
			}
		}

		if (!ms.length) {
			const empty = frag.createDiv({ cls: "ntsc-empty" });
			empty.createDiv({ cls: "ntsc-empty-title", text: "No messages yet" });
			empty.createDiv({ cls: "ntsc-empty-sub", text: "Type below and tap Send." });
		}
		let lastDay = "";
		const idCount = new Map<string, number>();
		for (const seg of doc.segments) {
			if (seg.kind === "raw") {
				if (isIgnorableRaw(seg.raw, doc.segments.indexOf(seg) === 0)) continue;
				const rawEl = frag.createDiv({ cls: "ntsc-raw" });
				await MarkdownRenderer.render(this.app, seg.raw, rawEl, file.path, this);
			this.prepareLinks(rawEl);
				continue;
			}
			const m = seg as MessageSegment;
			const occ = idCount.get(m.id) ?? 0;
			idCount.set(m.id, occ + 1);
			const d = parseTimestamp(m.timestamp);
			if (d) {
				const key = d.toDateString();
				if (key !== lastDay) {
					lastDay = key;
					frag.createDiv({ cls: "ntsc-day" }).createSpan({ text: dayLabel(d) });
				}
			}
			const row = frag.createDiv({ cls: "ntsc-row" });
			row.dataset.id = m.id;
			row.dataset.occ = String(occ);
			if (m.pinned) row.addClass("is-pinned");
			const bubble = row.createDiv({ cls: "ntsc-bubble" });
			if (m.replyTo) {
				const target = byId.get(m.replyTo);
				const rb = bubble.createDiv({ cls: "ntsc-reply-quote" });
				rb.createSpan({ text: target ? previewOf(target.body) || "…" : "Original message not found" });
				if (target) rb.addEventListener("click", () => this.scrollToMessage(target));
			}
			const content = bubble.createDiv({ cls: "ntsc-content markdown-rendered" });
			await MarkdownRenderer.render(this.app, m.body, content, file.path, this);
			this.prepareLinks(content);
			const meta = bubble.createDiv({ cls: "ntsc-meta" });
			if (m.pinned) { const p = meta.createSpan({ cls: "ntsc-meta-pin" }); setIcon(p, "pin"); }
			meta.createSpan({ cls: "ntsc-time", text: d ? d.toLocaleTimeString(undefined, { hour: "numeric", minute: "2-digit" }) : m.timestamp });
			this.attachLongPress(bubble, m, occ);
		}
		if (seq !== this.renderSeq) return;
		this.messagesEl.empty();
		this.messagesEl.appendChild(frag);
		this.saveScrollAnchor();
		if (wasBottom) this.scrollToBottom(); else this.scrollEl.scrollTop = scrollTop;
		// images load late; keep pinned to bottom
		this.scrollEl.querySelectorAll("img").forEach((img) => img.addEventListener("load", () => { if (this.atBottom) this.scrollToBottom(); }, { once: true }));
		window.requestAnimationFrame(() => this.rememberStaticMotion());
	}

	private scrollToBottom(): void {
		window.requestAnimationFrame(() => {
			if (this.motion?.active) return;
			this.scrollEl.scrollTop = this.scrollEl.scrollHeight;
		});
	}

	private scrollToMessage(m: MessageSegment): void {
		const rows = Array.from(this.scrollEl.querySelectorAll<HTMLElement>(".ntsc-row"));
		const row = rows.find((r) => r.dataset.id === m.id);
		if (!row) return;
		row.scrollIntoView({ block: "center", behavior: "smooth" });
		row.addClass("is-flash");
		window.setTimeout(() => row.removeClass("is-flash"), 1200);
	}

	private attachLongPress(el: HTMLElement, m: MessageSegment, occ: number): void {
		let timer = 0;
		let sx = 0, sy = 0;
		let active = false;
		let fired = false;
		let suppressClick = false;
		let lastTouch = 0;
		el.tabIndex = 0;
		el.setAttribute("aria-haspopup", "menu");
		el.setAttribute("aria-description", "Message actions: hold, right-click, or press Shift+F10");

		const openAt = (x: number, y: number): void => {
			if (!el.isConnected) return;
			const menu = new Menu();
			this.fillMessageMenu(menu, m, occ);
			menu.showAtPosition({ x, y });
		};
		const onScroll = () => cancel();
		const clear = () => {
			if (timer) window.clearTimeout(timer);
			timer = 0;
			active = false;
			el.removeClass("is-pressing");
			this.scrollEl.removeEventListener("scroll", onScroll);
			if (this.cancelPress === cancel) this.cancelPress = null;
		};
		const cancel = () => { clear(); };

		el.addEventListener("pointerdown", (e) => {
			if (e.pointerType !== "touch") { suppressClick = false; lastTouch = 0; fired = false; }
		}, true);
		el.addEventListener("touchstart", (e) => {
			this.cancelPress?.();
			clear();
			fired = false;
			suppressClick = false;
			lastTouch = Date.now();
			if (e.touches.length !== 1) return;
			const t = e.touches[0];
			sx = t.clientX; sy = t.clientY;
			active = true;
			el.addClass("is-pressing");
			this.cancelPress = cancel;
			this.scrollEl.addEventListener("scroll", onScroll, { passive: true });
			timer = window.setTimeout(() => {
				timer = 0;
				if (!active || !el.isConnected) return;
				fired = true;
				suppressClick = true;
				clear();
				el.ownerDocument.getSelection()?.removeAllRanges();
				openAt(sx, sy);
			}, 450);
		}, { passive: true });
		el.addEventListener("touchmove", (e) => {
			const t = e.touches[0];
			if (!t || e.touches.length !== 1 || Math.hypot(t.clientX - sx, t.clientY - sy) > 10) {
				suppressClick = true;
				clear();
			}
			if (!active) return;
		}, { passive: true });
		el.addEventListener("touchend", (e) => {
			lastTouch = Date.now();
			if (fired) {
				if (e.cancelable) e.preventDefault();
				e.stopPropagation();
			}
			clear();
		});
		el.addEventListener("touchcancel", () => { lastTouch = Date.now(); suppressClick = true; clear(); });
		el.addEventListener("selectstart", (e) => e.preventDefault());
		el.addEventListener("dragstart", (e) => e.preventDefault());
		el.addEventListener("contextmenu", (e) => {
			e.preventDefault();
			e.stopPropagation();
			const keyboardEvent = e.pointerType === "" && (e.clientX === 0 && e.clientY === 0);
			if (active || fired || (lastTouch > 0 && Date.now() - lastTouch < 1200)) {
				// The touch timer owns this gesture. Never open a second menu.
				suppressClick = suppressClick || fired;
				return;
			}
			if (keyboardEvent) {
				const r = el.getBoundingClientRect();
				openAt(r.left + r.width / 2, r.top + Math.min(r.height / 2, 40));
			} else openAt(e.clientX, e.clientY);
		});
		el.addEventListener("click", (e) => {
			if (suppressClick && e.detail !== 0) {
				e.preventDefault();
				e.stopImmediatePropagation();
				suppressClick = false;
			}
		}, true);
		el.addEventListener("keydown", (e) => {
			if (e.key === "ContextMenu" || (e.shiftKey && e.key === "F10")) {
				e.preventDefault();
				e.stopPropagation();
				if (e.repeat) return;
				const r = el.getBoundingClientRect();
				openAt(r.left + r.width / 2, r.top + Math.min(r.height / 2, 40));
			}
		});
	}

	private fillMessageMenu(menu: Menu, m: MessageSegment, occ: number): void {
		const file = this.file;
		if (!file) return;
		menu.addItem((i) => i.setTitle("Reply").setIcon("reply").onClick(() => {
			this.plugin.drafts.set(file.path, { text: this.inputEl.value, replyTo: m.id, replyPreview: previewOf(m.body).slice(0, 80) });
			this.showReply(this.plugin.drafts.get(file.path) ?? null);
			this.inputEl.focus();
		}));
		menu.addItem((i) => i.setTitle(m.pinned ? "Unpin" : "Pin").setIcon(m.pinned ? "pin-off" : "pin").onClick(async () => {
			await this.app.vault.process(file, (data) => setPinned(data, m.id, !m.pinned, occ));
			await this.reload(true);
		}));
		menu.addItem((i) => i.setTitle("Edit").setIcon("pencil").onClick(() => {
			new EditModal(this.app, m.body, async (text) => {
				await this.app.vault.process(file, (data) => editMessage(data, m.id, text.replace(/\s+$/, ""), occ));
				await this.reload(true);
			}, file.path).open();
		}));
		menu.addItem((i) => i.setTitle("Copy").setIcon("copy").onClick(async () => {
			try { await navigator.clipboard.writeText(m.body); new Notice("Copied"); } catch { new Notice("Could not copy"); }
		}));
		menu.addItem((i) => i.setTitle("Move to chat…").setIcon("folder-input").onClick(() => {
			new MoveModal(this.app, file, async (target) => {
				let block: string | null = null;
				let msg: MessageSegment | null = null;
				await this.app.vault.process(file, (data) => { const c = cutMessage(data, m.id, occ); block = c.block; msg = c.message; return c.text; });
				if (block && msg) {
					const b = block, mm = msg;
					await this.app.vault.process(target, (data) => pasteBlock(data, b, mm));
					new Notice("Moved to " + target.basename);
				}
				await this.reload(true);
			}).open();
		}));
		menu.addItem((i) => i.setTitle("Delete").setIcon("trash").setWarning(true).onClick(() => {
			new ConfirmModal(this.app, "Delete message?", "This removes the message from the note.", "Delete", async () => {
				await this.app.vault.process(file, (data) => deleteMessage(data, m.id, occ));
				await this.reload(true);
			}).open();
		}));
	}

	onPaneMenu(menu: Menu, source: string): void {
		super.onPaneMenu(menu, source);
		const file = this.file;
		if (!file || !isChatFile(this.app, file)) return;
		const fm = this.app.metadataCache.getFileCache(file)?.frontmatter ?? {};
		const pinned = fm["pinned"] === true;
		menu.addItem((i) => i.setSection("action").setTitle("Edit chat").setIcon("palette").onClick(() => {
			new NewChatModal(this.app, this.plugin, file).open();
		}));
		menu.addItem((i) => i.setSection("action").setTitle(pinned ? "Unpin chat" : "Pin chat").setIcon(pinned ? "pin-off" : "pin").onClick(async () => {
			await this.app.fileManager.processFrontMatter(file, (f: Record<string, unknown>) => { f["pinned"] = !pinned; });
		}));
		if (this.plugin.reminderAvailable()) {
			menu.addItem((i) => i.setSection("action").setTitle("Remind me…").setIcon("bell").onClick(() => void this.plugin.setReminder(this.leaf, file)));
		}
		menu.addItem((i) => i.setSection("action").setTitle("Chat list").setIcon("list").onClick(() => void this.plugin.openList()));
		menu.addItem((i) => i.setSection("action").setTitle("Show plain Markdown").setIcon("file-text").onClick(() => void this.plugin.showMarkdown(this.leaf, file)));
	}
}

function previewOf(body: string): string {
	return body.replace(/!\[\[([^\]]+)\]\]/g, "📷").replace(/!\[[^\]]*\]\([^)]*\)/g, "📷").replace(/\s+/g, " ").trim().slice(0, 120);
}

/** Raw text that is only whitespace, or the frontmatter at the top, is not shown. */
function isIgnorableRaw(raw: string, first: boolean): boolean {
	if (!raw.trim()) return true;
	if (first && /^---\r?\n[\s\S]*?\r?\n(---|\.\.\.)[ \t]*(\r?\n|$)/.test(raw) && raw.replace(/^---\r?\n[\s\S]*?\r?\n(---|\.\.\.)[ \t]*(\r?\n|$)/, "").trim() === "") return true;
	return false;
}

export { isChatFile, chatInfo };
