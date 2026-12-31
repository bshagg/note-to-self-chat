// Message format for Note to Self Chat.
// Compatible with the Chat Notes plugin's chat-message blocks.

export interface Segment {
	kind: "raw" | "message";
	/** Exact source text of this segment. */
	raw: string;
}

export interface MessageSegment extends Segment {
	kind: "message";
	fence: string;
	eol: string;
	headerLines: string[];
	id: string;
	author: string;
	timestamp: string;
	pinned: boolean;
	replyTo: string | null;
	bodyRaw: string;
	body: string;
	canonical: boolean;
	unclosed: boolean;
}

export interface ChatDoc { segments: Segment[]; }

const OPEN_RE = /^(`{4,})chat-message[ \t]*$/;

function splitKeepEol(text: string): string[] {
	const out: string[] = [];
	let start = 0;
	for (let i = 0; i < text.length; i++) {
		if (text.charCodeAt(i) === 10) { out.push(text.slice(start, i + 1)); start = i + 1; }
	}
	if (start < text.length) out.push(text.slice(start));
	return out;
}

function stripEol(line: string): { text: string; eol: string } {
	if (line.endsWith("\r\n")) return { text: line.slice(0, -2), eol: "\r\n" };
	if (line.endsWith("\n")) return { text: line.slice(0, -1), eol: "\n" };
	return { text: line, eol: "" };
}

function isCloseLine(text: string, fenceLen: number): boolean {
	const m = /^(`+)[ \t]*$/.exec(text);
	return !!m && m[1].length >= fenceLen;
}
function isSeparator(text: string): boolean { return /^~~~[ \t]*$/.test(text); }

export function frontmatterEnd(text: string): number {
	const lines = splitKeepEol(text);
	if (!lines.length) return 0;
	if (stripEol(lines[0]).text.replace(/^\uFEFF/, "") !== "---") return 0;
	let off = lines[0].length;
	for (let i = 1; i < lines.length; i++) {
		off += lines[i].length;
		const t = stripEol(lines[i]).text;
		if (t === "---" || t === "...") return off;
	}
	return 0;
}

function headerValue(headerLines: string[], key: string): string | null {
	for (const h of headerLines) {
		const m = /^([A-Za-z_][A-Za-z0-9_-]*):[ \t]?(.*)$/.exec(h);
		if (m && m[1] === key) return m[2].trim();
	}
	return null;
}

function splitBody(bodyRaw: string): { body: string; canonical: boolean } {
	// Canonical Chat Notes body: blank line, text, blank line.
	const m = /^(\r?\n)([\s\S]*?)\r?\n\r?\n$/.exec(bodyRaw);
	if (m) return { body: m[2], canonical: true };
	if (/^\r?\n\r?\n$/.test(bodyRaw)) return { body: "", canonical: true };
	let b = bodyRaw;
	if (b.endsWith("\r\n")) b = b.slice(0, -2); else if (b.endsWith("\n")) b = b.slice(0, -1);
	return { body: b, canonical: false };
}

export function parseChat(text: string): ChatDoc {
	const segments: Segment[] = [];
	const fmEnd = frontmatterEnd(text);
	let rawBuf = text.slice(0, fmEnd);
	const lines = splitKeepEol(text.slice(fmEnd));
	let i = 0;
	const flushRaw = () => { if (rawBuf.length) segments.push({ kind: "raw", raw: rawBuf }); rawBuf = ""; };
	while (i < lines.length) {
		const open = stripEol(lines[i]);
		const m = OPEN_RE.exec(open.text);
		if (!m) { rawBuf += lines[i]; i++; continue; }
		const fence = m[1];
		let sep = -1; let close = -1; let bad = false;
		for (let j = i + 1; j < lines.length; j++) {
			const t = stripEol(lines[j]).text;
			if (isCloseLine(t, fence.length)) { bad = true; break; }
			if (isSeparator(t)) { sep = j; break; }
			if (!/^[A-Za-z_][A-Za-z0-9_-]*:/.test(t) && t.trim() !== "") { bad = true; break; }
		}
		if (bad || sep < 0) { rawBuf += lines[i]; i++; continue; }
		for (let j = sep + 1; j < lines.length; j++) {
			if (isCloseLine(stripEol(lines[j]).text, fence.length)) { close = j; break; }
		}
		const eol = open.eol || "\n";
		const headerLines: string[] = [];
		for (let j = i + 1; j < sep; j++) headerLines.push(stripEol(lines[j]).text);
		const bodyEnd = close < 0 ? lines.length : close;
		let bodyRaw = "";
		for (let j = sep + 1; j < bodyEnd; j++) bodyRaw += lines[j];
		let raw = "";
		const last = close < 0 ? lines.length - 1 : close;
		for (let j = i; j <= last; j++) raw += lines[j];
		const sb = splitBody(bodyRaw);
		flushRaw();
		const pinnedVal = headerValue(headerLines, "pinned");
		const seg: MessageSegment = {
			kind: "message", raw, fence, eol, headerLines,
			id: headerValue(headerLines, "id") ?? "",
			author: headerValue(headerLines, "author") ?? "",
			timestamp: headerValue(headerLines, "timestamp") ?? "",
			pinned: pinnedVal !== null && /^(true|yes)$/i.test(pinnedVal),
			replyTo: headerValue(headerLines, "reply_to"),
			bodyRaw, body: sb.body, canonical: sb.canonical, unclosed: close < 0,
		};
		segments.push(seg);
		i = last + 1;
	}
	flushRaw();
	return { segments };
}

