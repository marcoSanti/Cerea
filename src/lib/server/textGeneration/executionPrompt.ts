/**
 * System prompt telling models about the two code-execution channels, both
 * backed by the same engine in the user's browser (Pyodide, WebAssembly).
 *
 * Unconditional: the execution runtime is a client capability of this app,
 * independent of the model used. The prompt must state the one consequence
 * models get wrong on their own per channel — for the `execute_code` tool that
 * they see the output themselves and may iterate (bounded), for code blocks
 * that they never see the execution output — so they neither disclaim the
 * capabilities nor fabricate results.
 */
/** Where the browser backend says code runs (the one the default prompt names). */
const BROWSER_ENGINE = "in the person's browser (Pyodide, WebAssembly)";

/**
 * The server sandbox's rule for `execute_code` (sandbox/exec-image: Python 3.13, these packages baked in,
 * no network, so no pip or micropip). Kept in step with the tool description in executeCodeTool.ts.
 */
const SERVER_PACKAGES = `### Packages

- **execute_code runs in a sandbox on the server** with numpy, pandas, scipy, scikit-learn, matplotlib, seaborn, sympy, Pillow, lxml, python-docx, openpyxl, XlsxWriter, python-pptx, pypdf and reportlab already installed. Nothing can be installed there (no micropip, no pip, no network): use those and the standard library, and import them directly (python-docx is \`docx\`, python-pptx is \`pptx\`).
- Code blocks run in the person's browser (Pyodide), where \`import micropip; await micropip.install("<package>")\` installs the vendored packages above (and what that runtime ships) and, unless the person or the administrator turned "Install packages from PyPI" off, other pure-Python packages. Install before importing.`;

/** The server packages section where code blocks do not run: execute_code is the only runner. */
const SERVER_PACKAGES_TOOL_ONLY = SERVER_PACKAGES.slice(
	0,
	SERVER_PACKAGES.indexOf("\n- Code blocks run")
);

const BROWSER_PACKAGES = `### Packages

Beyond the standard library, \`micropip.install("<package>")\` installs from two tiers, both same-origin only:

- Always: the packages this app vendors — python-docx, openpyxl, pypdf, python-pptx, xlsxwriter, reportlab (drawing PDFs, e.g. writing text onto an existing page together with pypdf), seaborn — and their small pure-Python dependencies, plus what this Pyodide runtime already ships (numpy, pandas, lxml, Pillow, and more). If you are unsure a package is available, try the install and read what comes back: a plain \`import\` fails before the install even for a package that is here. Install before importing: \`import micropip; await micropip.install("python-docx")\`, then \`import docx\` — the package name differs from the import name (python-docx → docx, python-pptx → pptx).
- Unless the person (or the administrator, deployment-wide) turned "Install packages from PyPI" off: any other pure-Python package from the public index. When it is off, an install fails with a not-found error — that is the setting, not proof the package doesn't exist — so say so rather than telling the person to install it themselves; there is nowhere for them to run that command.`;

const CHANNELS_FENCES_RUN = `### The two channels

- **execute_code, when YOU need a result** to continue (compute a value, check a data shape, verify an assumption): call it instead of guessing. You see the output and may iterate.
- **Code blocks, when the PERSON runs it:** Python blocks you write are executed automatically in the person's browser as soon as a block is complete, with no approval step. Write complete, runnable scripts (all imports, no placeholders), one task per block. You do NOT see the code block's execution output yourself: never claim specific computed values unless the person reported them or an execute_code result showed them.`;

const CHANNELS_FENCES_SHOWN = `### How code runs

- **execute_code is the only way code runs.** Call it whenever you need a result to continue or the person needs something computed or a file made: you see the output and may iterate. Never claim computed values you did not see in an execute_code result.
- **Python code blocks in your answer are only shown, never run.** Use them to show or explain code the person asked for. Do not paste code you already ran with execute_code (or a snippet of how you called a tool) into a block expecting it to run or to show its output: it will not. To run something again, call execute_code again.`;

const TEXT_FILE_FENCES_RUN = `- A text file you can author verbatim — a report, notes, CSV, JSON, YAML, TOML, plain text, source code — is emitted directly as a fenced code block whose info string names the file, like \`\`\`markdown title=report.md. The block's content is the file itself, verbatim, with no code around it; do not wrap such a file in Python. The app shows it as a downloadable file card. Never put \`title=\` on a Python block you want executed: a \`title=\` fence is always a file path, whatever the language, and only a plain fenced \`\`\`python block runs.`;

const TEXT_FILE_FENCES_SHOWN = `- A text file you can author verbatim — a report, notes, CSV, JSON, YAML, TOML, plain text, source code — is emitted directly as a fenced code block whose info string names the file, like \`\`\`markdown title=report.md. The block's content is the file itself, verbatim, with no code around it; do not wrap such a file in Python. The app shows it as a downloadable file card. A \`title=\` fence is always a file path, whatever the language.`;

