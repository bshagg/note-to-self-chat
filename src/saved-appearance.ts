type FM = Record<string, unknown>;
const saved = new WeakMap<object, { data: FM; time: number }>();
const keys = ["emoji", "icon", "image", "color", "cssclasses", "msgColor", "tagline"];

function same(a: FM, b: FM): boolean {
	return keys.every((k) => JSON.stringify(a[k]) === JSON.stringify(b[k]));
}

/** Use the just-saved settings until Obsidian's metadata cache catches up. */
export function rememberSaved(file: object, data: FM): void {
	saved.set(file, { data: { ...data }, time: Date.now() });
}

export function currentFrontmatter(file: object, cached: FM | undefined): FM {
	const s = saved.get(file);
	if (!s) return cached ?? {};
	if (Date.now() - s.time > 5000 || same(s.data, cached ?? {})) {
		saved.delete(file);
		return cached ?? {};
	}
	return s.data;
}
