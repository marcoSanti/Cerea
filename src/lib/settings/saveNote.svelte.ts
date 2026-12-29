/** The brief "Saved" beside a settings screen's title, or that a choice was not kept. */
const SHOWN_MS = 2500;

let visible = $state(false);
let failed = $state(false);
let timer: ReturnType<typeof setTimeout> | undefined;

export const saveNote = {
	get visible() {
		return visible;
	},
	/** The last choice was not kept. It stays until one is, or another screen opens. */
	get failed() {
		return failed;
	},
	fail() {
		clearTimeout(timer);
		visible = false;
		failed = true;
	},
	show() {
		failed = false;
		visible = true;
		clearTimeout(timer);
		timer = setTimeout(() => (visible = false), SHOWN_MS);
	},
	/** Another screen opened, or another change is on its way: the note was about the last one. */
	clear() {
		clearTimeout(timer);
		visible = false;
		failed = false;
	},
};
