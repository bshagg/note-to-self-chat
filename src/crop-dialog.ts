import { App, Modal } from "obsidian";
import { dialogButton, dialogSections, manageDialog } from "./dialogs";
import { Crop, MAX_ZOOM, clampCrop, cropRect, cropScale, decodedSize, initialCrop, outputSize, panCrop, zoomCrop } from "./crop-math";

export interface CropSource { canvas: HTMLCanvasElement; name: string; transparent: boolean; }
export interface CroppedImage { blob: Blob; url: string; name: string; }

interface Dimensions { width: number; height: number; orientation: number; }

function jpegInfo(d: DataView): Dimensions | null {
	let p = 2, orientation = 1;
	while (p + 4 <= d.byteLength) {
		if (d.getUint8(p) !== 0xff) { p++; continue; }
		const marker = d.getUint8(p + 1);
		if (marker === 0xff) { p++; continue; }
		if (marker === 0xd8 || marker === 0x01 || (marker >= 0xd0 && marker <= 0xd7)) { p += 2; continue; }
		if (marker === 0xd9 || marker === 0xda) break;
		const len = d.getUint16(p + 2);
		if (len < 2) break;
		if (marker === 0xe1 && p + 4 + 14 <= d.byteLength && d.getUint32(p + 4) === 0x45786966) {
			const t = p + 10;
			const order = d.getUint16(t);
			const le = order === 0x4949;
			if (le || order === 0x4d4d) {
				const ifd = t + d.getUint32(t + 4, le);
				if (ifd + 2 <= d.byteLength) {
					const count = d.getUint16(ifd, le);
					for (let i = 0; i < count; i++) {
						const e = ifd + 2 + i * 12;
						if (e + 12 > d.byteLength) break;
						if (d.getUint16(e, le) === 0x0112) orientation = d.getUint16(e + 8, le);
					}
				}
			}
		}
		if ((marker >= 0xc0 && marker <= 0xc3) || (marker >= 0xc5 && marker <= 0xc7) || (marker >= 0xc9 && marker <= 0xcb) || (marker >= 0xcd && marker <= 0xcf)) {
			if (p + 9 > d.byteLength) return null;
			const height = d.getUint16(p + 5), width = d.getUint16(p + 7);
			return orientation >= 5 && orientation <= 8 ? { width: height, height: width, orientation } : { width, height, orientation };
		}
		p += 2 + len;
	}
	return null;
}

async function dimensions(file: Blob): Promise<Dimensions | null> {
	try {
		const d = new DataView(await file.slice(0, Math.min(file.size, 4 * 1024 * 1024)).arrayBuffer());
		if (d.byteLength >= 24 && d.getUint32(0) === 0x89504e47) return { width: d.getUint32(16), height: d.getUint32(20), orientation: 1 };
		if (d.byteLength >= 4 && d.getUint16(0) === 0xffd8) return jpegInfo(d);
		if (d.byteLength >= 10 && d.getUint32(0) === 0x47494638) return { width: d.getUint16(6, true), height: d.getUint16(8, true), orientation: 1 };
		if (d.byteLength >= 30 && d.getUint32(0) === 0x52494646 && d.getUint32(8) === 0x57454250) {
			const kind = d.getUint32(12);
			if (kind === 0x56503858) {
				const u24 = (p: number) => d.getUint8(p) | (d.getUint8(p + 1) << 8) | (d.getUint8(p + 2) << 16);
				return { width: 1 + u24(24), height: 1 + u24(27), orientation: 1 };
			}
			if (kind === 0x56503820) return { width: d.getUint16(26, true) & 0x3fff, height: d.getUint16(28, true) & 0x3fff, orientation: 1 };
			if (kind === 0x5650384c) {
				const b = d.getUint32(21, true);
				return { width: (b & 0x3fff) + 1, height: ((b >>> 14) & 0x3fff) + 1, orientation: 1 };
			}
		}
		// HEIC, HEIF and AVIF store image dimensions in an ispe box.
		if (d.byteLength >= 12 && d.getUint32(4) === 0x66747970) {
			let best: Dimensions | null = null;
			for (let p = 12; p + 16 <= d.byteLength; p++) {
				if (d.getUint32(p) === 0x69737065) {
					const width = d.getUint32(p + 8), height = d.getUint32(p + 12);
					if (width && height && (!best || width * height > best.width * best.height)) best = { width, height, orientation: 1 };
				}
			}
			return best;
		}
	} catch { /* Fall back to the browser decoder. */ }
	return null;
}

