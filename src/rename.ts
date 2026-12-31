export interface NamedFile { path: string; basename: string; extension?: string; }

export function renameError(value: string, currentPath: string, currentName: string, parentPath: string, files: NamedFile[]): string {
	const name = value.trim();
	if (name === currentName) return "";
	if (currentPath.toLowerCase() === "note to self/me.md") return "Me keeps its name because Open Me opens it by this name.";
	if (!name) return "Give the chat a name.";
	if (/[\\/:*?"<>|#^[\]]/.test(name) || Array.from(name).some((c) => c.charCodeAt(0) < 32))
		return 'Names cannot contain \\ / : * ? " < > | # ^ [ or ].';
	if (name.startsWith(".") || name.endsWith(".")) return "A name cannot start or end with a period.";
	if (/^(con|prn|aux|nul|com[1-9]|lpt[1-9])(?:\..*)?$/i.test(name)) return "This name is reserved. Choose another name.";
	if (new TextEncoder().encode(name + ".md").length > 200) return "This name is too long.";
	const lower = name.toLowerCase();
	const destination = ((parentPath && parentPath !== "/" ? parentPath + "/" : "") + name + ".md").toLowerCase();
	for (const f of files) {
		if (f.path === currentPath) continue;
		if (f.path.toLowerCase() === destination || (f.extension === "md" && f.basename.toLowerCase() === lower))
			return 'A note or file named "' + name + '" already exists.';
	}
	return "";
}
