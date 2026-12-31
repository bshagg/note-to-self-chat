import { currentFrontmatter } from "./saved-appearance";
import { App, Notice, Platform, SuggestModal, TFile, normalizePath, stringifyYaml } from "obsidian";
import { ChatAppearance, DEFAULT_CHAT_COLOR, PRESET_COLORS, colorClass, isReadableColor, normalizeHex, resolveColor, writeAppearance } from "./appearance";
import { avatarText, renderFileAvatar } from "./avatar";
import { manageDialog } from "./dialogs";
import { messages, parseChat, parseTimestamp, previewText } from "./format";

export const CHAT_COLOR_EVENT = "note-to-self-chat:accent-change";
export const ROOT = "Note to Self";
export const CHATS_DIR = "Note to Self/Chats";
export const ATTACH_DIR = "Note to Self/Attachments";
export const ME_PATH = "Note to Self/Me.md";

export const NAMED_COLORS = PRESET_COLORS;
export { resolveColor };

export function isTemplatePath(path: string): boolean {
	const p = path.toLowerCase();
	return p === "note to self/templates" || p.startsWith("note to self/templates/");
}

export function isChatFile(app: App, file: TFile | null): boolean {
	if (!file || file.extension !== "md" || isTemplatePath(file.path)) return false;
	const fm = app.metadataCache.getFileCache(file)?.frontmatter;
	return !!fm && String(fm["type"] ?? "").trim() === "chat-note";
}

export interface ChatInfo {
	file: TFile;
	emoji: string;
	color: string;
	pinned: boolean;
	preview: string;
	lastTime: Date | null;
	count: number;
	text: string;
}

export function chatFiles(app: App): TFile[] {
	return app.vault.getMarkdownFiles().filter((f) => isChatFile(app, f));
}

export async function chatInfo(app: App, file: TFile): Promise<ChatInfo> {
	const fm = currentFrontmatter(file, app.metadataCache.getFileCache(file)?.frontmatter);
	const text = await app.vault.cachedRead(file);
	const ms = messages(parseChat(text));
	const last = ms.length ? ms[ms.length - 1] : null;
	const lastTime = (last && parseTimestamp(last.timestamp)) || new Date(file.stat.mtime);
	const emoji = avatarText(fm);
	return {
		file, emoji, color: resolveColor(fm["color"]),
		pinned: fm["pinned"] === true || String(fm["pinned"]).toLowerCase() === "true",
		preview: last ? previewText(last.body) : "",
		lastTime, count: ms.length, text,
	};
}

export function formatListTime(d: Date | null): string {
	if (!d) return "";
	const now = new Date();
	const sameDay = d.toDateString() === now.toDateString();
	if (sameDay) return d.toLocaleTimeString(undefined, { hour: "numeric", minute: "2-digit" });
	const y = new Date(now); y.setDate(now.getDate() - 1);
	if (d.toDateString() === y.toDateString()) return "Yesterday";
	if (now.getTime() - d.getTime() < 6 * 86400000) return d.toLocaleDateString(undefined, { weekday: "short" });
	return d.toLocaleDateString(undefined, { month: "short", day: "numeric" });
}

export function dayLabel(d: Date): string {
	const now = new Date();
	if (d.toDateString() === now.toDateString()) return "Today";
	const y = new Date(now); y.setDate(now.getDate() - 1);
	if (d.toDateString() === y.toDateString()) return "Yesterday";
	const opts: Intl.DateTimeFormatOptions = { weekday: "short", month: "short", day: "numeric" };
	if (d.getFullYear() !== now.getFullYear()) opts.year = "numeric";
	return d.toLocaleDateString(undefined, opts);
}

/** Remaining safe-area overlap for this particular pane. */
export function paneInsets(el: HTMLElement, probe: HTMLElement): { left: number; right: number; bottom: number } {
	if (!Platform.isMobile || !probe) return { left: 0, right: 0, bottom: 0 };
	const win = el.ownerDocument.defaultView ?? window;
	const st = getComputedStyle(probe);
	const r = el.getBoundingClientRect();
	const n = (v: string) => parseFloat(v) || 0;
	return {
		left: Math.max(0, n(st.paddingLeft) - Math.max(0, r.left)),
		right: Math.max(0, n(st.paddingRight) - Math.max(0, win.innerWidth - r.right)),
		bottom: n(st.paddingBottom)
	};
}

