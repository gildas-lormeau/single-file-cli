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
// The other tests are about the image the page did display and that the capture cannot fetch. It
// was hidden with `display:none`, so that Firefox draws no icon for it, and its space collapsed:
// on a page of 28 layouts with every image refused to the capture, none kept its layout. It is now
// given a transparent SVG of the natural size the content script read on the page, which keeps 27
// of them, in Chrome 158 and Firefox 161 (the last one is an SVG image without size). The natural
// size is, again, something only a browser reports.
//
// The fix for the broken images shipped in single-file-core 1.21.1 and 1.21.2. The placeholder,
// the answer without body and the srcset candidate shipped in 1.22.0, so all of these run against
// the committed lib/ as well.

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
// the placeholder of the 1x1 image, in the two ways the page may quote the attribute
const PLACEHOLDER_PATTERN = /src=(?:'|"|&quot;)?data:image\/svg\+xml,<svg xmlns=(?:"|&quot;)http:\/\/www\.w3\.org\/2000\/svg(?:"|&quot;) width=(?:"|&quot;)1(?:"|&quot;) height=(?:"|&quot;)1(?:"|&quot;)><\/svg>/;
const ROW_STYLE = "display:flex;column-gap:20px;align-items:center;margin:0";
const PAGES = {
	"/broken": "<!DOCTYPE html><html><head><title>broken</title></head><body style=\"margin:0\"><div style=\"" + ROW_STYLE + "\">" +
		"<img id=\"probe\" src=\"/missing.png\" alt=\"\" height=\"35\"><span id=\"label\">Home</span></div></body></html>",
	"/displayed": "<!DOCTYPE html><html><head><title>displayed</title></head><body style=\"margin:0\"><div style=\"" + ROW_STYLE + "\">" +
		"<img id=\"probe\" src=\"/once.png\" alt=\"\" height=\"35\"><span id=\"label\">Home</span></div></body></html>",
	"/candidate": "<!DOCTYPE html><html><head><title>candidate</title></head><body style=\"margin:0\"><div style=\"" + ROW_STYLE + "\">" +
		"<img id=\"probe\" src=\"/always.png\" srcset=\"/once.png 1x\" alt=\"\" height=\"35\"><span id=\"label\">Home</span></div></body></html>",
	"/both": "<!DOCTYPE html><html><head><title>both</title></head><body style=\"margin:0\"><div style=\"" + ROW_STYLE + "\">" +
		"<img id=\"lost\" src=\"/once.png\" alt=\"\" height=\"35\"><img id=\"broken\" src=\"/missing.png\" alt=\"\" width=\"40\" height=\"35\">" +
		"<span id=\"label\">Home</span></div></body></html>"
};

test("an image that was broken on the page keeps its place in the saved page", { timeout: TEST_TIMEOUT }, async () => {
	const { saved, reopened } = await captureAndReopen("/broken");
	const pageOffset = getOffset(saved, "page");
	assert.equal(pageOffset, "20", "the fixture does not lay the text out after the gap of the broken image");
	assert.equal(getOffset(reopened, "saved"), pageOffset, "the text next to the broken image moved in the saved page");
});

// The image is square and has a height only, so its width comes from its natural size: 35 and the
// gap put the text at 55. A placeholder of another shape, or no placeholder, would put it elsewhere.
test("an image the page displayed and the capture cannot fetch keeps its space", { timeout: TEST_TIMEOUT }, async () => {
	const { saved, reopened } = await captureAndReopen("/displayed");
	assert.equal(getOffset(saved, "page"), "55", "the fixture did not display the image");
	assert.match(saved, PLACEHOLDER_PATTERN, "the image the capture could not fetch got no placeholder");
	assert.equal(getOffset(reopened, "saved"), "55", "the text next to the lost image moved in the saved page");
});

// Many servers answer 404 without any body. core embeds the body of an image whatever its status,
// and it embedded that one as it stood: `data:application/octet-stream;base64,`, a data URI
// holding nothing, which nothing recognised as an image without content. The image the page had
// displayed stayed in the saved page as a broken image. Such an answer is now no content at all,
// and the image gets its placeholder like any other lost image.
test("an image the page displayed keeps its space when the capture gets an answer without body", { timeout: TEST_TIMEOUT }, async () => {
	const { saved, reopened } = await captureAndReopen("/displayed", { emptyNotFound: true });
	assert.equal(getOffset(saved, "page"), "55", "the fixture did not display the image");
	assert.doesNotMatch(saved, /data:application\/octet-stream;base64,["' >]/, "the answer without body was embedded as an empty data URI");
	assert.match(saved, PLACEHOLDER_PATTERN, "the image answered without body got no placeholder");
	assert.equal(getOffset(reopened, "saved"), "55", "the text next to the lost image moved in the saved page");
});

// The page displays the candidate of the srcset, and the capture gets the src and not the
// candidate. The candidate was written `data:, 1x`, which a browser reads as the URL `data:` and
// prefers to the src: the saved page showed a broken image although it held the picture. Its box
// is 0x35 then, and the text sits at 20. A candidate without content is dropped now, and the saved
// src is what the page displays.
test("an image whose srcset candidate cannot be fetched falls back on its saved src", { timeout: TEST_TIMEOUT }, async () => {
	const { saved, reopened } = await captureAndReopen("/candidate");
	assert.equal(getOffset(saved, "page"), "55", "the fixture did not display the image");
	assert.doesNotMatch(saved, /srcset=/, "the failed candidate was not dropped");
	assert.equal(getOffset(reopened, "saved"), "55", "the saved page does not display the saved src");
});

// A saved page is saved again by the annotation editor, and by anyone who opens it and saves it.
// What the first save wrote must read the same to the second one. The first version of the fix for
// the broken images got it wrong: in a saved page an image hidden for want of content has an empty
// source and no natural size, which is what "broken" looks like, and a second save made with
// --remove-hidden-elements=false marked it and brought it back as a visible broken image. An empty
// source is never reported as broken since, and the mark of the first save is what a second save
// goes by. Here the lost image carries a placeholder, which is an image like another to the second
// save. The layout is measured a third time, in the page the second save produced.
test("saving a saved page again keeps the lost image and the broken one in place", { timeout: TEST_TIMEOUT }, async () => {
	const { saved, reopened, resaved } = await captureAndReopen("/both", { reopenArgs: ["--remove-hidden-elements=false"], resave: true });
	assert.equal(getOffset(saved, "page"), "115", "the fixture did not lay out the two images");
	assert.equal(getOffset(reopened, "saved"), "115", "the first save moved the text next to the images");
	assert.equal(getOffset(resaved, "resaved"), "115", "the second save moved the text next to the images");
	assert.match(reopened, /<img id="?broken"?[^>]*data-sf-broken/, "the broken image lost its mark in the second save");
	assert.doesNotMatch(reopened, /<img id="?lost"?[^>]*data-sf-broken/, "the lost image is marked as broken in the second save");
	assert.match(reopened, PLACEHOLDER_PATTERN, "the lost image lost its placeholder in the second save");
});

// the offset a browser script wrote on the text, under a name of its own for each pass: the
// reopened page carries both, and one attribute would let a script that did not run pass for a
// script that measured the same value
function getOffset(html, name) {
	const match = html.match(new RegExp("data-" + name + "-offset=\"?(-?[0-9.]+)"));
	return match && match[1];
}

// `reopened` is the saved page saved again, which is how what a browser displays of it is read;
// with `resave`, that second page is opened and saved in turn, to read what it displays
async function captureAndReopen(pathname, { reopenArgs = [], emptyNotFound = false, resave = false } = {}) {
	let imageRequests = 0;
	const server = createServer((request, response) => {
		const requestPathname = new URL(request.url, "http://localhost").pathname;
		if (PAGES[requestPathname]) {
			response.writeHead(200, { "content-type": "text/html", "cache-control": "no-store" }).end(PAGES[requestPathname]);
		} else if (requestPathname == "/always.png") {
			response.writeHead(200, { "content-type": "image/png", "cache-control": "no-store" }).end(RED_DOT);
		} else if (requestPathname == "/once.png" && !imageRequests++) {
			// served to the page and to nobody after it: `no-store` keeps the browser from
			// answering the request of the capture from its cache
			response.writeHead(200, { "content-type": "image/png", "cache-control": "no-store" }).end(RED_DOT);
		} else if (emptyNotFound) {
			response.writeHead(404).end();
		} else {
			// with an HTML body, as most servers answer; the answer without body has a test of
			// its own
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
		let resaved;
		if (resave) {
			const resavedPath = join(directory, "resaved.html");
			await runCli([pathToFileURL(reopenedPath).href, resavedPath, "--browser-script", await writeProbe(directory, "resaved")]);
			resaved = await readFile(resavedPath, "utf-8");
		}
		return { saved: await readFile(savedPath, "utf-8"), reopened: await readFile(reopenedPath, "utf-8"), resaved };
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