export function isHeic(file: Blob, name: string): boolean {
	return /heic|heif/i.test(file.type) || /\.(heic|heif)$/i.test(name);
}

export async function decodeCropSource(file: Blob, name: string): Promise<CropSource> {
	let bitmap: ImageBitmap | null = null;
	let url = "";
	try {
		const info = await dimensions(file);
		const svg = file.type === "image/svg+xml" || /\.svg$/i.test(name);
		if (!svg && info && Math.max(info.width, info.height) > 2048 && typeof createImageBitmap === "function") {
			const target = decodedSize(info.width, info.height);
			try {
				bitmap = await createImageBitmap(file, {
					imageOrientation: "from-image",
					resizeWidth: target.width,
					resizeHeight: target.height,
					resizeQuality: "high",
				});
				// Some formats rotate after reporting their storage size. Decode again rather than distort.
				if (info.width !== info.height && Math.abs(info.width / info.height - bitmap.width / bitmap.height) > 0.05) {
					bitmap.close(); bitmap = null;
				}
			} catch {
				bitmap?.close();
				bitmap = null;
			}
		}
		let source: CanvasImageSource;
		let w: number, h: number;
		if (bitmap) {
			source = bitmap; w = bitmap.width; h = bitmap.height;
		} else {
			url = URL.createObjectURL(file);
			const img = new Image();
			img.decoding = "async";
				await new Promise<void>((resolve, reject) => {
				img.onload = () => resolve();
				img.onerror = () => reject(new Error(isHeic(file, name)
					? "Could not open this HEIC photo on this device. Try a JPEG or PNG copy."
					: "Could not use this image. Try another photo."));
				img.src = url;
			});
			source = img;
			w = img.naturalWidth || (svg ? 512 : 0);
			h = img.naturalHeight || (svg ? 512 : 0);
		}
		if (!w || !h) throw new Error("Could not use this image. Try another photo.");
		const size = decodedSize(w, h);
		const canvas = createEl("canvas");
		canvas.width = size.width; canvas.height = size.height;
		const ctx = canvas.getContext("2d");
		if (!ctx) throw new Error("Could not prepare this image.");
		ctx.imageSmoothingEnabled = true;
		ctx.imageSmoothingQuality = "high";
		ctx.drawImage(source, 0, 0, canvas.width, canvas.height);
		return { canvas, name, transparent: svg || /png|webp|gif|avif/i.test(file.type) || /\.(png|webp|gif|avif)$/i.test(name) };
	} finally {
		bitmap?.close();
		if (url) URL.revokeObjectURL(url);
	}
}

export function releaseCropSource(source: CropSource | null): void {
	if (source) { source.canvas.width = 0; source.canvas.height = 0; }
}

interface Point { x: number; y: number; }

export class CropModal extends Modal {
	private crop: Crop;
	private dispose: (() => void) | null = null;
	private resolveResult: ((result: { image: CroppedImage; crop: Crop } | null) => void) | null = null;
	private finished = false;

	constructor(app: App, private source: CropSource, initial?: Crop, private limited = false) {
		super(app);
		this.crop = clampCrop(initial ?? initialCrop(source.canvas.width, source.canvas.height));
	}

	choose(): Promise<{ image: CroppedImage; crop: Crop } | null> {
		return new Promise((resolve) => {
			this.resolveResult = resolve;
			this.open();
		});
	}

