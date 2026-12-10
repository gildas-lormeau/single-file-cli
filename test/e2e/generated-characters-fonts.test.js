/* global URL */

// removeUnusedFonts keeps a @font-face rule that has a unicode-range only when the page draws a
// character of that range, and removeUnusedGlyphs empties the glyphs of the characters the page
// does not draw. Both go by the characters the content script records, and a browser draws
// characters the DOM does not hold. Measured on 2026-12-09 in Chrome 158 and Firefox 161 with
// Georgia, by comparing a screenshot of the page with one of the saved page:
// - a newline of the text is drawn as a space;
// - `text-overflow: ellipsis` draws "…";
// - `hyphens: auto` and a soft hyphen draw a hyphen at the end of a line;
// - `font-variant-caps: small-caps` draws capitals for lowercase letters;
// - a submit button without a value is labelled by the browser.
// None of these was recorded: the saved page drew them with the next font, or lost the face.
//
// Each case below has a face of its own whose unicode-range holds the generated character alone,
// so the face is kept only when that character is recorded. The password case is the opposite:
// the value typed in a password field is never saved, and its characters were recorded all the
// same, which kept a face (and, with removeUnusedGlyphs, exactly the glyphs of the password).
//
// The fonts are data: URIs of a few bytes, as in pseudo-element-fonts.test.js: what is under test
// is whether the rule survives the save, and that needs the computed styles of a real browser.

import { test } from "node:test";
import assert from "node:assert/strict";
import { createServer } from "node:http";
import { execFile } from "node:child_process";
import { promisify } from "node:util";
import { mkdtemp, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import process from "node:process";
import { cliDirectory, fastCaptureArgs } from "../target.js";

const execFileAsync = promisify(execFile);
const TEST_TIMEOUT = 120000;
const FACES = [
	["SpaceFace", "U+20", "a newline drawn as a space"],
	["EllipsisFace", "U+2026", "the ellipsis of text-overflow"],
	["HyphenFace", "U+2D", "the hyphen of hyphens: auto"],
	["SoftHyphenFace", "U+2D", "the hyphen of a soft hyphen"],
	["CapitalsFace", "U+41-5A", "the capitals of small-caps"],
	["ButtonFace", "U+53", "the label of a submit button without a value"],
	// core 1.28.0: the text a ::first-letter or a ::first-line covers in a descendant, their own
	// text-transform and the one of a placeholder, the decimal digits a counter style falls back to
	// out of its range and the minus sign of a negative number
	["FirstLetterFace", "U+E9", "the first letter written in a descendant"],
	["FirstLineFace", "U+5A", "the first line written in a descendant"],
	["LetterCapitalFace", "U+4B", "the capital of an uppercase first letter"],
	["PlaceholderFace", "U+48", "the capitals of an uppercase placeholder"],
	["MarkerDigitFace", "U+34", "the digits a roman marker falls back to"],
	["MarkerSignFace", "U+2212,U+2D", "the minus sign of a negative marker"]
];
const PAGE = "<!DOCTYPE html><html lang=\"en\"><head><style>" +
	FACES.map(([family, range], index) => "@font-face{font-family:" + family + ";src:url(data:font/woff2;base64,AAAAAAAAAAA" + "ABCDEFIJKLMN"[index] + ");unicode-range:" + range + "}").join("") +
	"@font-face{font-family:PasswordFace;src:url(data:font/woff2;base64,AAAAAAAAAAAG);unicode-range:U+51}" +
	"@font-face{font-family:ControlFace;src:url(data:font/woff2;base64,AAAAAAAAAAAH);unicode-range:U+2026}" +
	"#letter::first-letter{font-family:FirstLetterFace,serif}#line::first-line{font-family:FirstLineFace,serif}" +
	"#capital::first-letter{font-family:LetterCapitalFace,serif;text-transform:uppercase}" +
	"#hint::placeholder{font-family:PlaceholderFace,serif;text-transform:uppercase}" +
	"#roman{list-style:upper-roman}#roman li::marker{font-family:MarkerDigitFace,serif}" +
	"#negative{list-style:decimal}#negative li::marker{font-family:MarkerSignFace,serif}" +
	"</style></head><body>" +
	"<p id=\"letter\"><span>\u00e9lan</span> vital</p><p id=\"line\"><b>Zebra</b> crossing</p><p id=\"capital\">kind words</p>" +
	"<input id=\"hint\" placeholder=\"hint\"><ol id=\"roman\" start=\"4998\"><li>a</li></ol><ol id=\"negative\" start=\"-2\"><li>a</li></ol>" +
	"<p style=\"font-family:SpaceFace,serif\">ab\ncd</p>" +
	"<p style=\"font-family:EllipsisFace,serif;width:60px;overflow:hidden;white-space:nowrap;text-overflow:ellipsis\">abcdefghijklmnopqrstuvwxyz</p>" +
	"<p style=\"font-family:HyphenFace,serif;width:60px;hyphens:auto\">incomprehensibilities</p>" +
	"<p style=\"font-family:SoftHyphenFace,serif;width:60px\">in­com­pre­hen­si­ble</p>" +
	"<p style=\"font-family:CapitalsFace,serif;font-variant-caps:small-caps\">abc</p>" +
	"<form><input type=\"submit\" style=\"font-family:ButtonFace,serif\"><input id=\"password\" type=\"password\" style=\"font-family:PasswordFace,serif\"></form>" +
	"<p style=\"font-family:ControlFace,serif\">abc</p>" +
	"<script>document.getElementById(\"password\").value = \"QQ\";</script>" +
	"</body></html>";

let capturePromise;

for (const [family, , label] of FACES) {
	test("the face holding " + label + " is kept", { timeout: TEST_TIMEOUT }, async () => {
		const families = await getCaptureResult();
		assert.equal(families.filter(name => name === family).length, 1, "the @font-face rule of " + family + " was dropped");
	});
}

test("the face holding the characters of a password is dropped", { timeout: TEST_TIMEOUT }, async () => {
	const families = await getCaptureResult();
	assert.equal(families.includes("PasswordFace"), false, "the characters typed in the password field were recorded");
});

// the control: a face whose range holds a character nothing draws is dropped, so the faces above
// are kept for their character and not because ranges stopped counting
test("a face whose range nothing draws is still dropped", { timeout: TEST_TIMEOUT }, async () => {
	const families = await getCaptureResult();
	assert.equal(families.includes("ControlFace"), false, "the rule survived although the page draws no ellipsis with it");
});

function getCaptureResult() {
	if (!capturePromise) {
		capturePromise = runCapture();
	}
	return capturePromise;
}

async function runCapture() {
	const server = createServer((request, response) => {
		const { pathname } = new URL(request.url, "http://localhost");
		if (pathname === "/") {
			response.writeHead(200, { "content-type": "text/html; charset=utf-8" }).end(PAGE);
		} else {
			response.writeHead(404).end();
		}
	});
	await new Promise(resolve => server.listen(0, "localhost", resolve));
	const directory = await mkdtemp(join(tmpdir(), "single-file-test-"));
	try {
		const outputPath = join(directory, "out.html");
		await execFileAsync(process.execPath, [
			"single-file-node.js", ...fastCaptureArgs, "http://localhost:" + server.address().port + "/", outputPath
		], { cwd: cliDirectory });
		const content = await readFile(outputPath, "utf8");
		return Array.from(content.matchAll(/@font-face\s*\{[^}]*font-family:\s*["']?([A-Za-z]+)/g)).map(match => match[1]);
	} finally {
		await rm(directory, { recursive: true, force: true });
		server.close();
	}
}
