/**
 * Copy the data files pdf.js fetches at run time from the npm package into
 * `static/pdfjs/`, so the PDF viewer reads them from our own origin:
 *
 * - `wasm/`: the JBIG2 and JPEG 2000 image decoders (scans come out blank
 *   without them) and the colour converter;
 * - `cmaps/`: character maps for CJK text with no embedded font;
 * - `standard_fonts/`: the standard PDF fonts, for files that do not embed them.
 *   The package's Liberation Sans is the old GPL-licensed release, so the OFL one
 *   Cerea already carries in `static/fonts/office/` replaces it;
 * - `iccs/`: the CMYK colour profile;
 * - `images/`: the icons of note annotations.
 *
 * Git-ignored; wired as part of the predev/prebuild hook. The QuickJS engine in
 * `wasm/` is left out on purpose: it runs the scripts inside a PDF, which Cerea
 * never does.
 */
import { cp, mkdir, readdir, rm } from "node:fs/promises";
import path from "node:path";

const packageRoot = path.resolve("node_modules/pdfjs-dist");
const outRoot = path.resolve("static/pdfjs");

await rm(outRoot, { recursive: true, force: true });
await mkdir(outRoot, { recursive: true });

for (const dir of ["cmaps", "standard_fonts", "iccs"]) {
	await cp(path.join(packageRoot, dir), path.join(outRoot, dir), { recursive: true });
}
await cp(path.join(packageRoot, "wasm"), path.join(outRoot, "wasm"), {
	recursive: true,
	filter: (source) => !path.basename(source).startsWith("quickjs"),
});

const ownFonts = path.resolve("static/fonts/office");
await rm(path.join(outRoot, "standard_fonts/LICENSE_LIBERATION"));
for (const style of ["Regular", "Bold", "Italic", "BoldItalic"]) {
	const name = `LiberationSans-${style}.ttf`;
	await cp(path.join(ownFonts, name), path.join(outRoot, "standard_fonts", name));
}
await cp(
	path.join(ownFonts, "LICENSE-Liberation.txt"),
	path.join(outRoot, "standard_fonts/LICENSE-Liberation.txt")
);

const images = path.join(packageRoot, "legacy/web/images");
await mkdir(path.join(outRoot, "images"), { recursive: true });
for (const name of await readdir(images)) {
	if (!name.startsWith("annotation-")) continue;
	await cp(path.join(images, name), path.join(outRoot, "images", name));
}
