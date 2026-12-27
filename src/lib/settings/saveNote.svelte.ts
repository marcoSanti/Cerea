/** The brief "Saved" beside a settings screen's title, after a choice was kept. */
const SHOWN_MS = 2500;

let visible = $state(false);
let timer: ReturnType<typeof setTimeout> | undefined;

export const saveNote = {
	get visible() {
		return visible;
	},
	show() {
		visible = true;
		clearTimeout(timer);
		timer = setTimeout(() => (visible = false), SHOWN_MS);
	},
	/** Another screen opened: the note was about the last one. */
	clear() {
		clearTimeout(timer);
		visible = false;
	},
};
