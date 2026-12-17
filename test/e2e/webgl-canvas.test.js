/* global URL, Buffer */

// A WebGL canvas hands its drawing to the compositor at the end of each frame and is left empty,
// unless its context was created with preserveDrawingBuffer. The capture reads the canvases outside
// of a frame, so it stored a transparent image for each of them: measured on stripe.com, whose five
// animated pictures were all saved blank, and on a three.js example, the WebGL Aquarium, a MapLibre
// map and earth.nullschool.net. --browser-preserve-drawing-buffer, on by default, creates the
// contexts with the attribute.
//
// The page below paints each canvas green on every frame, the way an animated page does. The frame
// is served from another site (127.0.0.1 against localhost): it is another process in Chromium,
// which gets the scripts through another path. The 2D canvas is the control, it was always saved.
// The option can be turned off because a page that never clears its canvas counts on the browser
// doing it, and is drawn with trails when the drawing is kept: the second test checks that turning
// it off gives the page its contexts as it asked for them.

import { test } from "node:test";
import assert from "node:assert/strict";
import { createServer } from "node:http";
import { execFile } from "node:child_process";
import { promisify } from "node:util";
import { mkdtemp, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import process from "node:process";
import { cliDirectory, fastCaptureArgs, firefox } from "../target.js";
import { decodeImage } from "../png.js";

const execFileAsync = promisify(execFile);
const TEST_TIMEOUT = 180000;
const CANVAS_SIZE = 64;
const GREEN = [0, 255, 0, 255];
const TRANSPARENT = [0, 0, 0, 0];
// Chrome 159 gives a page no WebGL context on a machine without a GPU unless software WebGL is
// asked for: getContext returned null, the script of the page stopped there and every canvas was
// saved blank, the 2D one included. Seen on the CI when its image went from Chrome 158 to 159
// (2026-12-17), and with --disable-gpu on a Mac. The switch is named "unsafe" for pages that are
// not trusted, which is why the tool does not pass it itself; the page of this test is ours.
const SOFTWARE_WEBGL_ARGS = firefox ? [] : ["--browser-arg=--enable-unsafe-swiftshader"];
const DRAW_SCRIPT = "function draw(id,type){const gl=document.getElementById(id).getContext(type);(function frame(){gl.clearColor(0,1,0,1);gl.clear(gl.COLOR_BUFFER_BIT);requestAnimationFrame(frame);})();}";
const FRAME_PAGE = "<!doctype html><canvas id=\"in-frame\" width=\"" + CANVAS_SIZE + "\" height=\"" + CANVAS_SIZE + "\"></canvas><script>" + DRAW_SCRIPT + "draw(\"in-frame\",\"webgl\");</script>";
const CANVAS_IDS = ["webgl", "experimental-webgl", "webgl2", "2d"];
const WEBGL_CANVAS_IDS = ["webgl", "experimental-webgl", "webgl2", "in-frame"];

test("the WebGL canvases of a page and of a frame of another site are saved with their drawing", { timeout: TEST_TIMEOUT }, async () => {
	const pixels = await capture([]);
	for (const id of [...WEBGL_CANVAS_IDS, "2d"]) {
		assert.deepEqual(pixels[id], GREEN, "the canvas \"" + id + "\" was not saved with its drawing");
	}
});

test("without the option, the WebGL canvases are read empty and the 2D canvas is still saved", { timeout: TEST_TIMEOUT }, async () => {
	const pixels = await capture(["--browser-preserve-drawing-buffer=false"]);
	for (const id of WEBGL_CANVAS_IDS) {
		assert.deepEqual(pixels[id], TRANSPARENT, "the canvas \"" + id + "\" was expected to be read empty");
	}
	assert.deepEqual(pixels["2d"], GREEN, "the 2D canvas was not saved with its drawing");
});

// returns the colour of the centre pixel of the image saved for each canvas
async function capture(args) {
	const server = createServer((request, response) => {
		const { pathname } = new URL(request.url, "http://localhost");
		if (pathname == "/") {
			response.writeHead(200, { "content-type": "text/html", "cache-control": "no-store" }).end(getPage(server.address().port));
		} else if (pathname == "/frame") {
			response.writeHead(200, { "content-type": "text/html", "cache-control": "no-store" }).end(FRAME_PAGE);
		} else {
			response.writeHead(404).end();
		}
	});
	// no host: the page is reached as localhost and its frame as 127.0.0.1
	await new Promise(resolve => server.listen(0, "127.0.0.1", resolve));
	const directory = await mkdtemp(join(tmpdir(), "single-file-test-"));
	try {
		const savedPath = join(directory, "saved.html");
		await execFileAsync(process.execPath, ["single-file-node.js", ...fastCaptureArgs, ...SOFTWARE_WEBGL_ARGS, ...args, "http://localhost:" + server.address().port + "/", savedPath], { cwd: cliDirectory });
		return getCanvasPixels(await readFile(savedPath, "utf-8"));
	} finally {
		await rm(directory, { recursive: true });
		server.close();
	}
}

function getPage(port) {
	return "<!doctype html><html><head><title>canvases</title></head><body>" +
		CANVAS_IDS.map(id => "<canvas id=\"" + id + "\" width=\"" + CANVAS_SIZE + "\" height=\"" + CANVAS_SIZE + "\"></canvas>").join("") +
		"<iframe src=\"http://127.0.0.1:" + port + "/frame\" width=\"100\" height=\"100\"></iframe>" +
		"<script>" + DRAW_SCRIPT + "draw(\"webgl\",\"webgl\");draw(\"experimental-webgl\",\"experimental-webgl\");draw(\"webgl2\",\"webgl2\");" +
		"const context=document.getElementById(\"2d\").getContext(\"2d\");context.fillStyle=\"#00ff00\";context.fillRect(0,0," + CANVAS_SIZE + "," + CANVAS_SIZE + ");</script>" +
		"</body></html>";
}

function getCanvasPixels(html) {
	const pixels = {};
	// the canvas of the frame is in the srcdoc attribute, where the quotes are escaped
	for (const [canvasTag, id] of html.replaceAll("&quot;", "\"").matchAll(/<canvas[^>]*?\bid="?([\w-]+)[^>]*>/g)) {
		const match = canvasTag.match(/data:image\/png;base64,([A-Za-z0-9+/=]+)/);
		if (match) {
			const { width, height, channels, pixels: imagePixels } = decodeImage(Buffer.from(match[1], "base64"));
			const offset = (Math.floor(height / 2) * width + Math.floor(width / 2)) * channels;
			pixels[id] = Array.from(imagePixels.slice(offset, offset + channels));
		}
	}
	return pixels;
}