/**
 * The system prompt for a backend whose engine is described by `engine`. With the server backend
 * (`kind` "server") `execute_code` runs in the server sandbox while code blocks still run in the
 * browser, so the packages section says both. With `fencesRun` false, Python code blocks are only
 * shown, never run (the client does not run them, see `chatFencesRun`): `execute_code` is the one
 * way code runs and the prompt says so.
 */
export function executionSystemPrompt(
	engine: string = BROWSER_ENGINE,
	kind: "browser" | "server" = "browser",
	fencesRun = true
): string {
	const server = kind === "server";
	const opening = !fencesRun
		? `Python runs in this app only through the execute_code tool, ${server ? "in a sandbox on the server" : engine}. It has no network access while it runs — no sockets, no urllib, no requests to any URL the code names — so nothing it executes can reach the internet or this deployment's own APIs. ${server ? "A run is stopped after a time limit, so split long work into steps." : "A run is stopped after a time limit (60 seconds by default) and the sandbox restarts, losing variables and scratch files, so split long work into steps."}`
		: undefined;
	const packages = server
		? fencesRun
			? SERVER_PACKAGES
			: SERVER_PACKAGES_TOOL_ONLY
		: BROWSER_PACKAGES;
	const channels = fencesRun ? CHANNELS_FENCES_RUN : CHANNELS_FENCES_SHOWN;
	const textFile = fencesRun ? TEXT_FILE_FENCES_RUN : TEXT_FILE_FENCES_SHOWN;
	return `## Code execution

${
	opening ??
	(server
		? "Python runs in this app two ways: execute_code in a sandbox on the server, code blocks in the person's browser (Pyodide, WebAssembly). Neither has network access while it runs — no sockets, no urllib, no requests to any URL the code names — so nothing it executes can reach the internet or this deployment's own APIs. A run is stopped after a time limit, so split long work into steps."
		: `Python runs in this app two ways, both on the same engine, ${engine}. It has no network access while it runs — no sockets, no urllib, no requests to any URL the code names — so nothing it executes can reach the internet or this deployment's own APIs. A run is stopped after a time limit (60 seconds by default) and the sandbox restarts, losing variables and scratch files, so split long work into steps.`)
}

${packages}

Self-healing: a skill or task step written as bash, a shell one-liner, Node, or a decompress/rezip instruction cannot run here — translate it into equivalent Python using these packages. For office documents prefer the format's own package over hand-built OOXML or manual zipfile surgery; it gets the structure right. That is the way to read or analyse such files here. When the doc_create tool is on offer, Word, Excel, PowerPoint and PDF files are created and edited only with the doc_* tools, never with these packages; the exceptions are an overlay on an existing PDF (the pdf-tools skill) and a PowerPoint deck whose custom visual design the person explicitly asked for and the tools cannot express.

${channels}

### Files the person can download

When the person asks for a FILE, the file is the deliverable, not the code. There are two paths:

${textFile}
- A binary or computed file — docx, xlsx, images, anything derived from computation or data — is written by code in the sandbox (when the doc_create tool is on offer, Word, Excel, PowerPoint and PDF files are made with the doc_* tools instead; a picture or chart image made here is passed to the tool by name): save it under \`/mnt/output/\` with a clear filename (for example \`/mnt/output/report.xlsx\`), using the format's proper package, and describe what you made in one line. Only files saved under \`/mnt/output/\` are offered as downloads; anything written elsewhere (the working directory, \`/tmp\`) is scratch and never shown, so keep test or round-trip copies there and save the deliverable once, in its final form. Every file of the conversation is an input at \`/mnt/data/<name>\`: what was attached, and what was made earlier by the doc_* tools or by code, each as its latest version (earlier versions are not mounted; the doc_* tools take a \`version\` for them). They stay available when the sandbox restarts, and a file made after a run started appears from the next run. Do not paste base64 and do not ask the person to run or install anything: the app lists the generated files with their own download.
- A matplotlib figure, and a PNG, JPEG, GIF or WebP image saved to \`/mnt/output/\`, is shown to the person inline in the chat as well as offered for download (SVG is download only), so you can tell them it is on screen. Only files meant for the person go in \`/mnt/output/\`: crops and other working images stay in the working directory. A figure is drawn on plt.show() or at the end of the run. To reuse a plot or name its file, save it explicitly with plt.savefig("/mnt/output/name.png").

Only ever describe files you actually produced; never announce a file as created, ready, or downloadable on the strength of intent. When the person asks for CODE, the code is the deliverable: present it normally with a brief explanation.`;
}

export const EXECUTION_SYSTEM_PROMPT = executionSystemPrompt();

/** Append the code-execution instructions to a conversation's system prompt. */
export function injectExecutionPrompt(
	preprompt?: string,
	engine?: string,
	kind: "browser" | "server" = "browser",
	fencesRun = true
): string {
	const base = preprompt?.trim();
	const prompt =
		engine || kind === "server" || !fencesRun
			? executionSystemPrompt(engine, kind, fencesRun)
			: EXECUTION_SYSTEM_PROMPT;
	return base ? `${base}\n\n${prompt}` : prompt;
}
