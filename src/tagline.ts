export const TAGLINE_LIMIT = 100;

/** A tagline is plain text on a single line. */
export function readTagline(value: unknown): string {
	if (typeof value !== "string" && typeof value !== "number" && typeof value !== "boolean") return "";
	return String(value).replace(/[\r\n\t]+/g, " ").replace(/\s+/g, " ").trim();
}

export function limitTagline(value: string): string {
	const clean = readTagline(value);
	const chars = Array.from(clean);
	if (chars.length <= TAGLINE_LIMIT) return clean;
	let cut = chars.slice(0, TAGLINE_LIMIT);
	// Don't leave half of a joined emoji or a dangling modifier.
	while (cut.length && (cut[cut.length - 1] === "\u200d" || cut[cut.length - 1] === "\ufe0f")) cut.pop();
	return cut.join("").trim();
}
