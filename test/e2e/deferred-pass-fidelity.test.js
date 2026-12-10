// What only a browser shows about the deferred content pass, the link of a blocked video and the
// grouped duplicate images (measured in Chrome 158, Firefox 161 and Safari, 2026-12-10).
//
// - The pass marked any element whose "src" attribute changed, not only images: a <div> or a custom
//   element was saved with data-single-file-lazy-loaded-src="undefined".
// - While it runs, the pass replaces Element.prototype.getBoundingClientRect. A page keeping a
//   reference to the replacement got a TypeError from it once the pass had ended.
// - With "keep the zoom level", the inline transform and min-height the page gave to its root
//   element were kept in "-sf-*" properties, which browsers do not store, and were lost.
// - The link of a blocked video is placed from an offset measured in the page. A container that
//   aligns its items moved the link away from the video (76 px with "flex-end").
// - A grouped duplicate image was drawn as a background of its element: it was not printed with
//   the default settings and lost its own background colour in its padding, and an image with a
//   shadow could not be grouped. It is now given as the content of the element, which stays a
//   replaced image.
// - In a page that fits the window, the pass runs when a large element can be scrolled. One pixel
//   of overflow counted, which a rounded size is enough to give: the pass ran for nothing (a save
//   of 6.7 s instead of 4.6 s).
//
// The rects are measured by saving the saved page again with a script that writes them in the page.
// What the markup looks like is tested in single-file-core (video-links.js, zoom-level-reset.js,
// grouped-image-markup.js).

import { test } from "node:test";
import assert from "node:assert/strict";
import { createServer } from "node:http";
import { execFile } from "node:child_process";
import { promisify } from "node:util";
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import process from "node:process";
import { Buffer } from "node:buffer";
import { cliDirectory, fastCaptureArgs } from "../target.js";

const execFileAsync = promisify(execFile);
const TEST_TIMEOUT = 120000;
// 4 by 2 pixels, half red and half blue
const IMAGE = Buffer.from("iVBORw0KGgoAAAANSUhEUgAAAAQAAAACCAIAAADwyuo0AAAAE0lEQVR42mP4z8AARGDiPwMyBwBnsgf595JWggAAAABJRU5ErkJggg==", "base64");
// The first resize event is dispatched while the page is zoomed out and the function replaced,
// the second one when the pass has ended and put the native function back.
const DEFERRED_PAGE = `<html style="transform:rotate(2deg);min-height:5px"><head><title>deferred</title></head><body>
<div id="marked">div</div><x-el id="custom">custom</x-el><div style="height:3000px">tall</div>
<script>
const nativeFunction = Element.prototype.getBoundingClientRect;
let keptFunction, resizeCount = 0;
addEventListener("resize", () => {
	resizeCount++;
	if (resizeCount == 1) {
		document.getElementById("marked").setAttribute("src", "a.png");
		document.getElementById("custom").setAttribute("src", "b");
	}
	if (!keptFunction && Element.prototype.getBoundingClientRect != nativeFunction) {
		keptFunction = Element.prototype.getBoundingClientRect;
	} else if (keptFunction && Element.prototype.getBoundingClientRect == nativeFunction && !document.body.dataset.kept) {
		try {
			keptFunction.call(document.body);
			document.body.dataset.kept = "works";
		} catch (error) {
			document.body.dataset.kept = "throws";
		}
	}
});
</script>
</body></html>`;
const MEDIA_PAGE = `<html><head><title>media</title><style>body{margin:0}</style></head><body>
<div style="display:flex;justify-content:flex-end;align-items:center;width:400px;height:300px"><video src="/video.webm" style="width:100px;height:100px;display:block"></video></div>
<img id="cover" src="/image.png" style="width:100px;height:60px;object-fit:cover"><img id="padded" src="/image.png" width="40" height="20" style="background:lime;padding:6px"><img id="shadowed" src="/image.png" width="40" height="20" style="box-shadow:inset 0 0 0 2px red">
</body></html>`;
const MEASURE_SCRIPT = `addEventListener("load", () => {
	const videoElement = document.querySelector("video");
	const linkElement = Array.from(document.querySelectorAll("a")).find(element => element.href.endsWith("/video.webm"));
	if (videoElement && linkElement) {
		const videoRect = videoElement.getBoundingClientRect();
		const linkRect = linkElement.getBoundingClientRect();
		document.documentElement.dataset.link = Math.round(linkRect.left - videoRect.left) + "," + Math.round(linkRect.top - videoRect.top);
	}
	document.querySelectorAll("img[id]").forEach(element => {
		const rect = element.getBoundingClientRect();
		const style = getComputedStyle(element);
		element.dataset.measured = [Math.round(rect.width), Math.round(rect.height), style.backgroundColor, style.backgroundClip].join(" ");
	});
});`;
const getScrollerPage = overflow => `<html><head><title>scroller</title><style>body{margin:0}</style></head><body>
<div style="height:400px;width:600px;overflow:auto"><div style="height:${400 + overflow}px">content</div></div>
<script>addEventListener("resize", () => document.body.dataset.pass = "ran");</script>
</body></html>`;
const PAGES = { "/deferred": DEFERRED_PAGE, "/media": MEDIA_PAGE, "/scroller-1": getScrollerPage(1), "/scroller-300": getScrollerPage(300) };

let deferredPromise, keepZoomPromise, mediaPromise;