/** Top of Obsidian's bottom navigation, including the native iOS bar that hides its web counterpart. */
export function bottomNavigationTop(probe: HTMLElement): number | null {
	if (!Platform.isMobile || !probe || !probe.isConnected) return null;
	const doc = probe.ownerDocument;
	const win = doc.defaultView ?? window;
	const body = doc.body;
	// has-native-bar means the navigation moved into the side rail (folded iPhone Duo).
	if (body.hasClass("has-native-bar") || body.hasClass("is-hidden-nav")) return null;
	if (body.hasClass("is-tablet")) return null;
	const native = body.hasClass("has-native-chrome");
	const floating = body.hasClass("is-floating-nav");
	const overlay = floating || native || body.hasClass("auto-full-screen");
	if (!overlay) return null;

	// Custom properties are often calc()/max() expressions, so let the browser resolve them.
	const s = probe.style;
	const read = (name: string): number => {
		s.setProperty("margin-top", "var(" + name + ", -9999px)", "important");
		const value = parseFloat(win.getComputedStyle(probe).marginTop);
		return Number.isFinite(value) ? value : -9999;
	};
	let height: number, offset: number, spacing: number, safe: number, nativeClearance = 0;
	try {
		height = read("--navbar-height");
		offset = read("--navbar-bottom-offset");
		spacing = read("--view-bottom-spacing");
		safe = Math.max(0, read("--safe-area-inset-bottom"), parseFloat(win.getComputedStyle(probe).paddingBottom) || 0);
		if (native) nativeClearance = read("--native-toolbar-clearance");
	} finally {
		s.removeProperty("margin-top");
	}

	// Measured on the unfolded iPhone Duo: native buttons occupy 72 pt from the bottom (24 + 48).
	const fallback = Math.max(72, safe > 34 ? safe + 48 : 0);
	let clearance = 0;
	if (native && nativeClearance > 0) {
		// iOS reports the exact distance from the bottom of the screen to the top of its buttons.
		clearance = nativeClearance;
		// Never leave less room than the native measurement if the reported value looks incomplete.
		if (clearance < 48) clearance = Math.max(clearance, fallback);
	} else {
		if (height > 0) clearance = height + (offset > 0 ? offset : Math.max(safe, 0));
		if (spacing > 0) clearance = Math.max(clearance, spacing);
		if (height <= 0 || offset <= 0) clearance = Math.max(clearance, fallback);
	}
	if (clearance <= 0) clearance = fallback;
	return win.innerHeight - clearance;
}

export function createInsetProbe(el: HTMLElement): HTMLElement {
	return el.createDiv({ cls: "ntsc-safe-probe", attr: { "aria-hidden": "true" } });
}

