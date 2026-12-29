/**
 * Unrelated messages of a made-up long thread for the evaluation's cases, so the case files stay
 * small: `count` messages from `at` on, four an hour. The same input gives the same messages.
 */
const TOPICS = [
	"the invoice page",
	"the nightly import",
	"the search box",
	"the export menu",
	"the sign-in page",
	"the usage chart",
	"the mail templates",
	"the calendar view",
	"the image resizer",
	"the audit table",
	"the feature list",
];

const FORMS = [
	"Can you check why {a} looks different on my phone since yesterday? It was fine in the morning, I think. If it is only the font, leave it and tell me what {b} does in the same case.",
	"ok thanks, that explains {a}. Write it down in the notes file so we don't look at it again next week, and add one line about {b} while you are there.",
	"Look at the logs of the last hours for anything about {a}, and tell me only what matters, not the whole output. Then compare it with what we saw for {b} last time.",
	"I tried {a} again with two accounts and it works now. Leave it as it is and go on with the next point on the list, which should be {b} if I remember well.",
	"What did we decide about {a}? I remember a discussion with option A and option B but not how it ended. The same question for {b}, a short answer is enough.",
	"Open an issue for {a} with the steps I gave you before, add the browser version, and link the older one. {b} can stay as it is, nobody complained about it so far.",
	"Two users asked about {a} this week. Draft a short answer for them, friendly, no jargon, and say that {b} is coming later without giving a date.",
];

export function fillerMessages(count: number, at: string): { text: string; at: string }[] {
	const start = new Date(at).getTime();
	return Array.from({ length: count }, (_, i) => ({
		text: FORMS[i % FORMS.length]
			.replace("{a}", TOPICS[i % TOPICS.length])
			.replace("{b}", TOPICS[(i * 3 + 4) % TOPICS.length]),
		at: new Date(start + i * 15 * 60_000).toISOString(),
	}));
}
