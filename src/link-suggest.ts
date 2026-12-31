import { App, getLinkpath, Keymap, KeymapContext, parseFrontMatterAliases, Platform, Scope, setIcon, TFile } from "obsidian";
import { headingLinkText, insertLink, LinkContext, linkContext } from "./link-text";

interface Suggestion {
	title: string;
	detail: string;
	file: TFile;
	heading?: string;
	alias?: string;
}

const tracked = new WeakMap<App, string[]>();
const recent = (app: App): string[] => {
	let list = tracked.get(app);
	if (!list) { list = []; tracked.set(app, list); }
	return list;
};
export function noteFileOpened(app: App, file: TFile | null): void {
	if (!file) return;
	const list = recent(app);
	const i = list.indexOf(file.path);
	if (i >= 0) list.splice(i, 1);
	list.unshift(file.path);
	if (list.length > 50) list.length = 50;
}

function recentFiles(app: App): string[] {
	const ws = app.workspace as unknown as { recentFileTracker?: { lastOpenFiles?: string[] } };
	const native = ws.recentFileTracker?.lastOpenFiles;
	const own = recent(app);
	return Array.from(new Set([...(Array.isArray(native) ? native : []), ...own])).filter((x) => typeof x === "string");
}

let uid = 0;
const instances = new Set<LinkSuggest>();

export class LinkSuggest {
	private list: HTMLElement;
	private items: Suggestion[] = [];
	private active = 0;
	private ctx: LinkContext | null = null;
	private open = false;
	private dismissed = "";
	private frame = 0;
	private timer = 0;
	private blurTimer = 0;
	private destroyed = false;
	private doc: Document;
	private win: Window;
	private id: string;
	private keyScope: Scope | null = null;
	private rendered = "";

	constructor(private app: App, private ta: HTMLTextAreaElement, private source: () => string, private anchor: () => HTMLElement | null = () => null, private parentScope: () => Scope | null = () => null) {
		this.doc = ta.ownerDocument;
		this.win = this.doc.defaultView ?? window;
		this.id = "ntsc-link-suggest-" + (++uid);
		instances.add(this);
		this.list = this.doc.body.createDiv({ cls: "ntsc-link-suggest", attr: { id: this.id, role: "listbox", "aria-label": "Link to a note" } });
		this.list.hidden = true;
		this.doc.addEventListener("pointerdown", this.outside, true);
		this.doc.addEventListener("touchstart", this.outside, { capture: true, passive: true });
		this.doc.addEventListener("selectionchange", this.selection);
		this.win.addEventListener("keydown", this.key, true);
		this.win.addEventListener("resize", this.reposition);
		this.win.visualViewport?.addEventListener("resize", this.reposition);
		ta.addEventListener("input", this.input);
		ta.addEventListener("click", this.cursorClick);
		ta.addEventListener("keyup", this.keyup);
		ta.addEventListener("blur", this.blur);
		const keepFocus = (e: Event) => { if (e.cancelable) e.preventDefault(); };
		this.list.addEventListener("pointerdown", keepFocus);
		this.list.addEventListener("mousedown", keepFocus);
	}

	private signature(): string {
		return this.ta.value + "\u0000" + this.ta.selectionStart + ":" + this.ta.selectionEnd;
	}
	private outside = (e: Event): void => {
		if (!this.open) return;
		const t = e.target as Node | null;
		if (t && (this.list.contains(t) || t === this.ta)) return;
		this.dismiss();
	};
	private input = (): void => {
		this.dismissed = "";
		this.update();
	};
	private cursorClick = (): void => { this.update(); };
	private keyup = (e: KeyboardEvent): void => {
		if (["ArrowLeft", "ArrowRight", "Home", "End"].includes(e.key)) this.update();
	};
	private selection = (): void => {
		if (!this.open || this.doc.activeElement !== this.ta) return;
		const ctx = linkContext(this.ta.value, this.ta.selectionStart, this.ta.selectionEnd);
		if (!ctx) { this.close(); return; }
		if (!this.ctx || ctx.start !== this.ctx.start || ctx.query !== this.ctx.query || ctx.alias !== this.ctx.alias) this.update();
		else this.ctx = ctx;
	};
	private blur = (): void => {
		this.win.clearTimeout(this.blurTimer);
		this.blurTimer = this.win.setTimeout(() => {
			if (!this.destroyed && this.doc.activeElement !== this.ta) this.close();
		}, 200);
	};