export function safeChatName(name: string): string {
	return name.replace(/[\\/:*?"<>|#^[\]]/g, "").trim();
}

export async function ensureFolder(app: App, path: string): Promise<void> {
	const p = normalizePath(path);
	if (!app.vault.getAbstractFileByPath(p)) {
		try { await app.vault.createFolder(p); } catch (e) { if (!app.vault.getAbstractFileByPath(p)) throw e; }
	}
}

export function chatTemplate(emoji: string, color: string): string {
	color = defaultedColor(color);
	const q = (s: string) => JSON.stringify(s);
	if (color === DEFAULT_CHAT_COLOR) {
		return ["---", "type: chat-note", "emoji: " + q(emoji), "color: " + q(color), "pinned: false", "author: Me", "msgColor: " + q(color), "msgShowAuthor: false", "cssclasses:", "  - nts-chat", "  - " + colorClass(color), "---", ""].join("\n");
	}
	const cls = /^[a-z]+$/.test(color) ? ["  - nts-chat", "  - nts-" + color] : ["  - nts-chat"];
	return ["---", "type: chat-note", "emoji: " + q(emoji), "color: " + (/^[a-z]+$/.test(color) ? color : JSON.stringify(color)), "pinned: false", "author: Me", "msgColor: " + q(color), "msgShowAuthor: false", "cssclasses:", ...cls, "---", ""].join("\n");
}

function defaultedColor(color: string | undefined): string {
	if (!color || !isReadableColor(color) || color.trim().toLowerCase() === "vault-accent") return DEFAULT_CHAT_COLOR;
	return color;
}

export async function createChat(app: App, name: string, emoji: string, color: string, appearance?: ChatAppearance, resolvedHex?: string, tagline?: string): Promise<TFile | null> {
	const clean = safeChatName(name);
	if (!clean) { new Notice("Give the chat a name."); return null; }
	const dup = app.vault.getMarkdownFiles().find((f) => f.basename.toLowerCase() === clean.toLowerCase());
	if (dup) { new Notice('A note named "' + clean + '" already exists.'); return null; }
	await ensureFolder(app, ROOT);
	const folder = clean === "Me" ? ROOT : CHATS_DIR;
	await ensureFolder(app, folder);
	const path = normalizePath(folder + "/" + clean + ".md");
	let content = chatTemplate(emoji || "💬", defaultedColor(color));
	if (appearance) {
		const fm: Record<string, unknown> = { type: "chat-note", pinned: false, author: "Me", msgShowAuthor: false };
		writeAppearance(fm, appearance);
		fm["msgColor"] = fm["color"] === DEFAULT_CHAT_COLOR ? DEFAULT_CHAT_COLOR : (resolvedHex ?? (normalizeHex(appearance.color) ?? appearance.color));
		const order = ["type", "emoji", "icon", "image", "color", "pinned", "author", "msgColor", "msgShowAuthor"];
		const lines = ["---"];
		for (const k of order) if (k in fm) lines.push(k + ": " + JSON.stringify(fm[k]));
		lines.push("cssclasses:", ...(fm["cssclasses"] as string[]).map((c) => "  - " + c), "---", "");
		content = lines.join("\n");
	}
	if (tagline) {
		const end = content.indexOf(String.fromCharCode(10) + "---", 4);
		if (end < 0) throw new Error("Could not save the tagline.");
		const yaml = stringifyYaml({ tagline });
		content = content.slice(0, end + 1) + yaml + (yaml.endsWith(String.fromCharCode(10)) ? "" : String.fromCharCode(10)) + content.slice(end + 1);
	}
	return await app.vault.create(path, content);
}

export { ConfirmModal, EditModal } from "./dialogs";

export class MoveModal extends SuggestModal<TFile> {
	private cleanup: (() => void) | null = null;
	onOpen(): void {
		this.modalEl.addClass("ntsc-move-modal");
		this.containerEl.addClass("ntsc-has-move-modal");
		void super.onOpen();
		this.cleanup = manageDialog(this);
	}
	onClose(): void {
		this.cleanup?.();
		this.cleanup = null;
		super.onClose();
	}
	constructor(app: App, private from: TFile, private onPick: (target: TFile) => void | Promise<void>) { super(app); this.setPlaceholder("Move to chat…"); }
	getSuggestions(q: string): TFile[] {
		const s = q.toLowerCase();
		return chatFiles(this.app).filter((f) => f.path !== this.from.path && f.basename.toLowerCase().includes(s));
	}
	renderSuggestion(f: TFile, el: HTMLElement): void {
		el.addClass("ntsc-move-item");
		const av = el.createSpan({ cls: "ntsc-avatar ntsc-avatar-small" });
		const fm = currentFrontmatter(f, this.app.metadataCache.getFileCache(f)?.frontmatter);
		av.style.setProperty("--ntsc-color", resolveColor(fm["color"]));
		renderFileAvatar(this.app, av, f);
		el.createSpan({ cls: "ntsc-move-name", text: f.basename });
	}
	onChooseSuggestion(f: TFile): void { void Promise.resolve(this.onPick(f)).catch(() => { new Notice("Could not move the message."); }); }
}

export { NewChatModal } from "./chat-editor";
