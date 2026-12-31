
export const PRESET_COLORS: Record<string, string> = {
	blue: "#0a84ff", teal: "#30b0c7", purple: "#bf5af2", pink: "#ff375f", orange: "#ff9f0a",
};

export interface ThemeColor { key: string; label: string; css: string; variable: string; }

export const THEME_COLORS: ThemeColor[] = [
	...["red", "orange", "yellow", "green", "cyan", "blue", "purple", "pink"].map((c) => ({
		key: "theme-" + c, label: "Theme " + c, css: "var(--color-" + c + ")", variable: "--color-" + c,
	})),
	{ key: "theme-accent", label: "Theme accent", css: "var(--interactive-accent)", variable: "--interactive-accent" },
	{ key: "theme-obsidian-accent", label: "Obsidian accent", css: "hsl(var(--accent-h), var(--accent-s), var(--accent-l))", variable: "--accent-h" },
];

export function normalizeHex(value: string): string | null {
	const v = value.trim();
	if (/^#[0-9a-f]{3}$/i.test(v)) return "#" + v.slice(1).split("").map((c) => c + c).join("").toLowerCase();
	if (/^#[0-9a-f]{6}$/i.test(v)) return v.toLowerCase();
	return null;
}

export const DEFAULT_CHAT_COLOR = "theme-vault-accent";
const FALLBACK_ACCENT = "hsl(var(--accent-h, 254), var(--accent-s, 80%), var(--accent-l, 68%))";
export const VAULT_ACCENT = "var(--nts-vault-accent, " + FALLBACK_ACCENT + ")";

type AccentApp = { vault: unknown };
let accentApp: AccentApp | null = null;
const accentDocs = new Map<Document, { previous: string; priority: string }>();

/** Read the vault's Appearance setting directly; a theme may override Obsidian's CSS accent variables. */
export function syncVaultAccent(doc?: Document): string {
	const vault = accentApp?.vault as { getConfig?: (key: string) => unknown } | undefined;
	const raw = vault?.getConfig?.("accentColor");
	let value = "";
	if (typeof raw === "string" && raw.trim()) {
		const candidate = raw.trim();
		value = normalizeHex(candidate) ?? (isCssColor(candidate) ? candidate : "");
	}
	const docs = new Set<Document>(accentDocs.keys());
	if (doc) docs.add(doc);
	for (const d of docs) {
		if (!d.body) continue;
		if (d.defaultView?.closed) { accentDocs.delete(d); continue; }
		const style = d.body.style;
		if (!accentDocs.has(d)) accentDocs.set(d, { previous: style.getPropertyValue("--nts-vault-accent"), priority: style.getPropertyPriority("--nts-vault-accent") });
		let resolved = value;
		if (!resolved) {
			// No custom accent: the same accent Obsidian itself shows in Appearance.
			const cs = d.defaultView?.getComputedStyle(d.body);
			const h = cs?.getPropertyValue("--accent-h").trim(), s = cs?.getPropertyValue("--accent-s").trim(), l = cs?.getPropertyValue("--accent-l").trim();
			resolved = h && s && l ? "hsl(" + h + ", " + s + ", " + l + ")" : FALLBACK_ACCENT;
		}
		if (style.getPropertyValue("--nts-vault-accent") !== resolved) style.setProperty("--nts-vault-accent", resolved);
		if (cachedContrast.get(d) === resolved && style.getPropertyValue("--nts-vault-text")) continue;
		// Text colors for the optional Chat Notes snippet in plain Markdown/reading views.
		const rgb = cssToRgb(d.body, "var(--nts-vault-accent)");
		for (const [name, factor] of [["--nts-vault-text", 1], ["--nts-vault-text-light", 0.92], ["--nts-vault-text-dark", 0.88]] as [string, number][]) {
			const text = readableText(rgb.map(c => c * factor) as RGB);
			if (style.getPropertyValue(name) !== text) style.setProperty(name, text);
		}
		cachedContrast.set(d, resolved);
	}
	return value;
}

const cachedContrast = new WeakMap<Document, string>();
const contrastDocs = new Map<Document, string>();
export function startVaultAccent(app: AccentApp): void {
	accentApp = app;
	syncVaultAccent(document);
	contrastDocs.set(document, accentSignature());
}
export function stopVaultAccent(): void {
	for (const [d, saved] of accentDocs) {
		if (!d.body) continue;
		if (saved.previous) d.body.style.setProperty("--nts-vault-accent", saved.previous, saved.priority);
		else d.body.style.removeProperty("--nts-vault-accent");
		for (const name of ["--nts-vault-text", "--nts-vault-text-light", "--nts-vault-text-dark"]) d.body.style.removeProperty(name);
	}
	accentDocs.clear();
	contrastDocs.clear();
	accentApp = null;
}
export function accentSignature(): string {
	return Array.from(document.body ? [document.body.style.getPropertyValue("--nts-vault-accent"), document.body.classList.contains("theme-dark") ? "dark" : "light"] : []).join("|");
}
export function vaultAccentChanged(): boolean {
	if (!accentApp) return false;
	syncVaultAccent(document);
	const next = accentSignature();
	if (contrastDocs.get(document) === next) return false;
	contrastDocs.set(document, next);
	return true;
}

const unusable = new Set(["inherit", "initial", "unset", "revert", "revert-layer", "currentcolor", "transparent"]);
function isCssColor(v: string): boolean {
	if (!v || unusable.has(v.toLowerCase())) return false;
	if (typeof CSS === "undefined" || typeof CSS.supports !== "function") return true;
	return CSS.supports("color", v);
}

export function isReadableColor(value: unknown): boolean {
	return resolveColorValue(value) !== null;
}

export function resolveColor(value: unknown): string {
	return resolveColorValue(value) ?? VAULT_ACCENT;
}

function resolveColorValue(value: unknown): string | null {
	if (typeof value !== "string") return null;
	const v = value.trim().toLowerCase();
	if (!v) return null;
	if (v === DEFAULT_CHAT_COLOR || v === "vault-accent") return VAULT_ACCENT;
	if (Object.prototype.hasOwnProperty.call(PRESET_COLORS, v)) return PRESET_COLORS[v];
	const theme = THEME_COLORS.find((c) => c.key === v);
	if (theme) return theme.css;
	if (/^theme-[a-z0-9-]+$/.test(v)) {
		// Additional color offered from the user's Style Settings.
		const variable = v.slice("theme-".length);
		return "var(--" + variable + ", " + VAULT_ACCENT + ")";
	}
	if (/^#(?:[0-9a-f]{3}|[0-9a-f]{4}|[0-9a-f]{6}|[0-9a-f]{8})$/.test(v)) {
		if ((v.length === 5 && v.slice(4) === "0") || (v.length === 9 && v.slice(7) === "00")) return null;
		return v;
	}
	if (/^[a-z]{3,30}$/.test(v)) return isCssColor(v) ? v : null;
	if (/^(rgb|rgba|hsl|hsla)\([0-9.,%\s/]+\)$/.test(v)) return isCssColor(v) ? v : null;
	return null;
}

/** Resolve a chat color in context, including a Style Settings color the current theme no longer has. */
export function effectiveColor(context: HTMLElement, value: unknown): string {
	const css = resolveColor(value);
	if (css === VAULT_ACCENT || !css.startsWith("var(")) return css;
	// Built-in theme choices keep their existing behavior.
	if (THEME_COLORS.some((c) => c.css === css)) return css;
	const variable = css.slice(4).split(',')[0].replace(')', '');
	if (!variable) return css;
	const computed = context.ownerDocument.defaultView?.getComputedStyle(context.isConnected ? context : context.ownerDocument.body).getPropertyValue(variable).trim() ?? "";
	return computed ? css : VAULT_ACCENT;
}

export type RGB = [number, number, number];

export function hexToRgb(hex: string): RGB {
	const h = normalizeHex(hex) ?? "#000000";
	return [parseInt(h.slice(1, 3), 16), parseInt(h.slice(3, 5), 16), parseInt(h.slice(5, 7), 16)];
}
export function rgbToHex(rgb: RGB): string {
	return "#" + rgb.map((n) => Math.max(0, Math.min(255, Math.round(n))).toString(16).padStart(2, "0")).join("");
}
function luminance(rgb: RGB): number {
	const [r, g, b] = rgb.map((n) => {
		const c = n / 255;
		return c <= 0.04045 ? c / 12.92 : Math.pow((c + 0.055) / 1.055, 2.4);
	});
	return 0.2126 * r + 0.7152 * g + 0.0722 * b;
}
export function contrastRatio(a: RGB, b: RGB): number {
	const x = luminance(a), y = luminance(b);
	return (Math.max(x, y) + 0.05) / (Math.min(x, y) + 0.05);
}
export function readableText(rgb: RGB): "#000000" | "#ffffff" {
	return contrastRatio(rgb, [0, 0, 0]) >= contrastRatio(rgb, [255, 255, 255]) ? "#000000" : "#ffffff";
}

let canvas: HTMLCanvasElement | null = null;
/** Convert any CSS color, including theme variables, to RGB. */
export function cssToRgb(context: HTMLElement, css: string): RGB {
	const probe = context.createSpan({ cls: "ntsc-color-probe", attr: { "aria-hidden": "true" } });
	probe.style.color = css;
	const computed = getComputedStyle(probe).color;
	probe.remove();
	const m = /^rgba?\(\s*([\d.]+)[,\s]+([\d.]+)[,\s]+([\d.]+)/.exec(computed);
	if (m) return [Number(m[1]), Number(m[2]), Number(m[3])];
	if (!canvas) canvas = createEl("canvas");
	canvas.width = canvas.height = 1;
	const ctx = canvas.getContext("2d", { willReadFrequently: true });
	if (!ctx) return [10, 132, 255];
	ctx.clearRect(0, 0, 1, 1);
	ctx.fillStyle = "#000000";
	ctx.fillStyle = computed;
	ctx.fillRect(0, 0, 1, 1);
	const d = ctx.getImageData(0, 0, 1, 1).data;
	return [d[0], d[1], d[2]];
}

export function applyChatColor(el: HTMLElement, color: unknown): void {
	if (accentApp) syncVaultAccent(el.ownerDocument);
	const css = effectiveColor(el, color);
	el.toggleClass("ntsc-uses-vault-accent", css === VAULT_ACCENT);
	el.style.setProperty("--ntsc-color", css);
	const rgb = cssToRgb(el, css);
	const dark = el.ownerDocument.body.hasClass("theme-dark");
	const factor = dark ? 0.86 : el.ownerDocument.body.hasClass("theme-light") ? 0.92 : 1;
	const bubble = rgb.map((c) => c * factor) as RGB;
	const text = readableText(bubble);
	el.style.setProperty("--ntsc-text", text);
	el.style.setProperty("--ntsc-code-bg", text === "#000000" ? "rgba(0,0,0,0.10)" : "rgba(255,255,255,0.18)");
	el.style.setProperty("--ntsc-send-text", readableText(rgb));
}

export function validEmoji(value: unknown): string {
	if (typeof value !== "string") return "";
	const v = value.trim();
	if (!v || v.length > 32 || /[{}<>[\]\r\n]/.test(v)) return "";
	if (!/[\p{Extended_Pictographic}\p{Regional_Indicator}\p{Emoji_Presentation}\u20e3]/u.test(v)) return "";
	const Seg = (Intl as unknown as { Segmenter?: new (locales?: string, options?: { granularity: string }) => { segment(s: string): Iterable<unknown> } }).Segmenter;
	if (Seg) {
		const count = Array.from(new Seg(undefined, { granularity: "grapheme" }).segment(v)).length;
		if (count > 2) return "";
	}
	return v;
}

export type AvatarKind = "emoji" | "icon" | "image";
export interface ChatAppearance {
	color: string;
	kind: AvatarKind;
	emoji: string;
	icon: string;
	image: string;
}
type FM = Record<string, unknown>;

export function imagePath(value: unknown): string {
	if (typeof value !== "string") return "";
	let v = value.trim();
	if (!v || /^(?:https?:|data:|javascript:|file:|blob:)/i.test(v)) return "";
	const wiki = /^!?\[\[([^\]]+)\]\]$/.exec(v);
	if (wiki) v = wiki[1].split("|")[0].trim();
	else {
		const md = /^!?\[[^\]]*\]\((.*)\)$/.exec(v);
		if (md) { v = md[1].replace(/^<|>$/g, ""); try { v = decodeURIComponent(v); } catch { /* keep literal path */ } }
	}
	if (/^(?:https?:|data:|javascript:|file:|blob:)/i.test(v)) return "";
	return v;
}

export function readAppearance(fm: FM): ChatAppearance {
	const stored = typeof fm["color"] === "string" ? fm["color"].trim() : "";
	const color = !isReadableColor(stored) || stored.toLowerCase() === "vault-accent" ? DEFAULT_CHAT_COLOR : stored;
	const emoji = typeof fm["emoji"] === "string" ? fm["emoji"].trim() : "";
	const icon = typeof fm["icon"] === "string" && /^[a-z0-9][a-z0-9-]*$/i.test(fm["icon"].trim()) ? fm["icon"].trim() : "";
	const image = imagePath(fm["image"]);
	const kind: AvatarKind = image ? "image" : icon ? "icon" : "emoji";
	return { color, kind, emoji, icon, image };
}

export function colorClass(color: string): string {
	const c = color.trim().toLowerCase();
	if (!isReadableColor(c) || c === "vault-accent") return "nts-" + DEFAULT_CHAT_COLOR;
	if (Object.prototype.hasOwnProperty.call(PRESET_COLORS, c) || /^theme-[a-z0-9-]+$/.test(c)) return "nts-" + c;
	return "nts-custom";
}

export function writeAppearance(fm: FM, a: ChatAppearance): void {
	const hex = normalizeHex(a.color);
	fm["color"] = hex ?? (!isReadableColor(a.color) || a.color.trim().toLowerCase() === "vault-accent" ? DEFAULT_CHAT_COLOR : a.color);
	delete fm["icon"];
	delete fm["image"];
	if (a.kind === "icon") {
		fm["emoji"] = "";
		fm["icon"] = a.icon;
	} else if (a.kind === "image") {
		fm["emoji"] = "";
		fm["image"] = "[[" + imagePath(a.image) + "]]";
	} else {
		fm["emoji"] = validEmoji(a.emoji) || "💬";
	}
	const old = fm["cssclasses"] ?? fm["cssclass"];
	const existing = Array.isArray(old) ? old.map(String) : typeof old === "string" ? old.split(/[\s,]+/).filter(Boolean) : [];
	fm["cssclasses"] = ["nts-chat", colorClass(String(fm["color"])), ...existing.filter((c) => c !== "nts-chat" && !/^nts-/.test(c) && /^[a-zA-Z_][\w-]*$/.test(c))];
	if ("cssclass" in fm) delete fm["cssclass"];
}
