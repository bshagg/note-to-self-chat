import { currentFrontmatter } from "./saved-appearance";

import { App, TFile, getIcon, setIcon } from "obsidian";
import { ChatAppearance, readAppearance, validEmoji } from "./appearance";

export const IMAGE_EXT = /\.(png|jpe?g|gif|webp|bmp|avif|heic|heif|svg)$/i;

export function findVaultImage(app: App, path: string, source = ""): TFile | null {
	if (!path) return null;
	const direct = app.vault.getAbstractFileByPath(path);
	const f = direct instanceof TFile ? direct : app.metadataCache.getFirstLinkpathDest(path, source);
	return f && IMAGE_EXT.test(f.path) ? f : null;
}

export function renderAvatar(app: App, el: HTMLElement, a: ChatAppearance, source = "", previewUrl = ""): void {
	el.empty();
	el.removeClass("is-image");
	el.removeClass("is-emoji");
	const fallback = () => { el.empty(); el.removeClass("is-image"); setIcon(el.createSpan({ cls: "ntsc-avatar-icon" }), "message-circle"); };
	if (a.kind === "image") {
		const f = previewUrl ? null : findVaultImage(app, a.image, source);
		const url = previewUrl || (f ? app.vault.getResourcePath(f) : "");
		if (!url) { fallback(); return; }
		const img = el.createEl("img", { cls: "ntsc-avatar-image", attr: { src: url, alt: "", draggable: "false" } });
		el.addClass("is-image");
		img.addEventListener("error", fallback, { once: true });
		return;
	}
	if (a.kind === "icon") {
		if (a.icon && getIcon(a.icon)) { setIcon(el.createSpan({ cls: "ntsc-avatar-icon" }), a.icon); return; }
		fallback(); return;
	}
	const emoji = a.emoji ? validEmoji(a.emoji) : "💬";
	if (!emoji) { fallback(); return; }
	el.addClass("is-emoji");
	el.createSpan({ cls: "ntsc-avatar-emoji", text: emoji });
}

export function renderFileAvatar(app: App, el: HTMLElement, f: TFile): void {
	renderAvatar(app, el, readAppearance(currentFrontmatter(f, app.metadataCache.getFileCache(f)?.frontmatter)), f.path);
}

export function avatarText(fm: Record<string, unknown>): string {
	const a = readAppearance(fm);
	if (a.kind !== "emoji") return "";
	return a.emoji ? validEmoji(a.emoji) : "💬";
}
