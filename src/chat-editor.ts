import { Crop } from "./crop-math";
import { limitTagline, readTagline, TAGLINE_LIMIT } from "./tagline";
import { CropModal, CropSource, decodeCropSource, releaseCropSource } from "./crop-dialog";

import { App, ColorComponent, Modal, Notice, Platform, TFile, getIconIds, normalizePath, setIcon } from "obsidian";
import type NoteToSelfChatPlugin from "./main";
import { ATTACH_DIR, ME_PATH, createChat, ensureFolder, isChatFile, safeChatName } from "./common";
import { renameError } from "./rename";
import { currentFrontmatter, rememberSaved } from "./saved-appearance";
import { AvatarKind, ChatAppearance, DEFAULT_CHAT_COLOR, imagePath, PRESET_COLORS, THEME_COLORS, ThemeColor, applyChatColor, cssToRgb, normalizeHex, readAppearance, resolveColor, rgbToHex, validEmoji, writeAppearance } from "./appearance";
import { IMAGE_EXT, findVaultImage, renderAvatar } from "./avatar";
import { dialogButton, dialogSections, manageDialog } from "./dialogs";

interface PendingImage { blob: Blob; url: string; name: string; }

export class NewChatModal extends Modal {
	private cleanup: (() => void) | null = null;
	private pending: PendingImage | null = null;
	private closed = false;
	private busy = false;
	private imageSeq = 0;
	private imageLoading = false;
	private cropModal: CropModal | null = null;
	private cropSource: CropSource | null = null;
	private cropState: Crop | undefined;
	private cropLimited = false;

	constructor(app: App, private plugin: NoteToSelfChatPlugin, private file: TFile | null = null) { super(app); }

