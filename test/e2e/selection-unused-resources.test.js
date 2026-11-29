// A selection save used to carry resources that only the content outside the selection needed.
//
// Fonts: the fonts in use are collected in the page before the selection is applied, so the font of
// a block outside the selection was embedded although no text was left to draw with it. They are
// now collected on the selected elements only, and on the texts of the unselected <svg>, which
// the selection can draw through a <use>. The font is set on the <header> here, and not on its
// heading: the block before a selection stays in the page, hidden, so its rule is still in use,
// while a rule matching only removed elements already went with them, and its font too.
//
// Inline SVG images: an unselected <svg> was always kept whole, with every block holding one, because
// the selected content may reference it (a sprite, a shape, a gradient), and it was even displayed
// when it sat next to the selection. It is now removed unless something that stays names one of its
// ids. An <svg> holding a <style> is kept as before, since its rules apply to the whole page. With
// the hidden elements removed, the default, a symbol only an icon outside the selection used goes
// as well (SingleFile#331).
//
// These cases need a browser: the fonts in use come from computed styles, and the parser of the DOM
// the unit tests of single-file-core run on loses what follows a <style> inside an <svg>.

import { test } from "node:test";
import assert from "node:assert/strict";
import { createServer } from "node:http";
import { execFile } from "node:child_process";
import { promisify } from "node:util";
import { mkdtemp, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, dirname } from "node:path";
import { fileURLToPath } from "node:url";
import process from "node:process";
import { cliDirectory, fastCaptureArgs } from "../target.js";

const execFileAsync = promisify(execFile);
const TEST_TIMEOUT = 120000;
const FONTS_DIRECTORY = join(dirname(fileURLToPath(import.meta.url)), "..", "fidelity", "pages", "fonts");
const FONT_NAMES = ["band.ttf", "bar.ttf", "block.ttf"];
// the committed lib/ is a build of the pinned single-file-core release, so the change is only there
// once the pin carries it, and always in the dev build
const BUNDLE = await readFile(join(cliDirectory, "lib", "single-file-bundle.js"), "utf8");
const SUPPORTED = BUNDLE.includes("linearGradient[id]");
const SKIP = SUPPORTED ? false : "the pinned single-file-core does not carry the change yet";
const PAGE = "<html><head><style>" +
	"@font-face{font-family:\"Outside\";src:url(/fonts/band.ttf) format(\"truetype\")}" +
	"@font-face{font-family:\"Inside\";src:url(/fonts/bar.ttf) format(\"truetype\")}" +
	"@font-face{font-family:\"Both\";src:url(/fonts/block.ttf) format(\"truetype\")}" +
	"@font-face{font-family:\"Drawn\";src:url(/fonts/block.ttf) format(\"truetype\")}" +
	"header{font-family:\"Outside\",serif}article p{font-family:\"Inside\",serif}.both{font-family:\"Both\",serif}" +
	"</style></head><body>" +
	"<svg id=\"sprite\" style=\"display:none\">" +
	"<symbol id=\"icon-article\" viewBox=\"0 0 8 8\"><path d=\"M0 0h1\"/></symbol>" +
	"<symbol id=\"icon-menu\" viewBox=\"0 0 8 8\"><path d=\"M0 0h2\"/></symbol>" +
	"</svg>" +
	"<svg id=\"styled\" width=\"0\" height=\"0\"><style>.marked{outline:1px solid red}</style></svg>" +
	"<div style=\"font-family:Drawn,serif\"><svg id=\"label\" width=\"0\" height=\"0\"><text id=\"label-text\">AAAA</text></svg></div>" +
	"<svg id=\"sibling\" width=\"40\" height=\"40\"><rect width=\"40\" height=\"40\"/></svg>" +
	"<header><h1>AAAA</h1><nav><svg id=\"menu-icon\" width=\"8\" height=\"8\"><use href=\"#icon-menu\"/></svg><span class=\"both\">AAAA</span></nav></header>" +
	"<article><p>AAAA</p><p class=\"both\">AAAA</p><svg id=\"article-icon\" width=\"8\" height=\"8\"><use href=\"#icon-article\"/><use href=\"#label-text\"/></svg></article>" +
	"<footer><h1>AAAA</h1><svg id=\"footer-icon\" width=\"8\" height=\"8\"><rect width=\"8\" height=\"8\"/></svg></footer>" +
	"</body></html>";

test("the font of the content outside the selection is not embedded", { timeout: TEST_TIMEOUT, skip: SKIP }, async () => {
	const families = getFontFamilies(await save(["--selected-elements-selector", "article"]));
	assert.ok(!families.includes("Outside"), "the font only the block outside the selection uses was embedded");
	assert.ok(families.includes("Inside"), "the font of the selected text is missing");
	assert.ok(families.includes("Both"), "a font used inside and outside the selection is missing");
	assert.ok(families.includes("Drawn"), "the font of a text in an unselected svg the selection draws is missing");
});

test("an svg outside the selection is removed unless the selection needs it", { timeout: TEST_TIMEOUT, skip: SKIP }, async () => {
	const content = await save(["--selected-elements-selector", "article"]);
	assert.doesNotMatch(content, /id="?sibling/, "an svg written next to the selection was kept");
	assert.doesNotMatch(content, /id="?menu-icon/, "an icon in a block before the selection was kept");
	assert.doesNotMatch(content, /id="?footer-icon|<footer/, "the block after the selection was kept for its svg");
	assert.match(content, /id="?article-icon/, "the selected icon is missing");
	assert.match(content, /id="?icon-article/, "the symbol the selected icon points at is missing");
	assert.doesNotMatch(content, /id="?icon-menu/, "the symbol only an unselected icon pointed at was kept");
	assert.match(content, /id="?styled/, "an svg holding a stylesheet was removed");
});

test("control: the whole page keeps its fonts and its svg", { timeout: TEST_TIMEOUT, skip: SKIP }, async () => {
	const content = await save([]);
	assert.deepEqual(getFontFamilies(content).sort(), ["Both", "Drawn", "Inside", "Outside"]);
	for (const id of ["sibling", "menu-icon", "footer-icon", "article-icon", "icon-article", "icon-menu", "styled"]) {
		assert.match(content, new RegExp("id=\"?" + id), id + " is missing from the whole page");
	}
});

function getFontFamilies(content) {
	return Array.from(content.matchAll(/@font-face\s*\{[^}]*font-family:\s*"?([A-Za-z]+)/g)).map(match => match[1]);
}

async function save(args) {
	const fonts = new Map(await Promise.all(FONT_NAMES.map(async name => [name, await readFile(join(FONTS_DIRECTORY, name))])));
	const server = createServer((request, response) => {
		const fontName = FONT_NAMES.find(name => request.url == "/fonts/" + name);
		if (fontName) {
			response.writeHead(200, { "content-type": "font/ttf" }).end(fonts.get(fontName));
		} else {
			response.writeHead(200, { "content-type": "text/html" }).end(PAGE);
		}
	});
	await new Promise(resolve => server.listen(0, "localhost", resolve));
	const directory = await mkdtemp(join(tmpdir(), "single-file-test-"));
	try {
		const outputPath = join(directory, "out.html");
		await execFileAsync(process.execPath, [
			"single-file-node.js", ...fastCaptureArgs, "http://localhost:" + server.address().port + "/", outputPath, ...args
		], { cwd: cliDirectory });
		return await readFile(outputPath, "utf8");
	} finally {
		await rm(directory, { recursive: true, force: true });
		await new Promise(resolve => server.close(resolve));
	}
}