	private key = (e: KeyboardEvent): void => {
		if (!this.open || this.doc.activeElement !== this.ta || e.isComposing) return;
		const consume = () => { e.preventDefault(); e.stopPropagation(); e.stopImmediatePropagation(); };
		if (e.key === "Escape") { consume(); this.dismiss(); return; }
		if (e.key === "ArrowDown" || e.key === "ArrowUp") {
			if (!this.items.length) return;
			consume();
			this.active = (this.active + (e.key === "ArrowDown" ? 1 : -1) + this.items.length) % this.items.length;
			this.highlight(true);
			return;
		}
		if ((e.key === "Enter" && !e.shiftKey && !e.ctrlKey && !e.metaKey) || (e.key === "Tab" && !e.shiftKey)) {
			if (!this.items.length) return;
			consume();
			this.choose(this.active);
		}
	};

	private suggestions(ctx: LinkContext): Suggestion[] {
		const source = this.source();
		const hash = ctx.query.indexOf("#");
		if (hash >= 0) {
			const path = ctx.query.slice(0, hash).trim();
			const rest = ctx.query.slice(hash + 1);
			let file: TFile | null;
			if (!path) {
				const f = this.app.vault.getAbstractFileByPath(source);
				file = f instanceof TFile ? f : null;
			} else file = this.app.metadataCache.getFirstLinkpathDest(path, source);
			if (!file) {
				const lower = path.toLowerCase();
				file = this.app.vault.getMarkdownFiles().find((f) => this.aliases(f).some((a) => a.toLowerCase() === lower)) ?? null;
			}
			if (!file || rest.startsWith("^")) return [];
			const q = rest.split("#").pop()!.trim().toLowerCase();
			const headings = this.app.metadataCache.getFileCache(file)?.headings ?? [];
			const target = file;
			return headings.filter((h) => h.heading.toLowerCase().includes(q)).slice(0, 40).map((h) => ({
				title: h.heading, detail: target.basename, file: target, heading: headingLinkText(h.heading),
			}));
		}

		const order = new Map<string, number>();
		recentFiles(this.app).forEach((p, i) => order.set(p, i));
		const files = this.app.vault.getMarkdownFiles();
		files.sort((a, b) => {
			const x = order.get(a.path) ?? Infinity, y = order.get(b.path) ?? Infinity;
			if (x !== y) return x - y;
			return b.stat.mtime - a.stat.mtime;
		});
		const q = ctx.query.trim().toLowerCase();
		const folder = (f: TFile) => f.parent && f.parent.path !== "/" ? f.parent.path : "";
		if (!q) return files.slice(0, 40).map((f) => ({ title: f.basename, detail: folder(f), file: f }));

		const terms = q.split(/\s+/);
		const found: { s: Suggestion; score: number; index: number }[] = [];
		files.forEach((f, index) => {
			const name = f.basename.toLowerCase(), path = f.path.toLowerCase();
			const aliases = this.aliases(f);
			let score = Infinity;
			let alias: string | undefined;
			if (name === q) score = 0;
			else if (name.startsWith(q)) score = 1;
			else if (name.includes(q)) score = 2;
			const exactAlias = aliases.find((a) => a.toLowerCase() === q);
			const matchingAlias = exactAlias ?? aliases.find((a) => a.toLowerCase().includes(q)) ?? aliases.find((a) => terms.every((t) => a.toLowerCase().includes(t)));
			if (matchingAlias) {
				const aliasScore = exactAlias ? 0.5 : matchingAlias.toLowerCase().startsWith(q) ? 1.5 : 3;
				if (aliasScore < score) { score = aliasScore; alias = matchingAlias; }
			}
			if (score === Infinity && (path.includes(q) || terms.every((t) => path.includes(t)))) score = 4;
			if (score === Infinity && q.length >= 2) {
				let at = 0;
				for (const ch of name) if (ch === q[at]) at++;
				if (at === q.length) score = 5;
			}
			if (score === Infinity) return;
			found.push({
				index, score,
				s: { title: f.basename, detail: alias ? [alias, folder(f)].filter(Boolean).join(" · ") : folder(f), file: f, alias },
			});
		});
		found.sort((a, b) => a.score - b.score || a.index - b.index);
		return found.slice(0, 40).map((x) => x.s);
	}

