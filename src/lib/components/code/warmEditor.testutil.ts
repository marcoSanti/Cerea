/**
 * CodeMirror loads on first use (`CodeMergeView`, `CodeFileViewer`): a dozen modules and, for a
 * file name it knows, its grammar, each fetched and transformed by the dev server the first time.
 * Under load that first load takes seconds, and a test's `expect.poll` window is one second, so the
 * first test of a file that waits on the editor failed whenever the machine was busy. Awaiting the
 * same imports in `beforeAll` (whose timeout is ten seconds) moves that one-time cost out of the
 * assertions: the polls then wait for the component to render, which is what they are for.
 */
export async function warmEditor(...fileNames: string[]): Promise<void> {
	const [, , language, data] = await Promise.all([
		import("@codemirror/view"),
		import("@codemirror/state"),
		import("@codemirror/language"),
		import("@codemirror/language-data"),
		import("@codemirror/merge"),
		import("@codemirror/theme-one-dark"),
	]);
	await Promise.all(
		fileNames.map((name) =>
			language.LanguageDescription.matchFilename(data.languages, name)?.load()
		)
	);
}
