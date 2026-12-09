// --remove-unused-glyphs empties the glyphs the page does not draw. A font in the WOFF2 format is
// packed with Brotli, which SingleFile cannot do by itself in the page: the tool does it for it,
// outside the browser. With Firefox nothing answered the request, the font was left as it was and
// the option did nothing, silently (measured on a page of quantabooks.org: 6,494,265 bytes with
// and without the option, 6,477,606 with Chromium).
//
// The font is the one single-file-core builds for test/capture/font-unused-glyphs.js, written as
// WOFF2: 13 glyphs, of which the page draws "A" and "C". No browser accepts it for drawing, which
// does not matter here: the characters are recorded from the text, and what is compared is the
// size of the font saved with and without the option.

import { test } from "node:test";
import assert from "node:assert/strict";
import { createServer } from "node:http";
import { execFile } from "node:child_process";
import { promisify } from "node:util";
import { mkdtemp, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Buffer } from "node:buffer";
import process from "node:process";
import { cliDirectory, fastCaptureArgs } from "../target.js";

const execFileAsync = promisify(execFile);
const TEST_TIMEOUT = 120000;
const FONT = Buffer.from("d09GMgABAAAAAAGEAAsAAAAAB5wAAAE3AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAP0dTVUJQBk4AgSbKiGgBNgIkA0TLSAQgBQYHIBvXBgAEHv73c3dmiiTXJuLNIyV6JdEtiTUq+TdOH21nz4c/l/63teBArAMTZDagKBtegh3gAR6myqkUyOk2ZFIRh5PwHF48t6eRAXrCFJH1DYxNoEUJUBcaB7vbq2gvDZ6SUcrQAmZ9SEpUyN+qqV6hgBOq+gglK3tXKpFhJUcfM2xyxmf4Kfx9H/1JyNJtuSwk8SIexJ24EL3SuDQwcQ8qxwyv8e1hDVWUGt/P5aPqRv0QaHxlG2xEnMpkW+WG+DG0CHTdfIqweqpvotrOPgLz+IvqoUX7IHoGAkU2frec/IYy/mf5YQkvZDjs2V22tP2D4g+lupBRapFX7nNQREUTyCq+LHFt1kVXezohQYCUBHkhUeQWBrCOc9ziGb+kIiptKGPU24nQs5UMVXpOlUAWv6c+F8YqAA==", "base64");
const FONT_PATH = "/font.woff2";
const PAGE = `<html><head><title>unused glyphs</title>
<style>@font-face { font-family: Fixture; src: url(${FONT_PATH}) format("woff2") } p { font-family: Fixture }</style>
</head><body><p>AC</p></body></html>`;
const SAVED_FONT = /data:font\/woff2;base64,([A-Za-z0-9+/=]+)/;

test("--remove-unused-glyphs makes a WOFF2 font smaller", { timeout: TEST_TIMEOUT }, async () => {
	const wholeFont = getSavedFont(await savePage([]));
	const hollowedFont = getSavedFont(await savePage(["--remove-unused-glyphs"]));
	assert.ok(wholeFont, "control: the font is not in the page saved without the option");
	assert.ok(hollowedFont, "the font is not in the page saved with the option");
	assert.ok(hollowedFont.length < wholeFont.length, "the font has the same size with the option: " + hollowedFont.length + " characters against " + wholeFont.length);
});

function getSavedFont(content) {
	const match = content.match(SAVED_FONT);
	return match && match[1];
}

async function savePage(args) {
	const server = createServer((request, response) => {
		if (request.url == FONT_PATH) {
			response.writeHead(200, { "content-type": "font/woff2" }).end(FONT);
		} else {
			response.writeHead(200, { "content-type": "text/html" }).end(PAGE);
		}
	});
	await new Promise(resolve => server.listen(0, "localhost", resolve));
	const directory = await mkdtemp(join(tmpdir(), "single-file-test-"));
	try {
		const outputPath = join(directory, "out.html");
		await execFileAsync(process.execPath, [
			"single-file-node.js", ...fastCaptureArgs, ...args, "http://localhost:" + server.address().port + "/", outputPath
		], { cwd: cliDirectory });
		return await readFile(outputPath, "utf8");
	} finally {
		await rm(directory, { recursive: true, force: true });
		server.close();
	}
}