	private aliases(f: TFile): string[] {
		const fm = this.app.metadataCache.getFileCache(f)?.frontmatter;
		const a = parseFrontMatterAliases(fm ?? null);
		return (a ?? []).filter((x) => typeof x === "string" || typeof x === "number").map(String);
	}

	private update(): void {
		if (this.destroyed || !this.ta.isConnected) { this.close(); return; }
		const ctx = linkContext(this.ta.value, this.ta.selectionStart, this.ta.selectionEnd);
		if (!ctx) { this.close(); return; }
		if (this.dismissed && this.dismissed === this.signature()) return;
		if (!this.open) {
			for (const other of instances) if (other !== this && other.open) other.dismiss();
		}
		const same = this.open && this.ctx !== null && this.ctx.start === ctx.start && this.ctx.query === ctx.query;
		this.ctx = ctx;
		const items = this.suggestions(ctx);
		const rendered = JSON.stringify(items.map((i) => [i.file.path, i.title, i.detail, i.heading, i.alias]));
		this.items = items;
		if (this.open && rendered === this.rendered) {
			if (!same) { this.active = 0; this.list.scrollTop = 0; this.highlight(false); }
			this.position();
			return;
		}
		this.rendered = rendered;
		this.active = 0;
		this.list.empty();
		this.items.forEach((item, i) => {
			const b = this.list.createEl("button", { cls: "ntsc-link-option", attr: { type: "button", role: "option", id: this.id + "-" + i, tabindex: "-1", "data-path": item.file.path } });
			setIcon(b.createSpan({ cls: "ntsc-link-option-icon", attr: { "aria-hidden": "true" } }), item.heading !== undefined ? "heading" : "file-text");
			const text = b.createSpan({ cls: "ntsc-link-option-text" });
			text.createSpan({ cls: "ntsc-link-option-title", text: item.title });
			if (item.detail) text.createSpan({ cls: "ntsc-link-option-detail", text: item.detail });
			b.addEventListener("click", (e) => {
				e.preventDefault();
				e.stopPropagation();
				this.choose(i);
			});
		});
		if (!this.items.length) this.list.createDiv({ cls: "ntsc-link-empty", text: ctx.query.includes("#") ? "No matching headings" : "No matching notes" });
		this.list.hidden = false;
		this.open = true;
		if (!this.keyScope) {
			const km = this.app.keymap as Keymap & { getWindowStack?: (win: Window) => { scope?: Scope } };
			const parent = this.parentScope() ?? km.getWindowStack?.(this.win)?.scope ?? this.app.scope;
			const scope = new Scope(parent);
			const handler = (e: KeyboardEvent, context: KeymapContext) => {
				const parentKeys = parent as Scope & { handleKey?: (e: KeyboardEvent, c: KeymapContext) => unknown };
				if (!this.open || this.doc.activeElement !== this.ta || e.isComposing || (e.key !== "Escape" && !this.items.length)) {
					return parentKeys.handleKey?.(e, context);
				}
				this.key(e);
				return false;
			};
			for (const k of ["Escape", "ArrowDown", "ArrowUp", "Enter", "Tab"]) scope.register([], k, handler);
			this.keyScope = scope;
			this.app.keymap.pushScope(scope);
		}
		this.ta.setAttribute("aria-controls", this.id);
		this.ta.setAttribute("aria-expanded", "true");
		this.list.scrollTop = 0;
		this.highlight(false);
		this.position();
		if (!this.timer) this.timer = this.win.setInterval(() => {
			if (!this.ta.isConnected || !this.ta.getBoundingClientRect().width) { this.close(); return; }
			this.position();
		}, 150);
	}

