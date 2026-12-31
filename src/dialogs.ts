import { LinkSuggest } from "./link-suggest";

import { Modal, Notice, Platform } from "obsidian";
import { bottomNavigationTop, createInsetProbe } from "./common";

/**
 * Replace the former :has() selectors for dialog headers: mark dialogs that draw their own
 * title, and native header rows whose title is empty (those rows are hidden by styles.css).
 */
function markDialogHeader(el: HTMLElement): void {
	el.toggleClass("ntsc-has-dialog-title", !!el.querySelector(".ntsc-dialog-title"));
	for (const header of Array.from(el.querySelectorAll<HTMLElement>(":scope > .modal-header"))) {
		const title = header.querySelector<HTMLElement>(".modal-title");
		header.toggleClass("ntsc-empty-modal-header", !(title && !title.matches(":empty")));
	}
}

/** Keep a dialog inside the usable screen, with a fixed title and fixed action buttons. */
export function manageDialog(modal: Modal, sections?: { title: HTMLElement; body: HTMLElement; footer: HTMLElement }): () => void {
	const el = modal.modalEl;
	el.addClass("ntsc-dialog");
	markDialogHeader(el);
	const doc = el.ownerDocument;
	const win = doc.defaultView ?? window;
	const container = modal.containerEl;
	container.addClass("ntsc-dialog-container");
	const probe = createInsetProbe(el);
	if (sections) {
		sections.title.addClass("ntsc-dialog-title");
		sections.body.addClass("ntsc-dialog-body");
		sections.footer.addClass("ntsc-dialog-footer");
		modal.contentEl.addClass("ntsc-dialog-content");
	}
	let keyboardEvent = false;
	let frame = 0;
	let disposed = false;
	const update = () => {
		frame = 0;
		if (disposed) return;
		if (!Platform.isMobile) return;
		const body = win.getComputedStyle(doc.body);
		const root = win.getComputedStyle(doc.documentElement);
		const kh = parseFloat(root.getPropertyValue("--keyboard-height")) || parseFloat(body.getPropertyValue("--keyboard-height")) || 0;
		const vv = win.visualViewport;
		const vvBottom = vv ? vv.offsetTop + vv.height : win.innerHeight;
		const vvOverlap = Math.max(0, win.innerHeight - vvBottom);
		const keyboard = kh > 0 || keyboardEvent || (vvOverlap > 80);
		const keyboardSpace = Math.max(kh, vvOverlap > 80 ? vvOverlap : 0);
		const n = (v: string) => parseFloat(v) || 0;
		const ps = win.getComputedStyle(probe);
		const topInset = n(ps.paddingTop), rightInset = n(ps.paddingRight), bottomInset = n(ps.paddingBottom), leftInset = n(ps.paddingLeft);
		let bottom = bottomInset;
		let extraRight = 0;
		if (keyboard) {
			// Native X is 48 pt and sits just above the keyboard; clear its top by at least 8 pt.
			let clearance = 64;
			for (const x of Array.from(doc.querySelectorAll<HTMLElement>(".mobile-toolbar-floating-options"))) {
				const r = x.getBoundingClientRect();
				if (r.width && r.height && getComputedStyle(x).display !== "none") {
					const distance = win.innerHeight - keyboardSpace - r.top;
					if (distance > 0 && distance < 160) clearance = Math.max(clearance, distance);
				}
			}
			bottom = keyboardSpace + clearance + 8;
			// In a short landscape screen, use the full height and leave the X's side clear instead.
			if (win.innerHeight - topInset - bottom < 190) {
				bottom = keyboardSpace + 8;
				extraRight = 64;
			}
		} else {
			const nav = bottomNavigationTop(probe);
			if (nav !== null) bottom = Math.max(bottom, win.innerHeight - nav);
		}
		const set = (name: string, value: number) => {
			const v = Math.ceil(value) + "px";
			if (container.style.getPropertyValue(name) !== v) container.style.setProperty(name, v);
		};
		set("--ntsc-dialog-top", Math.max(8, topInset + (topInset ? 4 : 0)));
		set("--ntsc-dialog-bottom", bottom + 8);
		set("--ntsc-dialog-left", leftInset + 8);
		set("--ntsc-dialog-right", rightInset + 8 + extraRight);
		el.toggleClass("ntsc-dialog-short", win.innerHeight - Math.max(8, topInset) - bottom < 300);
		container.toggleClass("ntsc-dialog-managed", true);
	};
	// Pane-independent probe always spans the screen for inset purposes.
	probe.addClass("ntsc-dialog-probe");
	const schedule = () => { if (!frame && !disposed) frame = win.requestAnimationFrame(update); };
	const show = () => { keyboardEvent = true; schedule(); };
	const hide = () => { keyboardEvent = false; schedule(); };
	const observer = new MutationObserver(schedule);
	observer.observe(doc.body, { attributes: true, attributeFilter: ["class", "style"] });
	observer.observe(doc.documentElement, { attributes: true, attributeFilter: ["class", "style"] });
	win.addEventListener("resize", schedule);
	win.addEventListener("orientationchange", schedule);
	win.addEventListener("keyboardWillShow", show);
	win.addEventListener("keyboardWillHide", hide);
	win.visualViewport?.addEventListener("resize", schedule);
	doc.addEventListener("focusin", onFocus);
	function onFocus(e: FocusEvent): void {
		schedule();
		win.setTimeout(schedule, 350);
		const t = e.target as HTMLElement | null;
		if (t && sections?.body.contains(t)) {
			win.setTimeout(() => {
				if (disposed || !t.isConnected) return;
				const b = sections.body;
				const tr = t.getBoundingClientRect(), br = b.getBoundingClientRect();
				if (tr.bottom > br.bottom) b.scrollTop += tr.bottom - br.bottom + 4;
				else if (tr.top < br.top) b.scrollTop -= br.top - tr.top + 4;
			}, 350);
		}
	}
	update();
	schedule();
	return () => {
		disposed = true;
		if (frame) win.cancelAnimationFrame(frame);
		observer.disconnect();
		win.removeEventListener("resize", schedule);
		win.removeEventListener("orientationchange", schedule);
		win.removeEventListener("keyboardWillShow", show);
		win.removeEventListener("keyboardWillHide", hide);
		win.visualViewport?.removeEventListener("resize", schedule);
		doc.removeEventListener("focusin", onFocus);
		probe.remove();
	};
}

