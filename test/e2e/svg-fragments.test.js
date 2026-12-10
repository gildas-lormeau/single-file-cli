// What only a browser shows about SVG fragments.
//
// Several <img> of one SVG file with different fragments: Chrome reports the address of the first
// image that loaded the file as the currentSrc of the others, so they were all saved with the
// first fragment (Chrome 158, 2026-12-10). The file has a :target rule, which makes the fragment
// decide what is drawn, so each image keeps its own.
//
// An SVG file referenced by <use>: its styles, the gradient its symbol uses and its image come
// with the symbol. The image is only known once the file is fetched, after the other requests of
// the page have started. The symbol is used in two <svg> and holds a gradient, so each <svg> gets
// its copy; a plain symbol used in two <svg> is inlined once.

/* global atob */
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
const PNG = Uint8Array.from(atob("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg=="), character => character.charCodeAt(0));
const STACK = "<svg xmlns=\"http://www.w3.org/2000/svg\" width=\"40\" height=\"40\"><style>g{display:none}g:target{display:inline}</style>" +
	"<g id=\"first\"><rect width=\"40\" height=\"40\"/></g><g id=\"second\"><circle cx=\"20\" cy=\"20\" r=\"20\"/></g></svg>";
const ICONS = "<svg xmlns=\"http://www.w3.org/2000/svg\"><style>.tint{fill:red}</style><defs><linearGradient id=\"shade\"><stop offset=\"0\" stop-color=\"lime\"/></linearGradient></defs>" +
	"<symbol id=\"icon\" viewBox=\"0 0 10 10\"><rect class=\"tint\" width=\"5\" height=\"10\"/><rect x=\"5\" width=\"5\" height=\"10\" fill=\"url(#shade)\"/><image href=\"picture.png\" width=\"2\" height=\"2\"/></symbol>" +
	"<symbol id=\"plain\" viewBox=\"0 0 10 10\"><circle class=\"tint\" cx=\"5\" cy=\"5\" r=\"5\"/></symbol></svg>";
const PAGE = `<html><head><title>svg fragments</title></head><body>
<img id="first" src="stack.svg#first"><img id="second" src="stack.svg#second"><img id="whole" src="stack.svg">
<svg id="icon-a" width="40" height="40"><use href="assets/icons.svg#icon"/></svg>
<svg id="icon-b" width="40" height="40"><use href="assets/icons.svg#icon"/></svg>
<svg id="plain-a" width="40" height="40"><use href="assets/icons.svg#plain"/></svg>
<svg id="plain-b" width="40" height="40"><use href="assets/icons.svg#plain"/></svg>
</body></html>`;
const RESOURCES = {
	"/stack.svg": { body: STACK, contentType: "image/svg+xml" },
	"/assets/icons.svg": { body: ICONS, contentType: "image/svg+xml" },
	"/assets/picture.png": { body: PNG, contentType: "image/png" }
};

let capturePromise;

test("each image of one file keeps its own fragment", { timeout: TEST_TIMEOUT }, async () => {
	const { content } = await getCaptureResult();
	assert.match(getElement(content, "img", "first"), /src="?data:image\/svg\+xml;base64,[^"#> ]+#first/);
	assert.match(getElement(content, "img", "second"), /src="?data:image\/svg\+xml;base64,[^"#> ]+#second/);
	assert.match(getElement(content, "img", "whole"), /src="?data:image\/svg\+xml;base64,[^"#> ]+["> ]/);
});

test("a file referenced by <use> comes with its styles, its gradient and its image", { timeout: TEST_TIMEOUT }, async () => {
	const { content, requests } = await getCaptureResult();
	const iconSVG = getSVG(content, "icon-a");
	const id = (iconSVG.match(/<symbol id="?(sf-svg-\d+)/) || [])[1];
	assert.ok(id, "the symbol was not inlined: " + iconSVG);
	assert.ok(iconSVG.includes("#" + id + ":is(.tint),#" + id + " :is(.tint){fill:red}"), "the rule of the file is missing: " + iconSVG);
	assert.match(iconSVG, new RegExp("<lineargradient id=\"?" + id + "-shade"), "the gradient is missing");
	assert.ok(iconSVG.includes("url(#" + id + "-shade)"), "the reference to the gradient does not follow");
	assert.match(iconSVG, /<image href="?data:image\/png;base64,/, "the image of the file was not fetched");
	assert.ok(requests.includes("/assets/picture.png"), "the image was not requested from the address of the file: " + requests.join(" "));
	assert.match(iconSVG, new RegExp("<use href=\"?#" + id + "[\"> ]"), "the <use> does not reference the inlined symbol");
});

test("a symbol holding a gradient is inlined in each <svg>, a plain one once", { timeout: TEST_TIMEOUT }, async () => {
	const { content } = await getCaptureResult();
	assert.match(getSVG(content, "icon-b"), /<symbol id="?sf-svg-\d+/, "the second <svg> has no copy of the symbol with a gradient");
	const plainId = (getSVG(content, "plain-a").match(/<symbol id="?(sf-svg-\d+)/) || [])[1];
	assert.ok(plainId, "the plain symbol was not inlined");
	const secondPlainSVG = getSVG(content, "plain-b");
	assert.ok(!secondPlainSVG.includes("<symbol"), "the plain symbol was inlined twice: " + secondPlainSVG);
	assert.match(secondPlainSVG, new RegExp("<use href=\"?#" + plainId + "[\"> ]"), "the second <use> does not reference the shared symbol");
});

function getElement(content, tagName, id) {
	return (content.match(new RegExp("<" + tagName + " id=\"?" + id + "[\" ][^>]*>")) || [""])[0];
}

function getSVG(content, id) {
	const start = content.search(new RegExp("<svg id=\"?" + id + "[\" ]"));
	return start == -1 ? "" : content.substring(start, content.indexOf("</svg>", start) + 6);
}

function getCaptureResult() {
	capturePromise = capturePromise || savePage();
	return capturePromise;
}

async function savePage() {
	const requests = [];
	const server = createServer((request, response) => {
		requests.push(request.url);
		const resource = RESOURCES[request.url];
		if (resource) {
			response.writeHead(200, { "content-type": resource.contentType }).end(resource.body);
		} else if (request.url == "/") {
			response.writeHead(200, { "content-type": "text/html" }).end(PAGE);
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
		return { content: await readFile(outputPath, "utf8"), requests };
	} finally {
		await rm(directory, { recursive: true, force: true });
		server.close();
	}
}