	private highlight(scroll: boolean): void {
		Array.from(this.list.querySelectorAll<HTMLElement>(".ntsc-link-option")).forEach((b, i) => {
			const selected = i === this.active;
			b.toggleClass("is-selected", selected);
			b.setAttribute("aria-selected", String(selected && !Platform.isMobile));
			if (selected && scroll) {
				const top = b.offsetTop, bottom = top + b.offsetHeight;
				if (top < this.list.scrollTop) this.list.scrollTop = top;
				else if (bottom > this.list.scrollTop + this.list.clientHeight) this.list.scrollTop = bottom - this.list.clientHeight;
			}
		});
		if (this.items.length) this.ta.setAttribute("aria-activedescendant", this.id + "-" + this.active);
		else this.ta.removeAttribute("aria-activedescendant");
	}

	private choose(index: number): void {
		const item = this.items[index];
		const ctx = linkContext(this.ta.value, this.ta.selectionStart, this.ta.selectionEnd) ?? this.ctx;
		if (!item || !ctx) { this.close(); return; }
		const source = this.source();
		const subpath = item.heading !== undefined ? "#" + item.heading : "";
		const alias = ctx.alias !== null && ctx.alias !== "" ? ctx.alias : item.alias;
		const generated = this.app.fileManager.generateMarkdownLink(item.file, source, subpath || undefined, alias || undefined);
		const path = item.heading !== undefined && ctx.query.startsWith("#") ? "" : this.app.metadataCache.fileToLinktext(item.file, source);
		const link = path && generated.startsWith("[[") && generated.endsWith("]]")
			? generated
			: "[[" + path + subpath + (alias ? "|" + alias : "") + "]]";
		const result = insertLink(this.ta.value, ctx, link);
		this.ta.focus({ preventScroll: true });
		this.ta.value = result.value;
		this.ta.setSelectionRange(result.cursor, result.cursor);
		this.close();
		this.ta.dispatchEvent(new Event("input", { bubbles: true }));
	}

	private reposition = (): void => {
		if (!this.open) return;
		this.win.cancelAnimationFrame(this.frame);
		this.frame = this.win.requestAnimationFrame(() => this.position());
	};

