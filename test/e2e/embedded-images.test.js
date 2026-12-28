/* global URL, Buffer */

// An image can be shown by an <object> or an <embed>, and a browser which cannot show the file of
// an <object> displays the content of the element instead. With the plugins, all of this was removed
// from the saved pages: the image shown by the <object>, and the picture or the text displayed in
// place of a missing image or of a Flash movie. Chromium and Firefox display both, measured on
// 2026-12-27. An <object> with neither `data` nor `type` displays its content in every browser, one
// with an empty `data` draws an empty box: the attributes are removed, not emptied.
// The content of an <object> which displays its file must stay out of sight. It often says that the
// browser is not able to show the file: when the file cannot be saved, the element is removed.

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
const PNG = Buffer.from("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==", "base64");
const FILES = {
	"/image.png": ["image/png", PNG],
	"/picture": ["image/png", PNG],
	"/movie.swf": ["application/x-shockwave-flash", "FWS"],
	"/document": ["text/html", "<p>a document</p>"]
};
const IMAGES = {
	"an object with a type": "<object id=\"i1\" data=\"/picture\" type=\"image/png\">hidden 1</object>",
	"an object without a type": "<object id=\"i2\" data=\"/image.png?v=1\">hidden 2</object>",
	"an embed with a type": "<embed id=\"i3\" src=\"/picture\" type=\"image/png\">",
	"an embed without a type": "<embed id=\"i4\" src=\"/image.png\">"
};
const FALLBACKS = {
	"a missing image": "<object data=\"/missing.png\" type=\"image/png\">fallback 1</object>",
	"a missing SVG image": "<object data=\"/missing.svg\" type=\"image/svg+xml\">fallback 2</object>",
	"a Flash movie": "<object data=\"/movie.swf\" type=\"application/x-shockwave-flash\"><param name=\"a\" value=\"b\"><b>fallback 3</b></object>",
	"a Flash movie with an image in its URL": "<object data=\"/movie.swf?image=/image.png\">fallback 4</object>",
	"an object in another one": "<object data=\"/movie.swf\"><object data=\"/missing.png\">fallback 5</object></object>"
};
const PAGE = "<!DOCTYPE html><html><head><title>embedded images</title></head><body>" +
	[...Object.values(IMAGES), ...Object.values(FALLBACKS)].map(element => "<div>" + element + "</div>").join("") +
	"<object data=\"/document\" width=\"40\" height=\"40\">unsupported browser</object>" +
	"<object data=\"/movie.swf\"><embed src=\"/movie.swf\"></object>" +
	"</body></html>";

async function save(page, args = []) {
	const server = createServer((request, response) => {
		const { pathname } = new URL(request.url, "http://localhost");
		const [contentType, body] = pathname == "/" ? ["text/html; charset=utf-8", page] : FILES[pathname] || [];
		response.writeHead(body ? 200 : 404, contentType ? { "content-type": contentType } : {}).end(body);
	});
	await new Promise(resolve => server.listen(0, "127.0.0.1", resolve));
	const directory = await mkdtemp(join(tmpdir(), "single-file-test-"));
	const outputPath = join(directory, "page.html");
	try {
		await execFileAsync(process.execPath, [
			"single-file-node.js", ...fastCaptureArgs, ...args, "http://localhost:" + server.address().port + "/", outputPath
		], { cwd: cliDirectory });
		return await readFile(outputPath, "utf8");
	} finally {
		await rm(directory, { recursive: true, force: true });
		await new Promise(resolve => server.close(resolve));
	}
}

function getTag(page, id) {
	const match = page.match(new RegExp("<(?:object|embed) id=\"?" + id + "[\" ][^>]*>"));
	return match && match[0];
}

function checkPage(page, label) {
	Object.keys(IMAGES).forEach((name, index) => {
		const tag = getTag(page, "i" + (index + 1));
		assert.ok(tag, label + ": " + name + " is not there");
		assert.ok(tag.includes("data:image/png;base64," + PNG.toString("base64").substring(0, 20)), label + ": " + name + " has no image");
		assert.match(tag, /type="?image\/png/, label + ": " + name + " has no type");
	});
	Object.keys(FALLBACKS).forEach((name, index) =>
		assert.match(page, new RegExp("<object>(?:<param[^>]*>)?(?:<b>)?fallback " + (index + 1)), label + ": the content displayed in place of " + name + " is not displayed"));
	assert.doesNotMatch(page, /unsupported browser/, label + ": the content of an object displaying a document appears");
	assert.doesNotMatch(page, /movie\.swf/, label + ": a Flash movie is still there");
	assert.doesNotMatch(page, /displayed-object/, label + ": an attribute of the capture is still there");
}

test("the images of <object> and <embed> and the content displayed in place of a file are saved", { timeout: TEST_TIMEOUT }, async () => {
	const page = await save(PAGE);
	checkPage(page, "first save");
	checkPage(await save(page), "second save");
});

test("blocked images are not kept in <object> and <embed>", { timeout: TEST_TIMEOUT }, async () => {
	const page = await save(PAGE, ["--block-images"]);
	assert.doesNotMatch(page, /data:image\/png/);
	assert.doesNotMatch(page, /hidden \d/, "the content of an object displaying a blocked image appears");
	assert.match(page, /<object>fallback 1/);
});
