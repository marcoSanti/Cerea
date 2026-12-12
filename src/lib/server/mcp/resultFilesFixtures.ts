import { crc32, deflateSync } from "node:zlib";
import { zipSync, strToU8 } from "fflate";

/** Test fixtures: small but real files, so the file-type sniffing sees what a connector would send. */

/** A small xlsx: a zip with the parts that tell Excel from a plain zip. */
export function tinyXlsx(): Buffer {
	const rows = Array.from(
		{ length: 60 },
		(_, i) => `<row r="${i + 1}"><c r="A${i + 1}"><v>${i}</v></c></row>`
	);
	return Buffer.from(
		zipSync({
			"[Content_Types].xml": strToU8(
				'<?xml version="1.0"?><Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types"><Override PartName="/xl/workbook.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.sheet.main+xml"/></Types>'
			),
			"_rels/.rels": strToU8("<Relationships/>"),
			"xl/workbook.xml": strToU8("<workbook/>"),
			"xl/worksheets/sheet1.xml": strToU8(
				`<worksheet><sheetData>${rows.join("")}</sheetData></worksheet>`
			),
		})
	);
}

function chunk(type: string, data: Buffer): Buffer {
	const length = Buffer.alloc(4);
	length.writeUInt32BE(data.length);
	const body = Buffer.concat([Buffer.from(type, "ascii"), data]);
	const crc = Buffer.alloc(4);
	crc.writeUInt32BE(crc32(body));
	return Buffer.concat([length, body, crc]);
}

/** A valid grayscale PNG of `side` x `side` pixels, over 1 KB for the default (noise does not compress). */
export function realPng(side = 48): Buffer {
	const header = Buffer.alloc(13);
	header.writeUInt32BE(side, 0);
	header.writeUInt32BE(side, 4);
	header[8] = 8; // bit depth
	header[9] = 0; // grayscale
	const raw = Buffer.alloc(side * (side + 1));
	let seed = 12345;
	for (let i = 0; i < raw.length; i += 1) {
		seed = (seed * 1103515245 + 12345) & 0x7fffffff;
		raw[i] = i % (side + 1) === 0 ? 0 : seed >> 16;
	}
	return Buffer.concat([
		Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
		chunk("IHDR", header),
		chunk("IDAT", deflateSync(raw)),
		chunk("IEND", Buffer.alloc(0)),
	]);
}

/** A PDF-looking file: the signature and padding. */
export function pdfBytes(): Buffer {
	return Buffer.concat([
		Buffer.from("%PDF-1.7\n"),
		Buffer.alloc(1200, 0x20),
		Buffer.from("\n%%EOF"),
	]);
}

/** A real small PDF of `pages` blank pages, with a valid cross-reference table (so pdf.js counts it). */
export function pdfWithPages(pages = 3): Buffer {
	const objs: string[] = [];
	const kids = Array.from({ length: pages }, (_, i) => `${3 + i} 0 R`).join(" ");
	objs.push("<< /Type /Catalog /Pages 2 0 R >>");
	objs.push(`<< /Type /Pages /Kids [${kids}] /Count ${pages} >>`);
	for (let i = 0; i < pages; i += 1) {
		objs.push("<< /Type /Page /Parent 2 0 R /MediaBox [0 0 200 200] >>");
	}
	let out = "%PDF-1.4\n";
	const offsets: number[] = [];
	objs.forEach((body, i) => {
		offsets.push(out.length);
		out += `${i + 1} 0 obj\n${body}\nendobj\n`;
	});
	const xref = out.length;
	out += `xref\n0 ${objs.length + 1}\n0000000000 65535 f \n`;
	for (const o of offsets) out += `${String(o).padStart(10, "0")} 00000 n \n`;
	out += `trailer\n<< /Size ${objs.length + 1} /Root 1 0 R >>\nstartxref\n${xref}\n%%EOF\n`;
	return Buffer.from(out, "latin1");
}

/** A small pptx: a zip with the parts that tell PowerPoint from a plain zip, and `slides` slides. */
export function tinyPptx(slides = 4): Buffer {
	const files: Record<string, Uint8Array> = {
		"[Content_Types].xml": strToU8(
			'<?xml version="1.0"?><Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types"><Override PartName="/ppt/presentation.xml" ContentType="application/vnd.openxmlformats-officedocument.presentationml.presentation.main+xml"/></Types>'
		),
		"_rels/.rels": strToU8("<Relationships/>"),
		"ppt/presentation.xml": strToU8("<p:presentation/>"),
	};
	for (let i = 1; i <= slides; i += 1) {
		files[`ppt/slides/slide${i}.xml`] = strToU8(`<p:sld>${"Slide text ".repeat(40)}${i}</p:sld>`);
	}
	return Buffer.from(zipSync(files));
}

/** A small docx: a zip with the parts that tell Word from a plain zip. */
export function tinyDocx(): Buffer {
	return Buffer.from(
		zipSync({
			"[Content_Types].xml": strToU8(
				'<?xml version="1.0"?><Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types"><Override PartName="/word/document.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.document.main+xml"/></Types>'
			),
			"_rels/.rels": strToU8("<Relationships/>"),
			"word/document.xml": strToU8(`<w:document>${"Some text ".repeat(150)}</w:document>`),
		})
	);
}