export function dialogSections(modal: Modal, titleText: string): { title: HTMLElement; body: HTMLElement; footer: HTMLElement } {
	const c = modal.contentEl;
	c.empty();
	c.addClass("ntsc-modal");
	// Mark the surrounding modal so styles.css can target it without :has().
	modal.modalEl.addClass("ntsc-has-modal");
	modal.containerEl.addClass("ntsc-has-modal");
	const title = c.createEl("h3", { text: titleText, cls: "ntsc-dialog-title" });
	const body = c.createDiv({ cls: "ntsc-dialog-body" });
	const footer = c.createDiv({ cls: "ntsc-dialog-footer" });
	return { title, body, footer };
}

export function dialogButton(parent: HTMLElement, text: string, onClick: () => void, kind: "normal" | "primary" | "warning" = "normal"): HTMLButtonElement {
	const b = parent.createEl("button", { text, cls: kind === "primary" ? "mod-cta" : kind === "warning" ? "mod-warning" : "", attr: { type: "button" } });
	b.addEventListener("click", onClick);
	return b;
}

export class ConfirmModal extends Modal {
	private cleanup: (() => void) | null = null;
	constructor(app: Modal["app"], private title: string, private message: string, private confirmText: string, private onConfirm: () => void | Promise<void>) { super(app); }
	onOpen(): void {
		const s = dialogSections(this, this.title);
		s.body.createEl("p", { text: this.message });
		dialogButton(s.footer, "Cancel", () => this.close());
		dialogButton(s.footer, this.confirmText, () => { this.close(); void Promise.resolve(this.onConfirm()).catch(() => { new Notice("Could not complete this action."); }); }, "warning");
		this.cleanup = manageDialog(this, s);
	}
	onClose(): void { this.cleanup?.(); this.cleanup = null; this.contentEl.empty(); }
}

export class EditModal extends Modal {
	private cleanup: (() => void) | null = null;
	private links: LinkSuggest | null = null;
	constructor(app: Modal["app"], private initial: string, private onSave: (text: string) => void | Promise<void>, private sourcePath = "") { super(app); }
	onOpen(): void {
		const s = dialogSections(this, "Edit message");
		const ta = s.body.createEl("textarea", { cls: "ntsc-edit-area", attr: { "aria-label": "Edit message" } });
		ta.value = this.initial;
		dialogButton(s.footer, "Cancel", () => this.close());
		dialogButton(s.footer, "Save", () => { this.close(); void Promise.resolve(this.onSave(ta.value)).catch(() => { new Notice("Could not save the message."); }); }, "primary");
		this.cleanup = manageDialog(this, s);
		this.links = new LinkSuggest(this.app, ta, () => this.sourcePath, () => null, () => this.scope);
	}
	onClose(): void {
		this.links?.destroy();
		this.links = null;
		this.cleanup?.();
		this.cleanup = null;
		this.contentEl.empty();
	}
}
