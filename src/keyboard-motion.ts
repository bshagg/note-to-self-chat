
type SavedStyle = { el: HTMLElement; prop: string; value: string; priority: string };

export function translationY(el: HTMLElement): number {
	const win = el.ownerDocument.defaultView ?? window;
	const transform = win.getComputedStyle(el).transform;
	if (!transform || transform === "none") return 0;
	const m = /^matrix(?:3d)?\((.*)\)$/.exec(transform);
	if (!m) return 0;
	const v = m[1].split(",").map(Number);
	return (v.length === 16 ? v[13] : v[5]) || 0;
}

/** Timings measured from the iPhone recording. Obsidian's native toolbar also uses 300 ms on iOS. */
export const KEYBOARD_OPEN_MOTION = { duration: 300, easing: "cubic-bezier(.16,.7,.35,1)" };
export const KEYBOARD_CLOSE_MOTION = { duration: 220, easing: "cubic-bezier(.3,.15,.4,1)" };

export class KeyboardMotion {
	private animations: Animation[] = [];
	private saved: SavedStyle[] = [];
	private started = 0;
	private duration = 0;
	private generation = 0;
	active = false;

	constructor(
		private root: HTMLElement,
		private content: HTMLElement,
		private scroll: HTMLElement,
		private messages: HTMLElement,
		private composer: HTMLElement,
		private done: () => void,
	) {}

	composerOffset(): number { return this.active ? translationY(this.composer) : 0; }
	messagesOffset(): number { return this.active ? translationY(this.messages) : 0; }

	private save(el: HTMLElement, prop: string): void {
		if (!this.saved.some((s) => s.el === el && s.prop === prop)) {
			this.saved.push({ el, prop, value: el.style.getPropertyValue(prop), priority: el.style.getPropertyPriority(prop) });
		}
	}
	private set(el: HTMLElement, prop: string, value: string): void {
		this.save(el, prop);
		el.style.setProperty(prop, value, "important");
	}

	start(composerFrom: number, messagesFrom: number, opening: boolean, continuation = false): void {
		const win = this.root.ownerDocument.defaultView ?? window;
		const now = win.performance.now();
		const timing = opening ? KEYBOARD_OPEN_MOTION : KEYBOARD_CLOSE_MOTION;
		let duration = timing.duration;
		if (continuation && this.active) duration = Math.max(80, this.duration - (now - this.started));

		this.generation++;
		const generation = this.generation;
		for (const a of this.animations) { a.onfinish = null; a.cancel(); }
		this.animations = [];
		this.active = true;
		this.set(this.scroll, "overflow-anchor", "none");
		this.root.addClass("ntsc-keyboard-motion");

		// Obsidian shrinks and clips the pane immediately. Allow the transformed content
		// to travel through that area without changing the pane's dimensions.
		const bottomNeeded = this.root.getBoundingClientRect().bottom + Math.max(0, composerFrom, messagesFrom);
		for (let e: HTMLElement | null = this.content; e && e !== this.root.ownerDocument.body; e = e.parentElement) {
			const st = win.getComputedStyle(e);
			const rect = e.getBoundingClientRect();
			const clipped = st.overflowX !== "visible" || st.overflowY !== "visible" || /paint|strict|content/.test(st.contain);
			if (!clipped || rect.bottom >= bottomNeeded - 1) continue;
			const height = st.height;
			this.set(e, "height", height);
			this.set(e, "min-height", "0px");
			this.set(e, "min-width", "0px");
			this.set(e, "flex-shrink", st.flexShrink);
			this.set(e, "overflow", "visible");
			if (/paint|strict|content/.test(st.contain)) {
				const contain = st.contain === "strict" ? "size layout style" :
					st.contain === "content" ? "layout style" :
					st.contain.replace(/\bpaint\b/g, "").trim() || "none";
				this.set(e, "contain", contain);
			}
		}

		// Keep the newest messages visible while they rise together with the composer.
		if (messagesFrom > 1 && !this.saved.some((s) => s.el === this.scroll && s.prop === "height")) {
			const st = win.getComputedStyle(this.scroll);
			const ms = win.getComputedStyle(this.messages);
			const extra = Math.ceil(messagesFrom);
			const top = this.scroll.scrollTop;
			const height = parseFloat(st.height);
			this.set(this.scroll, "flex", "0 0 " + (height + extra) + "px");
			this.set(this.scroll, "height", (height + extra) + "px");
			this.set(this.scroll, "margin-bottom", (-extra) + "px");
			this.set(this.messages, "padding-bottom", ((parseFloat(ms.paddingBottom) || 0) + extra) + "px");
			this.scroll.scrollTop = top;
		}

		const animate = (el: HTMLElement, from: number): Animation | null => {
			if (Math.abs(from) < 0.5 || typeof el.animate !== "function") return null;
			return el.animate(
				[{ transform: "translate3d(0," + from + "px,0)" }, { transform: "translate3d(0,0,0)" }],
				{ duration, easing: timing.easing, iterations: 1 },
			);
		};
		for (const a of [animate(this.composer, composerFrom), animate(this.messages, messagesFrom)]) {
			if (a) this.animations.push(a);
		}
		this.started = now;
		this.duration = duration;
		if (!this.animations.length) { this.stop(); return; }
		// Give both elements exactly the same timeline origin.
		this.animations[0].onfinish = () => {
			if (generation !== this.generation) return;
			this.stop();
			this.done();
		};
	}

	stop(): void {
		this.generation++;
		for (const a of this.animations) { a.onfinish = null; a.cancel(); }
		this.animations = [];
		if (!this.active && !this.saved.length) return;
		const top = this.scroll.scrollTop;
		for (const s of this.saved) {
			if (s.value) s.el.style.setProperty(s.prop, s.value, s.priority);
			else s.el.style.removeProperty(s.prop);
		}
		this.saved = [];
		this.active = false;
		this.root.removeClass("ntsc-keyboard-motion");
		this.scroll.scrollTop = top;
		if (this.keepBottom) this.scroll.scrollTop = this.scroll.scrollHeight;
	}

	keepBottom = false;
}