test("only images are marked when their src changes during the pass", { timeout: TEST_TIMEOUT }, async () => {
	const content = await getDeferredCapture();
	assert.match(content, /<div id="?marked"? src="?a\.png"?>/);
	assert.ok(!content.includes("lazy-loaded-src"), "an element is saved with the marker of the pass");
});

test("a kept reference to the replaced getBoundingClientRect works after the pass", { timeout: TEST_TIMEOUT }, async () => {
	const content = await getDeferredCapture();
	assert.match(content, /data-kept="?works/);
});

test("the root element keeps its inline styles by default", { timeout: TEST_TIMEOUT }, async () => {
	const content = await getDeferredCapture();
	assertRootStyle(content);
});

test("the root element keeps its inline styles with the zoom level kept", { timeout: TEST_TIMEOUT }, async () => {
	keepZoomPromise = keepZoomPromise || savePages("/deferred", ["--load-deferred-content-keep-zoom-level=true"]);
	const [content] = await keepZoomPromise;
	assertRootStyle(content);
	assert.ok(!content.includes("scale3d"), "the page is saved zoomed out");
	assert.ok(!content.includes("--sf-"), "the backups are saved");
});

test("the link of a blocked video is on the video in an aligning container", { timeout: TEST_TIMEOUT }, async () => {
	const [, secondContent] = await getMediaCaptures();
	assert.match(secondContent, /data-link="?8,8"?/);
});

test("a grouped image is the content of its element, not a background", { timeout: TEST_TIMEOUT }, async () => {
	const [content] = await getMediaCaptures();
	assert.equal(content.split("content:var(--sf-img-").length - 1, 3, "the three images are not grouped");
	assert.ok(!content.includes("background-image:var("), "a grouped image is drawn as a background");
});

test("a grouped image keeps its box and its own background", { timeout: TEST_TIMEOUT }, async () => {
	const [, secondContent] = await getMediaCaptures();
	// the placeholder in "src" holds ">" characters: the first measure after an id is its own
	assert.match(secondContent, /id="?cover"?[^]*?data-measured="100 60 /);
	assert.match(secondContent, /id="?padded"?[^]*?data-measured="52 32 rgb\(0, 255, 0\) border-box"/);
});

test("a saved page with grouped images is saved again with the same grouping", { timeout: TEST_TIMEOUT }, async () => {
	const [, secondContent] = await getMediaCaptures();
	assert.equal(secondContent.split("content:var(--sf-img-").length - 1, 3, "the grouping is lost");
	assert.equal(secondContent.split(IMAGE.toString("base64")).length - 1, 1, "the picture is not stored once");
});

test("one pixel of overflow in a page that fits the window does not start the pass", { timeout: TEST_TIMEOUT }, async () => {
	const [content] = await savePages("/scroller-1", []);
	assert.ok(content.includes("content"), "the page is not saved");
	assert.ok(!content.includes("data-pass"), "the pass ran");
});

test("a scrollable element in a page that fits the window starts the pass", { timeout: TEST_TIMEOUT }, async () => {
	const [content] = await savePages("/scroller-300", []);
	assert.match(content, /data-pass="?ran/);
});

function getDeferredCapture() {
	deferredPromise = deferredPromise || savePages("/deferred", []);
	return deferredPromise.then(([content]) => content);
}

function getMediaCaptures() {
	mediaPromise = mediaPromise || savePages("/media", ["--group-duplicate-images=true"], true);
	return mediaPromise;
}

function assertRootStyle(content) {
	const match = content.match(/<html[^>]*?style="?([^">]*)/);
	const style = match ? match[1] : "";
	assert.match(style, /transform:\s*rotate\(2deg\)/);
	assert.match(style, /min-height:\s*5px/);
}

async function savePages(path, args, saveAgain) {
	let savedContent;
	const server = createServer((request, response) => {
		if (PAGES[request.url]) {
			response.writeHead(200, { "content-type": "text/html" }).end(PAGES[request.url]);
		} else if (request.url == "/image.png") {
			response.writeHead(200, { "content-type": "image/png" }).end(IMAGE);
		} else if (request.url == "/saved") {
			response.writeHead(200, { "content-type": "text/html" }).end(savedContent);
		} else {
			response.writeHead(404).end();
		}
	});
	await new Promise(resolve => server.listen(0, "localhost", resolve));
	const directory = await mkdtemp(join(tmpdir(), "single-file-test-"));
	const origin = "http://localhost:" + server.address().port;
	try {
		const outputPath = join(directory, "out.html");
		await execFileAsync(process.execPath, ["single-file-node.js", ...fastCaptureArgs, ...args, origin + path, outputPath], { cwd: cliDirectory });
		savedContent = await readFile(outputPath, "utf8");
		const contents = [savedContent];
		if (saveAgain) {
			const scriptPath = join(directory, "measure.js");
			const secondOutputPath = join(directory, "out-2.html");
			await writeFile(scriptPath, MEASURE_SCRIPT);
			await execFileAsync(process.execPath, ["single-file-node.js", ...fastCaptureArgs, ...args, "--browser-script=" + scriptPath, origin + "/saved", secondOutputPath], { cwd: cliDirectory });
			contents.push(await readFile(secondOutputPath, "utf8"));
		}
		return contents;
	} finally {
		await rm(directory, { recursive: true, force: true });
		server.close();
	}
}