export function serializeChat(doc: ChatDoc): string { return doc.segments.map((s) => s.raw).join(""); }
export function messages(doc: ChatDoc): MessageSegment[] { return doc.segments.filter((s): s is MessageSegment => s.kind === "message"); }

function longestBacktickLine(lines: string[]): number {
	let max = 0;
	for (const l of lines) { const m = /^(`+)[ \t]*$/.exec(l); if (m) max = Math.max(max, m[1].length); }
	return max;
}

export function nextId(doc: ChatDoc): string {
	let max = BigInt(0);
	for (const m of messages(doc)) if (/^\d+$/.test(m.id)) { const v = BigInt(m.id); if (v > max) max = v; }
	return (max + BigInt(1)).toString();
}

export interface NewMessage { id: string; author: string; timestamp: string; body: string; pinned?: boolean; replyTo?: string | null; }

export function buildBlock(msg: NewMessage, eol = "\n"): string {
	const bodyLines = msg.body.split(/\r?\n/);
	const fence = "`".repeat(Math.max(4, longestBacktickLine(bodyLines) + 1));
	const header = ["id: " + msg.id, "author: " + msg.author, "timestamp: " + msg.timestamp];
	if (msg.pinned) header.push("pinned: true");
	if (msg.replyTo) header.push("reply_to: " + msg.replyTo);
	return [fence + "chat-message", ...header, "~~~", "", bodyLines.join(eol), "", fence].join(eol) + eol;
}

function detectEol(text: string): string { return text.includes("\r\n") ? "\r\n" : "\n"; }

function appendChunk(text: string, chunk: string): string {
	const eol = detectEol(text || chunk);
	let prefix = text;
	if (prefix.length && !prefix.endsWith("\n")) prefix += eol;
	if (prefix.trim().length && !/\n[ \t]*\r?\n$/.test(prefix)) prefix += eol;
	if (!chunk.endsWith("\n")) chunk += eol;
	return prefix + chunk;
}

export function appendMessage(text: string, msg: NewMessage): string {
	return appendChunk(text, buildBlock(msg, detectEol(text)));
}

function findMessage(doc: ChatDoc, id: string, occurrence = 0): number {
	let seen = 0;
	for (let i = 0; i < doc.segments.length; i++) {
		const s = doc.segments[i];
		if (s.kind === "message" && (s as MessageSegment).id === id) { if (seen === occurrence) return i; seen++; }
	}
	return -1;
}

function setHeader(m: MessageSegment, key: string, value: string | null): string[] {
	const lines = m.headerLines.slice();
	const idx = lines.findIndex((h) => { const mm = /^([A-Za-z_][A-Za-z0-9_-]*):/.exec(h); return !!mm && mm[1] === key; });
	if (value === null) { if (idx >= 0) lines.splice(idx, 1); }
	else if (idx >= 0) lines[idx] = key + ": " + value;
	else lines.push(key + ": " + value);
	return lines;
}

function rebuild(m: MessageSegment, headerLines: string[], bodyRaw: string, fence = m.fence): string {
	const eol = m.eol;
	const endsWithBreak = m.raw.endsWith("\n");
	let out = [fence + "chat-message", ...headerLines, "~~~"].join(eol) + eol + bodyRaw;
	if (bodyRaw.length && !bodyRaw.endsWith("\n")) out += eol;
	if (m.unclosed) return out;
	out += fence;
	if (endsWithBreak) out += eol;
	return out;
}

export function setPinned(text: string, id: string, pinned: boolean, occurrence = 0): string {
	const doc = parseChat(text);
	const i = findMessage(doc, id, occurrence);
	if (i < 0) return text;
	const m = doc.segments[i] as MessageSegment;
	doc.segments[i] = { ...m, raw: rebuild(m, setHeader(m, "pinned", pinned ? "true" : null), m.bodyRaw) };
	return serializeChat(doc);
}

export function editMessage(text: string, id: string, newBody: string, occurrence = 0): string {
	const doc = parseChat(text);
	const i = findMessage(doc, id, occurrence);
	if (i < 0) return text;
	const m = doc.segments[i] as MessageSegment;
	const eol = m.eol;
	const bodyLines = newBody.split(/\r?\n/);
	const needed = Math.max(4, longestBacktickLine(bodyLines) + 1);
	const bodyRaw = eol + bodyLines.join(eol) + eol + eol;
	const fence = needed > m.fence.length ? "`".repeat(needed) : m.fence;
	doc.segments[i] = { ...m, raw: rebuild(m, m.headerLines, bodyRaw, fence) };
	return serializeChat(doc);
}

export function deleteMessage(text: string, id: string, occurrence = 0): string {
	const doc = parseChat(text);
	const i = findMessage(doc, id, occurrence);
	if (i < 0) return text;
	doc.segments.splice(i, 1);
	return serializeChat(doc);
}

export function cutMessage(text: string, id: string, occurrence = 0): { text: string; block: string | null; message: MessageSegment | null } {
	const doc = parseChat(text);
	const i = findMessage(doc, id, occurrence);
	if (i < 0) return { text, block: null, message: null };
	const m = doc.segments[i] as MessageSegment;
	doc.segments.splice(i, 1);
	return { text: serializeChat(doc), block: m.raw, message: m };
}

export function pasteBlock(target: string, block: string, message: MessageSegment): string {
	const doc = parseChat(target);
	const taken = new Set(messages(doc).map((m) => m.id));
	let lines = splitKeepEol(block);
	if (!message.id || taken.has(message.id)) {
		const nid = nextId(doc);
		let replaced = false;
		for (let j = 1; j < lines.length; j++) {
			const t = stripEol(lines[j]);
			if (isSeparator(t.text)) break;
			if (/^id:/.test(t.text)) { lines[j] = "id: " + nid + t.eol; replaced = true; break; }
		}
		if (!replaced) { const first = stripEol(lines[0]); lines.splice(1, 0, "id: " + nid + (first.eol || "\n")); }
	}
	for (let j = 1; j < lines.length; j++) {
		const t = stripEol(lines[j]);
		if (isSeparator(t.text)) break;
		if (/^reply_to:/.test(t.text)) { lines.splice(j, 1); break; }
	}
	return appendChunk(target, lines.join(""));
}

export function parseTimestamp(ts: string): Date | null {
	const s = ts.trim();
	let m = /^(\d{1,2})\.(\d{1,2})\.(\d{4})(?:[ ,]+(\d{1,2}):(\d{2}))?/.exec(s);
	if (m) return new Date(+m[3], +m[2] - 1, +m[1], m[4] ? +m[4] : 0, m[5] ? +m[5] : 0);
	m = /^(\d{4})-(\d{1,2})-(\d{1,2})(?:[ T]+(\d{1,2}):(\d{2}))?/.exec(s);
	if (m) return new Date(+m[1], +m[2] - 1, +m[3], m[4] ? +m[4] : 0, m[5] ? +m[5] : 0);
	return null;
}

export function formatTimestamp(d: Date): string {
	const p = (n: number) => String(n).padStart(2, "0");
	return p(d.getDate()) + "." + p(d.getMonth() + 1) + "." + d.getFullYear() + " " + p(d.getHours()) + ":" + p(d.getMinutes());
}

export function previewText(body: string): string {
	return body
		.replace(/!\[\[([^\]|]+)(?:\|[^\]]*)?\]\]/g, "📷")
		.replace(/!\[([^\]]*)\]\([^)]*\)/g, "📷")
		.replace(/\[\[([^\]|]+)\|([^\]]+)\]\]/g, "$2")
		.replace(/\[\[([^\]]+)\]\]/g, "$1")
		.replace(/^> \[!ocr-extractor\]-.*$/gm, "")
		.replace(/^> ?/gm, "")
		.replace(/^(`{3,}|~{3,}).*$/gm, "")
		.replace(/[*_`~]/g, "")
		.replace(/\s+/g, " ")
		.trim();
}