	onOpen(): void {
		this.closed = false;
		const file = this.file;
		const original = file ? readAppearance(currentFrontmatter(file, this.app.metadataCache.getFileCache(file)?.frontmatter)) : null;
		const state: ChatAppearance = original ? { ...original } : { color: DEFAULT_CHAT_COLOR, kind: "emoji", emoji: "💬", icon: "", image: "" };
		let emojiText = original ? (original.kind === "emoji" ? (original.emoji || "💬") : "💬") : "💬";
		let name = file?.basename ?? "";
		let hexInvalid = false;
		const s = dialogSections(this, file ? "Edit chat" : "New chat");
		this.modalEl.addClass("ntsc-editor-modal");

		const preview = s.body.createDiv({ cls: "ntsc-editor-preview", attr: { "aria-label": "Preview" } });
		const previewTop = preview.createDiv({ cls: "ntsc-editor-preview-top" });
		const previewAvatar = previewTop.createDiv({ cls: "ntsc-avatar ntsc-editor-avatar" });
		const previewName = previewTop.createDiv({ cls: "ntsc-editor-preview-name" });
		preview.createDiv({ cls: "ntsc-bubble ntsc-preview-bubble", text: "Preview message" });

		const nameField = s.body.createDiv({ cls: "ntsc-field" });
		const nameLabel = nameField.createEl("label", { cls: "ntsc-field-label" });
		nameLabel.createSpan({ text: "Name" });
		nameLabel.addClass("ntsc-name-label");
		const nameInput = nameLabel.createEl("input", { cls: "ntsc-name-input", attr: { type: "text", placeholder: "Chat name", "aria-label": "Chat name", enterkeyhint: "done" } });
		nameInput.value = name;
		const locked = !!file && file.path.toLowerCase() === ME_PATH.toLowerCase();
		const nameErrorEl = nameField.createDiv({ cls: "ntsc-error ntsc-name-error", attr: { role: "alert" } });
		if (locked) {
			nameInput.readOnly = true;
			const hint = nameField.createDiv({ cls: "ntsc-hint ntsc-name-locked", text: "Me can't be renamed because the Open Me command and the QuickAdd Open Me choice open Note to Self/Me.md. You can still change its picture and color." });
			hint.id = "ntsc-name-locked-" + Math.random().toString(36).slice(2);
			nameInput.setAttribute("aria-describedby", hint.id);
		}
		const nameError = (): string => file
			? renameError(name, file.path, file.basename, file.parent?.path ?? "", this.app.vault.getFiles().map((x) => ({ path: x.path, basename: x.basename, extension: x.extension })))
			: "";

		const initialTagline = file ? readTagline(currentFrontmatter(file, this.app.metadataCache.getFileCache(file)?.frontmatter)["tagline"]) : "";
		const taglineField = s.body.createDiv({ cls: "ntsc-field" });
		const taglineLabel = taglineField.createEl("label", { cls: "ntsc-field-label" });
		taglineLabel.createSpan({ text: "Tagline" });
		const taglineInput = taglineLabel.createEl("input", { cls: "ntsc-tagline-input", attr: { type: "text", placeholder: "Optional", "aria-label": "Tagline", enterkeyhint: "done" } });
		taglineInput.value = initialTagline;

		const appearance = s.body.createDiv({ cls: "ntsc-field" });
		appearance.createDiv({ cls: "ntsc-field-label", text: "Picture" });
		const tabs = appearance.createDiv({ cls: "ntsc-tabs", attr: { role: "tablist", "aria-label": "Chat picture" } });
		const panels = {
			emoji: appearance.createDiv({ cls: "ntsc-panel" }),
			icon: appearance.createDiv({ cls: "ntsc-panel" }),
			image: appearance.createDiv({ cls: "ntsc-panel" }),
		};
		const emojiInput = panels.emoji.createEl("input", { cls: "ntsc-emoji-input", attr: { type: "text", "aria-label": "Emoji", autocomplete: "off", enterkeyhint: "done" } });
		emojiInput.value = emojiText;
		const emojiErrorEl = panels.emoji.createDiv({ cls: "ntsc-error", attr: { role: "alert" } });

		// Lazy icon picker: only a small batch is drawn at a time.
		const iconSearch = panels.icon.createEl("input", { cls: "ntsc-wide-input", attr: { type: "search", placeholder: "Search icons", "aria-label": "Search icons", autocomplete: "off", enterkeyhint: "search" } });
		const iconStatus = panels.icon.createDiv({ cls: "ntsc-hint" });
		const iconGrid = panels.icon.createDiv({ cls: "ntsc-icon-grid", attr: { role: "listbox", "aria-label": "Icons" } });
		let iconsBuilt = false;
		let allIcons: string[] = [];
		let matches: string[] = [];
		let shown = 0;
		const moreIcons = dialogButton(panels.icon, "Show more icons", () => renderIcons(false));
		moreIcons.addClass("ntsc-more-icons");

		const imageActions = panels.image.createDiv({ cls: "ntsc-image-actions" });
		const fileInput = panels.image.createEl("input", { cls: "ntsc-file-input", attr: { type: "file", accept: "image/*", "aria-label": "Choose a photo" } });
		const library = panels.image.createDiv({ cls: "ntsc-library" });
		library.hidden = true;
		const librarySearch = library.createEl("input", { cls: "ntsc-wide-input", attr: { type: "search", placeholder: "Search vault images", "aria-label": "Search vault images" } });
		const libraryGrid = library.createDiv({ cls: "ntsc-library-grid" });
		let libraryLimit = 24;
		const libraryMore = dialogButton(library, "Show more images", () => { libraryLimit += 24; renderLibrary(false); });
		const imageStatus = panels.image.createDiv({ cls: "ntsc-hint" });

		const colors = s.body.createDiv({ cls: "ntsc-field" });
		colors.createDiv({ cls: "ntsc-field-label", text: "Color" });
		const vaultButton = colors.createEl("button", { cls: "ntsc-vault-accent", attr: { type: "button", "aria-label": "Vault accent", "data-color": DEFAULT_CHAT_COLOR } });
		vaultButton.createSpan({ cls: "ntsc-vault-accent-dot", attr: { "aria-hidden": "true" } });
		vaultButton.createSpan({ text: "Vault accent" });
		const vaultCheck = vaultButton.createSpan({ cls: "ntsc-vault-accent-check", attr: { "aria-hidden": "true" } });
		setIcon(vaultCheck, "check");
		vaultButton.addEventListener("click", () => {
			state.color = DEFAULT_CHAT_COLOR;
			hexInvalid = false;
			syncCustom();
			update();
		});
		const preset = colorRow(colors, "Presets");
		const theme = colorRow(colors, "Theme");
		const customRow = colors.createDiv({ cls: "ntsc-custom-color" });
		const wheelHolder = customRow.createDiv({ cls: "ntsc-color-wheel" });
		const wheel = new ColorComponent(wheelHolder);
		const wheelInput = wheelHolder.querySelector<HTMLInputElement>('input[type="color"]');
		const customLabel = customRow.createEl("label", { cls: "ntsc-wheel-label", text: "Color wheel" });
		if (wheelInput) {
			wheelInput.setAttribute("aria-label", "Color wheel");
			wheelInput.title = "Color wheel";
			wheelInput.id = "ntsc-wheel-" + Math.random().toString(36).slice(2);
			customLabel.htmlFor = wheelInput.id;
		}
		const hexInput = customRow.createEl("input", { cls: "ntsc-hex-input", attr: {
			type: "text", placeholder: "#rgb or #rrggbb", "aria-label": "Hex color", autocomplete: "off", autocapitalize: "off", autocorrect: "off", spellcheck: "false", enterkeyhint: "done",
		} });
		const hexError = colors.createDiv({ cls: "ntsc-error", text: "Enter a hex color such as #3af or #33aaff.", attr: { role: "alert" } });

		dialogButton(s.footer, "Cancel", () => this.close());
		const save = dialogButton(s.footer, file ? "Save" : "Create", () => void submit(), "primary");

		const update = () => {
			applyChatColor(preview, state.color);
			previewAvatar.style.setProperty("--ntsc-color", resolveColor(state.color));
			previewName.setText(file ? (name.trim() || file.basename) : (name.trim() || "New chat"));
			if (state.kind === "emoji") state.emoji = emojiText;
			renderAvatar(this.app, previewAvatar, state, file?.path ?? "", state.kind === "image" && this.pending ? this.pending.url : "");
			for (const b of Array.from(s.body.querySelectorAll<HTMLElement>("[data-color]"))) {
				const selected = b.dataset.color === state.color;
				b.toggleClass("is-selected", selected);
				b.setAttribute("aria-pressed", String(selected));
			}
			for (const b of Array.from(tabs.querySelectorAll<HTMLElement>("[data-kind]"))) {
				const selected = b.dataset.kind === state.kind;
				b.toggleClass("is-selected", selected);
				b.setAttribute("aria-selected", String(selected));
			}
			for (const k of ["emoji", "icon", "image"] as AvatarKind[]) panels[k].toggle(state.kind === k);
			adjustButton.toggle(!!this.pending || !!state.image);
			adjustButton.disabled = this.busy || this.imageLoading;
			const emojiError = state.kind === "emoji" && emojiText.trim() !== "" && !validEmoji(emojiText);
			emojiErrorEl.setText(emojiError ? "Use one emoji, or clear the field for the default speech bubble." : "");
			emojiErrorEl.toggle(emojiError);
			hexError.toggle(hexInvalid);
			hexInput.toggleClass("is-invalid", hexInvalid);
			hexInput.setAttribute("aria-invalid", String(hexInvalid));
			const missing = (state.kind === "icon" && !state.icon) || (state.kind === "image" && !state.image && !this.pending);
			const renameProblem = nameError();
			nameErrorEl.setText(renameProblem);
			nameErrorEl.toggle(!!renameProblem);
			nameInput.setAttribute("aria-invalid", String(!!renameProblem));
			save.disabled = this.busy || this.imageLoading || hexInvalid || emojiError || missing || !!renameProblem;
		};

		const renderIcons = (reset: boolean) => {
			if (!allIcons.length) {
				const ids = getIconIds().map(String);
				const lucide = ids.filter((id) => id.startsWith("lucide-"));
				allIcons = Array.from(new Set(lucide.length ? lucide : ids));
			}
			if (reset) {
				iconsBuilt = true;
				const q = iconSearch.value.trim().toLowerCase().replace(/\s+/g, "-");
				matches = q ? allIcons.filter((id) => id.replace(/^lucide-/, "").toLowerCase().includes(q)) : allIcons.slice();
				if (!q && state.icon) {
					const current = state.icon.startsWith("lucide-") ? state.icon : "lucide-" + state.icon;
					matches = [current, ...matches.filter((id) => id !== current)];
				}
				shown = 0;
				iconGrid.empty();
				iconGrid.scrollTop = 0;
			}
			for (const id of matches.slice(shown, shown + 48)) {
				const label = id.replace(/^lucide-/, "").replace(/-/g, " ");
				const b = iconGrid.createEl("button", { cls: "ntsc-icon-option", attr: { type: "button", role: "option", "aria-label": label, title: label, "data-icon": id } });
				setIcon(b, id);
				const selected = state.icon === id || "lucide-" + state.icon === id;
				b.toggleClass("is-selected", selected);
				b.setAttribute("aria-selected", String(selected));
				b.addEventListener("click", () => {
					state.icon = id;
					iconGrid.querySelectorAll<HTMLElement>(".ntsc-icon-option").forEach((x) => {
						x.toggleClass("is-selected", x === b);
						x.setAttribute("aria-selected", String(x === b));
					});
					update();
				});
			}
			shown = Math.min(matches.length, shown + 48);
			moreIcons.toggle(shown < matches.length);
			iconStatus.setText(matches.length ? shown + " of " + matches.length + " icons" : "No icons found.");
		};
		iconSearch.addEventListener("input", () => renderIcons(true));
		iconGrid.addEventListener("scroll", () => {
			if (shown < matches.length && iconGrid.scrollTop + iconGrid.clientHeight >= iconGrid.scrollHeight - 40) renderIcons(false);
		});

		const loadImage = async (getBlob: () => Promise<Blob>, label: string, adjusting = false) => {
			if (this.busy || this.cropModal) return;
			const seq = ++this.imageSeq;
			const previousStatus = imageStatus.textContent ?? "";
			this.imageLoading = true;
			imageStatus.setText("Preparing image…");
			(this.contentEl.ownerDocument.activeElement as HTMLElement | null)?.blur();
			update();
			let decoded: CropSource | null = null;
			let adopted = false;
			try {
				const reuse = adjusting && !!this.cropSource;
				if (!reuse) decoded = await decodeCropSource(await getBlob(), label);
				if (this.closed || seq !== this.imageSeq) return;
				const source = reuse ? this.cropSource! : decoded!;
				const limited = reuse ? this.cropLimited : adjusting && /^AVATAR-/.test(label);
				this.cropModal = new CropModal(this.app, source, reuse ? this.cropState : undefined, limited);
				this.containerEl.addClass("ntsc-under-crop");
				let result: Awaited<ReturnType<CropModal["choose"]>>;
				try {
					result = await this.cropModal.choose();
				} finally {
					this.containerEl.removeClass("ntsc-under-crop");
				}
				this.cropModal = null;
				if (this.closed || seq !== this.imageSeq) {
					if (result) URL.revokeObjectURL(result.image.url);
					return;
				}
				if (result) {
					if (this.pending) URL.revokeObjectURL(this.pending.url);
					this.pending = result.image;
					if (!reuse) {
						releaseCropSource(this.cropSource);
						this.cropSource = source;
						this.cropLimited = limited;
						adopted = true;
					}
					this.cropState = result.crop;
					state.kind = "image";
					imageStatus.setText(label);
				} else {
					imageStatus.setText(previousStatus);
				}
			} catch (e) {
				this.cropModal = null;
				if (!this.closed) {
					imageStatus.setText(e instanceof Error && /^(Could not|This image)/.test(e.message) ? e.message : "Could not use this image. Try another photo.");
					if (!imageStatus.textContent) imageStatus.setText("Could not use this image. Try another photo.");
				}
			} finally {
				if (decoded && !adopted) releaseCropSource(decoded);
				if (seq === this.imageSeq) {
					this.imageLoading = false;
					if (!this.closed) update();
				}
			}
		};
		const renderLibrary = (reset = true) => {
			if (reset) libraryLimit = 24;
			const query = librarySearch.value.trim().toLowerCase();
			const files = this.app.vault.getFiles().filter((f) => IMAGE_EXT.test(f.path) && (!query || f.path.toLowerCase().includes(query)))
				.sort((a, b) => b.stat.mtime - a.stat.mtime);
			libraryGrid.empty();
			for (const f of files.slice(0, libraryLimit)) {
				const b = libraryGrid.createEl("button", { cls: "ntsc-library-item", attr: { type: "button", "aria-label": f.path, title: f.path } });
				b.createEl("img", { attr: { src: this.app.vault.getResourcePath(f), alt: "", loading: "lazy" } });
				b.createSpan({ text: f.basename });
				b.addEventListener("click", () => {
					library.hidden = true;
					const ext = f.extension.toLowerCase();
					const mime = ext === "svg" ? "image/svg+xml" : "image/" + (ext === "jpg" ? "jpeg" : ext);
					void loadImage(async () => new Blob([await this.app.vault.readBinary(f)], { type: mime }), f.name);
				});
			}
			if (!files.length) libraryGrid.createDiv({ cls: "ntsc-hint", text: "No images found in this vault." });
			libraryMore.toggle(files.length > libraryLimit);
		};
		librarySearch.addEventListener("input", () => renderLibrary());
		dialogButton(imageActions, "Choose photo", () => fileInput.click());
		fileInput.accept = "image/*,.heic,.heif";
		dialogButton(imageActions, "From vault", () => {
			library.hidden = !library.hidden;
			if (!library.hidden) renderLibrary();
		});
		const adjustButton = dialogButton(imageActions, "Adjust", () => {
			void loadImage(async () => {
				if (this.cropSource) return new Blob();
				const f = findVaultImage(this.app, imagePath(state.image), file?.path ?? "");
				if (!f) throw new Error("Could not find this image in the vault. Choose another photo.");
				const ext = f.extension.toLowerCase();
				const mime = ext === "svg" ? "image/svg+xml" : "image/" + (ext === "jpg" ? "jpeg" : ext);
				return new Blob([await this.app.vault.readBinary(f)], { type: mime });
			}, this.pending?.name ?? (findVaultImage(this.app, imagePath(state.image), file?.path ?? "")?.name ?? "Picture"), true);
		});
		adjustButton.addClass("ntsc-adjust-image");
		adjustButton.setAttribute("aria-label", "Adjust picture");
		fileInput.addEventListener("change", () => {
			const f = fileInput.files?.[0];
			fileInput.value = "";
			if (f) void loadImage(async () => f, f.name);
		});
		if (state.kind === "image") imageStatus.setText(state.image.split("/").pop() ?? "");

		for (const [kind, label, icon] of [["emoji", "Emoji", "smile"], ["icon", "Icon", "shapes"], ["image", "Image", "image"]] as [AvatarKind, string, string][]) {
			const b = tabs.createEl("button", { attr: { type: "button", role: "tab", "data-kind": kind } });
			setIcon(b.createSpan({ cls: "ntsc-button-icon" }), icon);
			b.createSpan({ text: label });
			b.addEventListener("click", () => {
				(this.contentEl.ownerDocument.activeElement as HTMLElement | null)?.blur();
				state.kind = kind;
				if (kind === "icon" && !iconsBuilt) renderIcons(true);
				update();
			});
		}
		emojiInput.addEventListener("input", () => { emojiText = emojiInput.value.trim(); update(); });

		let syncing = false;
		const currentHex = () => rgbToHex(cssToRgb(preview, resolveColor(state.color)));
		const syncCustom = () => {
			const h = currentHex();
			syncing = true;
			hexInput.value = h;
			wheel.setValue(h);
			syncing = false;
		};
		const addSwatch = (parent: HTMLElement, key: string, label: string) => {
			const b = parent.createEl("button", { cls: "ntsc-swatch", attr: { type: "button", "aria-label": label, title: label, "data-color": key } });
			b.style.setProperty("--ntsc-swatch", resolveColor(key));
			b.addEventListener("click", () => {
				state.color = key;
				hexInvalid = false;
				syncCustom();
				update();
			});
		};
		for (const c of Object.keys(PRESET_COLORS)) addSwatch(preset, c, c);
		const cs = getComputedStyle(this.contentEl.ownerDocument.body);
		const themeList: ThemeColor[] = THEME_COLORS.filter((c) => !!cs.getPropertyValue(c.variable).trim());
		for (const c of themeList) addSwatch(theme, c.key, c.label);

		const app = this.app as App & { plugins?: { plugins?: Record<string, unknown> } };
		const ss = app.plugins?.plugins?.["obsidian-style-settings"] as { settingsManager?: { settings?: Record<string, unknown> } } | undefined;
		const settings = ss?.settingsManager?.settings;
		if (settings && typeof settings === "object") {
			for (const [key, value] of Object.entries(settings)) {
				const id = key.split("@@")[1];
				if (id && id !== "vault-accent" && /accent/i.test(id) && typeof value === "string" && normalizeHex(value) && /^[a-z0-9-]+$/.test(id)) {
					const stored = "theme-" + id;
					if (!themeList.some((c) => c.key === stored) && cs.getPropertyValue("--" + id).trim()) {
						addSwatch(theme, stored, "Style Settings " + id.replace(/-/g, " "));
						themeList.push({ key: stored, label: id, css: resolveColor(stored), variable: "--" + id });
					}
				}
			}
		}

		const wheelChanged = (value: string) => {
			if (syncing) return;
			const h = normalizeHex(value);
			if (!h) return;
			state.color = h;
			hexInvalid = false;
			hexInput.value = h;
			update();
		};
		wheel.onChange(wheelChanged);
		wheelInput?.addEventListener("input", () => wheelChanged(wheelInput.value));
		hexInput.addEventListener("input", () => {
			const h = normalizeHex(hexInput.value);
			hexInvalid = !h;
			if (h) {
				state.color = h;
				syncing = true;
				wheel.setValue(h);
				syncing = false;
			}
			update();
		});

		const submit = async () => {
			if (this.busy || save.disabled) return;
			this.busy = true;
			update();
			try {
				if (state.kind === "emoji") state.emoji = validEmoji(emojiText) || "💬";
				if (!file) {
					const clean = safeChatName(name);
					if (!clean) { new Notice("Give the chat a name."); return; }
					if (this.app.vault.getMarkdownFiles().some((f) => f.basename.toLowerCase() === clean.toLowerCase())) {
						new Notice('A note named "' + clean + '" already exists.'); return;
					}
				}
				if (file && !isChatFile(this.app, file)) throw new Error("This note is no longer a chat.");
				const problem = nameError();
				if (problem) {
					new Notice(problem);
					return;
				}
				if (file && !locked && name.trim() !== file.basename) {
					const parent = file.parent?.path ?? "";
					const destination = normalizePath((parent && parent !== "/" ? parent + "/" : "") + name.trim() + "." + file.extension);
					this.app.workspace.iterateAllLeaves((leaf) => {
						const view = leaf.view as unknown as { file?: TFile; preserveDraft?: () => void };
						if (view.file === file) view.preserveDraft?.();
					});
					try {
						await this.app.fileManager.renameFile(file, destination);
					} catch {
						new Notice("Could not rename the chat. Nothing was renamed.");
						return;
					}
				}

				// Save a selected image only when the user confirms.
				if (state.kind === "image" && this.pending) {
					await ensureFolder(this.app, ATTACH_DIR);
					const type = this.pending.blob.type;
					const ext = type === "image/webp" ? "webp" : type === "image/png" ? "png" : "jpg";
					let path = "";
					do {
						path = normalizePath(ATTACH_DIR + "/AVATAR-" + Date.now() + "-" + Math.random().toString(36).slice(2, 7) + "." + ext);
					} while (this.app.vault.getAbstractFileByPath(path));
					const saved = await this.app.vault.createBinary(path, await this.pending.blob.arrayBuffer());
					state.image = saved.path;
					URL.revokeObjectURL(this.pending.url);
					this.pending = null;
				}
				const resolved = currentHex();
				const unchangedColor = !!file && !!original && original.color === state.color;
				let target: TFile | null = file;
				if (file) {
					await this.app.fileManager.processFrontMatter(file, (fm: Record<string, unknown>) => {
						const oldMsg = fm["msgColor"];
						writeAppearance(fm, state);
					if (readTagline(taglineInput.value) !== initialTagline) {
						const tagline = limitTagline(taglineInput.value);
						if (tagline) fm["tagline"] = tagline;
						else delete fm["tagline"];
					}
						if (fm["color"] === DEFAULT_CHAT_COLOR) fm["msgColor"] = DEFAULT_CHAT_COLOR;
						else fm["msgColor"] = unchangedColor && oldMsg !== undefined ? oldMsg : resolved;
						rememberSaved(file, fm);
					});
				} else {
					target = await createChat(this.app, name, state.emoji || "💬", state.color, state, resolved, limitTagline(taglineInput.value));
				}
				if (target) {
					this.close();
					if (!file) await this.plugin.openChat(target);
					else this.plugin.refreshChat(target);
				}
			} catch {
				new Notice(file ? "Could not save the chat." : "Could not create the chat.");
			} finally {
				this.busy = false;
				if (!this.closed) update();
			}
		};

		nameInput.addEventListener("input", () => { name = nameInput.value; update(); });
		nameInput.addEventListener("keydown", (e) => {
			if (e.key === "Enter") {
				e.preventDefault();
				if (Platform.isMobile) nameInput.blur();
				else void submit();
			}
		});
		taglineInput.addEventListener("input", (e) => {
			if ((e as InputEvent).isComposing) return;
			const chars = Array.from(taglineInput.value);
			if (chars.length > TAGLINE_LIMIT) taglineInput.value = chars.slice(0, TAGLINE_LIMIT).join("");
		});
		taglineInput.addEventListener("keydown", (e) => {
			if (e.key === "Enter" && !e.isComposing) {
				e.preventDefault();
				if (Platform.isMobile) taglineInput.blur();
				else void submit();
			}
		});
		for (const input of [emojiInput, hexInput, iconSearch, librarySearch]) {
			input.addEventListener("keydown", (e) => { if (e.key === "Enter") { e.preventDefault(); input.blur(); } });
		}

		if (state.kind === "icon") renderIcons(true);
		const disposeDialog = manageDialog(this, s);
		syncCustom();
		update();

		let themeFrame = 0;
		const themeChanged = () => {
			if (themeFrame || this.closed) return;
			themeFrame = window.requestAnimationFrame(() => {
				themeFrame = 0;
				if (this.closed) return;
				applyChatColor(preview, state.color);
				if (!hexInvalid && document.activeElement !== hexInput) syncCustom();
			});
		};
		const themeRef = this.app.workspace.on("css-change", themeChanged);
		const observer = new MutationObserver(themeChanged);
		observer.observe(this.contentEl.ownerDocument.body, { attributes: true, attributeFilter: ["class"] });
		const accentEvent = "note-to-self-chat:accent-change";
		window.addEventListener(accentEvent, themeChanged);
		this.cleanup = () => {
			window.removeEventListener(accentEvent, themeChanged);
			disposeDialog();
			observer.disconnect();
			this.app.workspace.offref(themeRef);
			if (themeFrame) window.cancelAnimationFrame(themeFrame);
		};
		if (!Platform.isMobile && !file) window.setTimeout(() => { if (!this.closed) nameInput.focus(); }, 50);
	}

	onClose(): void {
		this.closed = true;
		this.containerEl.removeClass("ntsc-under-crop");
		this.cropModal?.close();
		this.cropModal = null;
		releaseCropSource(this.cropSource);
		this.cropSource = null;
		this.cleanup?.();
		this.cleanup = null;
		if (this.pending) URL.revokeObjectURL(this.pending.url);
		this.pending = null;
		this.contentEl.empty();
	}
}

function colorRow(parent: HTMLElement, label: string): HTMLElement {
	parent.createDiv({ cls: "ntsc-sublabel", text: label });
	return parent.createDiv({ cls: "ntsc-editor-swatches", attr: { role: "group", "aria-label": label + " colors" } });
}
