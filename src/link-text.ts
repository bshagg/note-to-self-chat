export interface LinkContext {
	start: number;
	end: number;
	query: string;
	alias: string | null;
}

/** Find the unfinished or edited wikilink around the cursor. */
export function linkContext(value: string, cursor: number, selectionEnd: number = cursor): LinkContext | null {
	if (cursor !== selectionEnd) return null;
	const before = value.slice(0, cursor);
	const start = before.lastIndexOf("[[");
	if (start < 0) return null;
	const inner = before.slice(start + 2);
	if (/[[\]\r\n]/.test(inner)) return null;

	const after = value.slice(cursor);
	let end = cursor;
	let tail = "";
	const closing = /^([^[\]\r\n]*?)(\]\]?)/.exec(after);
	if (closing) {
		// Don't consume a later, separate link's closing brackets.
		const between = closing[1];
		if (between.length === 0 || !/\n/.test(between)) {
			tail = between;
			end = cursor + closing[0].length;
			// A single closing bracket farther away is probably ordinary text.
			if (closing[2].length === 1 && between.length > 0) {
				end = cursor;
				tail = "";
			}
		}
	}
	const full = inner + tail;
	const pipe = full.indexOf("|");
	return {
		start,
		end,
		query: pipe < 0 ? inner : inner.slice(0, pipe),
		alias: pipe < 0 ? null : full.slice(pipe + 1),
	};
}

export function insertLink(value: string, ctx: LinkContext, link: string): { value: string; cursor: number } {
	return {
		value: value.slice(0, ctx.start) + link + value.slice(ctx.end),
		cursor: ctx.start + link.length,
	};
}

export function headingLinkText(heading: string): string {
	return heading.replace(/[#|^:%[\]]/g, " ").replace(/\s+/g, " ").trim();
}