	onOpen(): void {
		const s = dialogSections(this, "Adjust picture");
		this.modalEl.addClass("ntsc-crop-modal");
		const win = this.contentEl.ownerDocument.defaultView ?? window;
		const stage = s.body.createDiv({ cls: "ntsc-crop-stage", attr: {
			tabindex: "0", role: "group", "aria-label": "Adjust picture. Use arrow keys to move and plus or minus to zoom.",
		} });
		const canvas = stage.createEl("canvas", { cls: "ntsc-crop-canvas", attr: { "aria-hidden": "true" } });
		const mask = stage.createDiv({ cls: "ntsc-crop-mask", attr: { "aria-hidden": "true" } });
		const zoomRow = s.body.createDiv({ cls: "ntsc-crop-zoom" });
		const range = zoomRow.createEl("input", { cls: "ntsc-crop-range", attr: {
			type: "range", min: "1", max: String(MAX_ZOOM), step: "0.01", value: String(this.crop.zoom), "aria-label": "Zoom",
		} });
		const diameter = () => mask.clientWidth || stage.clientWidth || 1;

		const draw = () => {
			const w = stage.clientWidth, h = stage.clientHeight;
			if (!w || !h) return;
			const dpr = Math.min(2, win.devicePixelRatio || 1);
			const pw = Math.round(w * dpr), ph = Math.round(h * dpr);
			if (canvas.width !== pw) canvas.width = pw;
			if (canvas.height !== ph) canvas.height = ph;
			const ctx = canvas.getContext("2d");
			if (!ctx) return;
			ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
			ctx.clearRect(0, 0, w, h);
			const c = this.crop;
			const scale = cropScale(c, diameter());
			// Draw in chunks, preserving tiny images and avoiding excessive canvas coordinates.
			ctx.imageSmoothingEnabled = true;
			ctx.imageSmoothingQuality = "high";
			ctx.drawImage(this.source.canvas, w / 2 - c.cx * scale, h / 2 - c.cy * scale, c.width * scale, c.height * scale);
			stage.dataset.cropX = String(cropRect(c).x);
			stage.dataset.cropY = String(cropRect(c).y);
			stage.dataset.sourceWidth = String(this.source.canvas.width);
			stage.dataset.sourceHeight = String(this.source.canvas.height);
			range.value = String(c.zoom);
			range.setAttribute("aria-valuetext", Math.round(c.zoom * 100) + "%");
		};
		const set = (c: Crop) => { this.crop = c; draw(); };
		const minus = dialogButton(zoomRow, "−", () => set(zoomCrop(this.crop, this.crop.zoom - 0.25, diameter())));
		minus.setAttribute("aria-label", "Zoom out");
		const plus = dialogButton(zoomRow, "+", () => set(zoomCrop(this.crop, this.crop.zoom + 0.25, diameter())));
		plus.setAttribute("aria-label", "Zoom in");
		zoomRow.prepend(minus);
		zoomRow.insertBefore(range, plus);
		const reset = dialogButton(zoomRow, "Reset", () => set(initialCrop(this.source.canvas.width, this.source.canvas.height)));
		reset.setAttribute("aria-label", "Reset picture");
		s.body.createDiv({ cls: "ntsc-hint ntsc-crop-hint", text: this.limited
			? "Only the saved picture is available, so adjusting it cannot recover parts that were cropped before. The original is unchanged."
			: "Drag to move. Pinch or use the slider to zoom." });
		range.addEventListener("input", () => set(zoomCrop(this.crop, parseFloat(range.value), diameter())));

		const pointers = new Map<number, Point>();
		const point = (e: PointerEvent): Point => ({ x: e.clientX, y: e.clientY });
		const center = (): Point => {
			const r = mask.getBoundingClientRect();
			return { x: r.left + r.width / 2, y: r.top + r.height / 2 };
		};
		stage.addEventListener("pointerdown", (e) => {
			if (e.pointerType === "mouse" && e.button !== 0) return;
			e.preventDefault(); e.stopPropagation();
			stage.focus({ preventScroll: true });
			pointers.set(e.pointerId, point(e));
			try { stage.setPointerCapture(e.pointerId); } catch { /* The pointer may already have ended. */ }
		});
		stage.addEventListener("pointermove", (e) => {
			const old = pointers.get(e.pointerId);
			if (!old) return;
			e.preventDefault(); e.stopPropagation();
			const before = Array.from(pointers.values());
			const next = point(e);
			pointers.set(e.pointerId, next);
			const after = Array.from(pointers.values());
			if (before.length === 1) {
				set(panCrop(this.crop, next.x - old.x, next.y - old.y, diameter()));
			} else if (before.length >= 2) {
				const c = center();
				const d0 = Math.hypot(before[1].x - before[0].x, before[1].y - before[0].y);
				const d1 = Math.hypot(after[1].x - after[0].x, after[1].y - after[0].y);
				const m0 = { x: (before[0].x + before[1].x) / 2 - c.x, y: (before[0].y + before[1].y) / 2 - c.y };
				const m1 = { x: (after[0].x + after[1].x) / 2 - c.x, y: (after[0].y + after[1].y) / 2 - c.y };
				if (d0 > 0 && d1 > 0) set(zoomCrop(this.crop, this.crop.zoom * d1 / d0, diameter(), m0.x, m0.y, m1.x, m1.y));
			}
		});
		const end = (e: PointerEvent) => {
			if (!pointers.has(e.pointerId)) return;
			pointers.delete(e.pointerId);
			try { if (stage.hasPointerCapture(e.pointerId)) stage.releasePointerCapture(e.pointerId); } catch { /* Already released. */ }
			e.stopPropagation();
		};
		stage.addEventListener("pointerup", end);
		stage.addEventListener("pointercancel", end);
		stage.addEventListener("lostpointercapture", (e) => { pointers.delete(e.pointerId); });
		for (const type of ["touchstart", "touchmove", "touchend", "gesturestart", "gesturechange", "gestureend"]) {
			stage.addEventListener(type, (e) => {
				if (e.cancelable) e.preventDefault();
				e.stopPropagation();
			}, { passive: false });
		}
		for (const type of ["mousedown", "mousemove", "mouseup"]) stage.addEventListener(type, (e) => e.stopPropagation());
		stage.addEventListener("contextmenu", (e) => e.preventDefault());
		stage.addEventListener("wheel", (e) => {
			e.preventDefault(); e.stopPropagation();
			const c = center();
			const delta = e.deltaY * (e.deltaMode === 1 ? 16 : e.deltaMode === 2 ? stage.clientHeight : 1);
			set(zoomCrop(this.crop, this.crop.zoom * Math.exp(-delta * 0.002), diameter(), e.clientX - c.x, e.clientY - c.y));
		}, { passive: false });
		const key = (e: KeyboardEvent): boolean => {
			const target = e.target as HTMLElement | null;
			if (e.ctrlKey || e.metaKey || e.altKey) return false;
			const step = Math.max(8, diameter() * 0.05) * (e.shiftKey ? 3 : 1);
			const moves: Record<string, [number, number]> = {
				ArrowLeft: [-step, 0], ArrowRight: [step, 0], ArrowUp: [0, -step], ArrowDown: [0, step],
			};
			if (target === stage && moves[e.key]) {
				const [dx, dy] = moves[e.key];
				set(panCrop(this.crop, dx, dy, diameter()));
			} else if ((target === stage || target === range) && (e.key === "+" || e.key === "=" || e.key === "-" || e.key === "_")) {
				const delta = e.key === "+" || e.key === "=" ? 0.25 : -0.25;
				set(zoomCrop(this.crop, this.crop.zoom + delta, diameter()));
			} else return false;
			e.preventDefault(); e.stopPropagation();
			return true;
		};
		this.modalEl.addEventListener("keydown", (e) => { key(e); });
		for (const k of ["ArrowLeft", "ArrowRight", "ArrowUp", "ArrowDown", "+", "=", "-", "_"]) {
			this.scope.register([], k, (e) => key(e) ? false : true);
		}

		const error = s.body.createDiv({ cls: "ntsc-error", attr: { role: "alert" } });
		error.hidden = true;
		let saving = false;
		dialogButton(s.footer, "Cancel", () => this.close());
		const done = dialogButton(s.footer, "Done", () => {
			if (saving) return;
			saving = true;
			done.disabled = true;
			try {
				const c = { ...this.crop };
				const r = cropRect(c);
				const out = this.contentEl.ownerDocument.createElement("canvas");
				out.width = out.height = outputSize(c);
				const ctx = out.getContext("2d");
				if (!ctx) throw new Error("Could not crop this image.");
				ctx.imageSmoothingEnabled = true;
				ctx.imageSmoothingQuality = "high";
				ctx.drawImage(this.source.canvas, r.x, r.y, r.size, r.size, 0, 0, out.width, out.height);
				out.toBlob((blob) => {
					out.width = out.height = 0;
					if (this.finished) return;
					if (!blob) {
						saving = false; done.disabled = false;
						error.setText("Could not crop this image. Try again or choose another photo.");
						error.hidden = false;
						return;
					}
					this.finished = true;
					this.resolveResult?.({ image: { blob, url: URL.createObjectURL(blob), name: this.source.name }, crop: c });
					this.resolveResult = null;
					this.close();
				}, this.source.transparent ? "image/webp" : "image/jpeg", 0.9);
			} catch {
				saving = false; done.disabled = false;
				error.setText("Could not crop this image. Try again or choose another photo.");
				error.hidden = false;
			}
		}, "primary");

		const fit = () => {
			const container = this.containerEl;
			const cs = win.getComputedStyle(container);
			const managed = container.hasClass("ntsc-dialog-managed");
			const availableH = managed
				? container.clientHeight - (parseFloat(cs.paddingTop) || 0) - (parseFloat(cs.paddingBottom) || 0)
				: Math.min(win.innerHeight * 0.85, 760);
			const availableW = Math.max(100, s.body.clientWidth - 6 || 300);
			const chrome = s.title.getBoundingClientRect().height + zoomRow.getBoundingClientRect().height + s.footer.getBoundingClientRect().height + 115;
			const d = Math.floor(Math.max(100, Math.min(availableW - 16, availableH - chrome, 440)));
			const oldStage = stage.style.height;
			if (oldStage !== (d + 16) + "px") pointers.clear();
			stage.style.height = (d + 16) + "px";
			mask.style.width = d + "px";
			mask.style.height = d + "px";
			draw();
		};
		const disposeDialog = manageDialog(this, s);
		fit();
		let frame = 0;
		const schedule = () => {
			if (frame || this.finished) return;
			frame = win.requestAnimationFrame(() => { frame = 0; if (!this.finished) fit(); });
		};
		let last = "";
		const ro = new ResizeObserver(() => {
			const current = [win.innerWidth, win.innerHeight, s.body.clientWidth, this.containerEl.clientHeight,
				this.containerEl.style.getPropertyValue("--ntsc-dialog-top"), this.containerEl.style.getPropertyValue("--ntsc-dialog-bottom")].join(":");
			if (current !== last) { last = current; schedule(); }
		});
		ro.observe(s.body);
		ro.observe(this.containerEl);
		win.addEventListener("resize", schedule);
		win.addEventListener("orientationchange", schedule);
		this.dispose = () => {
			disposeDialog();
			ro.disconnect();
			if (frame) win.cancelAnimationFrame(frame);
			win.removeEventListener("resize", schedule);
			win.removeEventListener("orientationchange", schedule);
			pointers.clear();
		};
		win.setTimeout(() => { if (!this.finished) { fit(); stage.focus({ preventScroll: true }); } }, 50);
	}

	onClose(): void {
		this.finished = true;
		this.dispose?.();
		this.dispose = null;
		this.resolveResult?.(null);
		this.resolveResult = null;
		this.contentEl.empty();
	}
}
