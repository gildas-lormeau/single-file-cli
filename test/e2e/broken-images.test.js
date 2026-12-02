/* global URL */

// An image without content is saved with `src="data:,"`, and core added a rule hiding every such
// image with `display:none`. The rule is there for an image the page displayed and the capture
// could not get. An image that was already broken on the page went through it too, and that moved
// things: a broken image keeps its box and still counts as a flex item. Measured on
// blog.dera.page, whose logo image answers 404: the `column-gap` between the image and the title
// disappeared with the image, and the title sat 8.8px further left in the saved page, in Chrome
// 158 and in Firefox 161.
//
// Whether an image is broken is read in the page by the content script (complete, a current
// source, no natural size), which the unit tests of core cannot observe on their DOM. So the check
// is made here on what the browser lays out: a script records where the text next to the image
// starts, in the page and again in the saved page reopened from its file, and the two must agree.
//
// The second test is the control. An image the page did display and that the capture cannot fetch
// is still hidden, or the fix would have traded one difference for the icon Firefox draws.
//
// The fix shipped in single-file-core 1.21.1, and its correction for the second save in 1.21.2, so
// these run against the committed lib/ as well.

import { test } from "node:test";
import assert from "node:assert/strict";
import { createServer } from "node:http";
import { execFile } from "node:child_process";
import { promisify } from "node:util";
import { mkdtemp, readFile, writeFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { pathToFileURL } from "node:url";
import { Buffer } from "node:buffer";
import process from "node:process";
import { cliDirectory, fastCaptureArgs } from "../target.js";

const execFileAsync = promisify(execFile);
const TEST_TIMEOUT = 180000;
const RED_DOT = Buffer.from("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==", "base64");
// the shape of the logo: the image has a height and an empty alternative text, so its box is 0x35,
// and the gap of the flex container is what separates it from the text. The doctype matters: in
// quirks mode a broken image with one dimension is drawn as a square
const NOT_FOUND_PAGE = "<html><head><title>404 Not Found</title></head><body><h1>Not Found</h1></body></html>";
const ROW_STYLE = "display:flex;column-gap:20px;align-items:center;margin:0";
const PAGES = {
	"/broken": "<!DOCTYPE html><html><head><title>broken</title></head><body style=\"margin:0\"><div style=\"" + ROW_STYLE + "\">" +
		"<img id=\"probe\" src=\"/missing.png\" alt=\"\" height=\"35\"><span id=\"label\">Home</span></div></body></html>",
	"/displayed": "<!DOCTYPE html><html><head><title>displayed</title></head><body style=\"margin:0\"><div style=\"" + ROW_STYLE + "\">" +
		"<img id=\"probe\" src=\"/once.png\" alt=\"\" width=\"40\" height=\"35\"><span id=\"label\">Home</span></div></body></html>",
	"/both": "<!DOCTYPE html><html><head><title>both</title></head><body style=\"margin:0\"><div style=\"" + ROW_STYLE + "\">" +
		"<img id=\"lost\" src=\"/once.png\" alt=\"\" width=\"40\" height=\"35\"><img id=\"broken\" src=\"/missing.png\" alt=\"\" width=\"40\" height=\"35\">" +
		"<span id=\"label\">Home</span></div></body></html>"
};

test("an image that was broken on the page keeps its place in the saved page", { timeout: TEST_TIMEOUT }, async () => {
	const { saved, reopened } = await captureAndReopen("/broken");
	const pageOffset = getOffset(saved, "page");
	assert.equal(pageOffset, "20", "the fixture does not lay the text out after the gap of the broken image");
	assert.equal(getOffset(reopened, "saved"), pageOffset, "the text next to the broken image moved in the saved page");
});

test("an image the page displayed and the capture cannot fetch is still hidden", { timeout: TEST_TIMEOUT }, async () => {
	const { saved, reopened } = await captureAndReopen("/displayed");
	assert.equal(getOffset(saved, "page"), "60", "the fixture did not display the image");
	assert.match(saved, /<img id="?probe"?[^>]*src="?data:,/, "the image the capture could not fetch was not emptied");
	assert.equal(getOffset(reopened, "saved"), "0", "the image without content is no longer hidden");
});

// In a saved page both images have the same empty source, and both are complete without a natural
// size: read there, the image that was hidden looks as broken as the other. The first version of
// the fix marked it on a second save made with --remove-hidden-elements=false (with the default,
// the hidden image is recognised as hidden first), and it came back as a visible broken image. An
// empty source says nothing about the page the image came from, so it is never reported as
// broken, and the mark of the first save is what a second save goes by.
test("saving a saved page again keeps the hidden image hidden and the broken one in place", { timeout: TEST_TIMEOUT }, async () => {
	const { saved, reopened } = await captureAndReopen("/both", ["--remove-hidden-elements=false"]);
	assert.equal(getOffset(saved, "page"), "120", "the fixture did not lay out the two images");
	assert.equal(getOffset(reopened, "saved"), "60", "the first save does not hide one image and keep the box of the other");
	assert.match(reopened, /<img id="?broken"?[^>]*data-sf-broken/, "the broken image lost its mark in the second save");
	assert.doesNotMatch(reopened, /<img id="?lost"?[^>]*data-sf-broken/, "the hidden image is marked as broken in the second save");
});

// the offset a browser script wrote on the text, under a name of its own for each pass: the
// reopened page carries both, and one attribute would let a script that did not run pass for a
// script that measured the same value
function getOffset(html, name) {
	const match = html.match(new RegExp("data-" + name + "-offset=\"?(-?[0-9.]+)"));
	return match && match[1];
}

async function captureAndReopen(pathname, reopenArgs = []) {
	let imageRequests = 0;
	const server = createServer((request, response) => {
		const requestPathname = new URL(request.url, "http://localhost").pathname;
		if (PAGES[requestPathname]) {
			response.writeHead(200, { "content-type": "text/html", "cache-control": "no-store" }).end(PAGES[requestPathname]);
		} else if (requestPathname == "/once.png" && !imageRequests++) {
			// served to the page and to nobody after it: `no-store` keeps the browser from
			// answering the request of the capture from its cache
			response.writeHead(200, { "content-type": "image/png", "cache-control": "no-store" }).end(RED_DOT);
		} else {
			// with a body, as servers answer: core empties the source of an image whose answer is
			// an HTML page, and keeps an empty `data:application/octet-stream` URI for a 404
			// without a body, which the rule never matched
			response.writeHead(404, { "content-type": "text/html" }).end(NOT_FOUND_PAGE);
		}
	});
	await new Promise(resolve => server.listen(0, "localhost", resolve));
	const directory = await mkdtemp(join(tmpdir(), "single-file-test-"));
	try {
		const savedPath = join(directory, "saved.html");
		const reopenedPath = join(directory, "reopened.html");
		await runCli(["http://localhost:" + server.address().port + pathname, savedPath, "--browser-script", await writeProbe(directory, "page")]);
		await runCli([pathToFileURL(savedPath).href, reopenedPath, "--browser-script", await writeProbe(directory, "saved"), ...reopenArgs]);
		return { saved: await readFile(savedPath, "utf-8"), reopened: await readFile(reopenedPath, "utf-8") };
	} finally {
		await rm(directory, { recursive: true });
		server.close();
	}
}

// the load event comes after the images have loaded or failed, so the layout it measures is the
// one the capture sees
async function writeProbe(directory, name) {
	const scriptPath = join(directory, "probe-" + name + ".js");
	await writeFile(scriptPath, "addEventListener(\"load\",()=>{const label=document.getElementById(\"label\");" +
		"if(label){label.setAttribute(\"data-" + name + "-offset\",String(label.getBoundingClientRect().x));}});");
	return scriptPath;
}

function runCli(args) {
	return execFileAsync(process.execPath, ["single-file-node.js", ...fastCaptureArgs, ...args], { cwd: cliDirectory });
}
