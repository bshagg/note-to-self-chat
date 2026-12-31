/** Crop coordinates: the image point at the center of the circle, and zoom relative to cover fit. */
export interface Crop {
	width: number;
	height: number;
	cx: number;
	cy: number;
	zoom: number;
}
export const MAX_ZOOM = 5;

const clamp = (v: number, lo: number, hi: number) => Math.min(hi, Math.max(lo, v));

export function clampCrop(c: Crop): Crop {
	const zoom = clamp(Number.isFinite(c.zoom) ? c.zoom : 1, 1, MAX_ZOOM);
	const half = Math.min(c.width, c.height) / zoom / 2;
	return {
		width: c.width, height: c.height, zoom,
		cx: clamp(Number.isFinite(c.cx) ? c.cx : c.width / 2, half, c.width - half),
		cy: clamp(Number.isFinite(c.cy) ? c.cy : c.height / 2, half, c.height - half),
	};
}

export function initialCrop(width: number, height: number): Crop {
	if (!(width > 0) || !(height > 0) || !Number.isFinite(width) || !Number.isFinite(height)) {
		throw new Error("Could not read this image.");
	}
	return { width, height, cx: width / 2, cy: height / 2, zoom: 1 };
}

/** Display pixels per source pixel. */
export function cropScale(c: Crop, diameter: number): number {
	return diameter / Math.min(c.width, c.height) * c.zoom;
}

export function panCrop(c: Crop, dx: number, dy: number, diameter: number): Crop {
	if (!(diameter > 0)) return clampCrop(c);
	const scale = cropScale(c, diameter);
	return clampCrop({ ...c, cx: c.cx - dx / scale, cy: c.cy - dy / scale });
}

/** Zoom while keeping the image point under the anchor fixed. Anchor is relative to the circle center. */
export function zoomCrop(c: Crop, zoom: number, diameter: number, ax = 0, ay = 0, bx = ax, by = ay): Crop {
	const next = clamp(Number.isFinite(zoom) ? zoom : c.zoom, 1, MAX_ZOOM);
	if (!(diameter > 0)) return clampCrop({ ...c, zoom: next });
	const before = cropScale(c, diameter);
	const scaled = { ...c, zoom: next };
	const after = cropScale(scaled, diameter);
	const px = c.cx + ax / before;
	const py = c.cy + ay / before;
	return clampCrop({ ...scaled, cx: px - bx / after, cy: py - by / after });
}

export function cropRect(input: Crop): { x: number; y: number; size: number } {
	const c = clampCrop(input);
	const size = Math.min(c.width, c.height) / c.zoom;
	return {
		x: clamp(c.cx - size / 2, 0, Math.max(0, c.width - size)),
		y: clamp(c.cy - size / 2, 0, Math.max(0, c.height - size)),
		size,
	};
}

export function outputSize(c: Crop): number {
	return Math.max(1, Math.min(512, Math.round(cropRect(c).size)));
}

/** Preserve at least a short side for very wide or very tall images when downscaling. */
export function decodedSize(width: number, height: number, maxSide = 2048): { width: number; height: number } {
	const long = Math.max(width, height), short = Math.min(width, height);
	if (long <= maxSide) return { width: Math.max(1, Math.round(width)), height: Math.max(1, Math.round(height)) };
	let scale = maxSide / long;
	if (short * scale < Math.min(short, 512)) scale = Math.min(1, Math.min(short, 512) / short);
	// Cap total decoded pixels to keep memory use reasonable on iPhone.
	if (width * height * scale * scale > 8 * 1024 * 1024) {
		scale = Math.sqrt(8 * 1024 * 1024 / (width * height));
	}
	return { width: Math.max(1, Math.round(width * scale)), height: Math.max(1, Math.round(height * scale)) };
}