	private position(): void {
		if (!this.open) return;
		const win = this.win, doc = this.doc;
		const vv = win.visualViewport;
		const bs = win.getComputedStyle(doc.body);
		const px = (name: string): number => parseFloat(bs.getPropertyValue(name)) || 0;
		let viewTop = vv ? vv.offsetTop : 0;
		let viewBottom = vv ? vv.offsetTop + vv.height : win.innerHeight;
		viewTop = Math.max(viewTop, px("--safe-area-inset-top")) + 8;
		const kh = px("--keyboard-height") || parseFloat(win.getComputedStyle(doc.documentElement).getPropertyValue("--keyboard-height")) || 0;
		if (Platform.isMobile && kh > 0) viewBottom = Math.min(viewBottom, win.innerHeight - kh);

		const composer = this.anchor();
		const base = composer ?? this.ta.closest<HTMLElement>(".modal") ?? this.ta;
		const root = composer?.closest<HTMLElement>(".ntsc-root") ?? base;
		const rr = root.getBoundingClientRect();
		let left = Math.max(rr.left, vv ? vv.offsetLeft : 0, px("--safe-area-inset-left")) + 10;
		let right = Math.min(rr.right, win.innerWidth - px("--safe-area-inset-right")) - 10;
		if (composer) {
			const row = composer.querySelector<HTMLElement>(".ntsc-composer-row") ?? this.ta;
			const rowRect = row.getBoundingClientRect();
			// Stay within the message row, which already avoids the side rails and keyboard controls.
			if (rowRect.width > 0) {
				left = Math.max(left, rowRect.left);
				right = Math.min(right, rowRect.right);
			}
		}

		let bottom: number;
		let top: number;
		if (composer) {
			bottom = Math.min(composer.getBoundingClientRect().top, viewBottom) - 6;
			top = viewTop;
			const profile = composer.closest(".workspace-leaf-content")?.querySelector<HTMLElement>(".ntsc-profile-bar");
			if (profile) {
				const pr = profile.getBoundingClientRect();
				if (pr.height && bottom - pr.bottom - 6 >= 100) top = Math.max(top, pr.bottom + 6);
			}
		} else {
			const tr = this.ta.getBoundingClientRect();
			const above = Math.min(tr.top, viewBottom) - 6;
			const below = tr.bottom + 6;
			if (above - viewTop >= 150 || above - viewTop >= viewBottom - below) {
				bottom = above; top = viewTop;
			} else {
				top = below; bottom = viewBottom - 8;
			}
		}

		// Avoid Obsidian's floating keyboard controls, including the X that closes the keyboard.
		const obstacles = Array.from(doc.querySelectorAll<HTMLElement>(
			".mobile-toolbar-floating-options, .mobile-toolbar-options-list-container, .mobile-navbar"
		));
		if (Platform.isMobile && kh > 0 && doc.body.hasClass("has-native-chrome") &&
			!Array.from(doc.querySelectorAll(".mobile-toolbar-floating-options")).some((e) => e.getBoundingClientRect().width > 0)) {
			// Native X: keep the list within the same horizontal area as the composer.
		}
		const desired = Math.min(300, Math.max(52, (this.items.length || 1) * 54 + 10));
		for (const el of obstacles) {
			const o = el.getBoundingClientRect();
			if (!o.width || !o.height) continue;
			const st = win.getComputedStyle(el);
			if (st.display === "none" || Number(st.opacity) === 0) continue;
			const currentTop = composer || bottom - top >= desired ? bottom - Math.min(desired, bottom - top) : top;
			if (o.right <= left || o.left >= right || o.bottom <= currentTop || o.top >= bottom) continue;
			if (o.left + o.width / 2 > (left + right) / 2 && o.width < (right - left) / 2) right = Math.min(right, o.left - 8);
			else if (o.width < (right - left) / 2) left = Math.max(left, o.right + 8);
			else bottom = Math.min(bottom, o.top - 8);
		}

		const available = Math.max(0, bottom - top);
		const maxHeight = Math.min(desired, available);
		this.list.style.left = Math.round(left) + "px";
		this.list.style.width = Math.max(0, Math.round(right - left)) + "px";
		this.list.style.maxHeight = Math.floor(maxHeight) + "px";
		const height = Math.min(this.list.scrollHeight + 2, maxHeight);
		const placeBelow = !composer && top > this.ta.getBoundingClientRect().top;
		this.list.style.top = Math.round(placeBelow ? top : bottom - height) + "px";
	}

	dismiss(): void {
		this.dismissed = this.signature();
		this.close();
	}
	close(): void {
		this.open = false;
		if (this.keyScope) {
			this.app.keymap.popScope(this.keyScope);
			this.keyScope = null;
		}
		this.list.hidden = true;
		this.ctx = null;
		if (this.timer) { this.win.clearInterval(this.timer); this.timer = 0; }
		this.ta.setAttribute("aria-expanded", "false");
		this.ta.removeAttribute("aria-activedescendant");
	}
	destroy(): void {
		this.close();
		instances.delete(this);
		this.destroyed = true;
		this.win.clearTimeout(this.blurTimer);
		this.win.cancelAnimationFrame(this.frame);
		this.doc.removeEventListener("pointerdown", this.outside, true);
		this.doc.removeEventListener("touchstart", this.outside, true);
		this.doc.removeEventListener("selectionchange", this.selection);
		this.win.removeEventListener("keydown", this.key, true);
		this.win.removeEventListener("resize", this.reposition);
		this.win.visualViewport?.removeEventListener("resize", this.reposition);
		this.ta.removeEventListener("input", this.input);
		this.ta.removeEventListener("click", this.cursorClick);
		this.ta.removeEventListener("keyup", this.keyup);
		this.ta.removeEventListener("blur", this.blur);
		this.list.remove();
	}
}

export function linkPath(href: string): string {
	return getLinkpath(href);
}
