/**
 * Turns that ask nothing (ADR 0139, extension): "ok", "go ahead", "vai", "grazie", "sì", "no". The
 * per-turn search of a project's files and knowledge bases would embed the message and put passages
 * on it for no reason, so it is skipped. A deterministic, conservative rule: at most four words and
 * 30 characters, no question mark, and every word an acknowledgement (English or Italian). A single
 * other word ("backup") makes it a message, and when unsure the search runs as before.
 */
const WORDS = new Set([
	// English
	"ok",
	"okay",
	"k",
	"yes",
	"yep",
	"yeah",
	"no",
	"nope",
	"sure",
	"thanks",
	"thank",
	"thx",
	"you",
	"great",
	"good",
	"fine",
	"perfect",
	"nice",
	"cool",
	"done",
	"go",
	"ahead",
	"proceed",
	"continue",
	"please",
	"do",
	"it",
	"that",
	"then",
	"right",
	"got",
	"alright",
	// Italian
	"si",
	"sì",
	"certo",
	"grazie",
	"mille",
	"vai",
	"avanti",
	"pure",
	"procedi",
	"continua",
	"perfetto",
	"bene",
	"ottimo",
	"va",
	"d'accordo",
	"daccordo",
	"accordo",
	"fai",
	"lo",
	"fallo",
	"prego",
	"capito",
	"ricevuto",
]);

const MAX_CHARS = 30;
const MAX_WORDS = 4;

export function isAcknowledgement(message: string): boolean {
	const text = message.trim();
	if (!text || text.length > MAX_CHARS || /[?¿]/.test(text)) return false;
	const words = text
		.toLowerCase()
		.normalize("NFC")
		.split(/[\s,.!;:()"“”]+/)
		.map((word) => word.replace(/^['’]+|['’]+$/g, "").replace(/’/g, "'"))
		.filter(Boolean);
	if (words.length === 0 || words.length > MAX_WORDS) return false;
	return words.every(
		(word) => WORDS.has(word) || WORDS.has(word.normalize("NFD").replace(/\p{M}/gu, ""))
	);
}
