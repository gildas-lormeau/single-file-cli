// An SVG file referenced by a <use> whose shapes take their colours from custom properties of the
// page, as the logo of lit.dev does: fill="var(--lit-logo-text-color, black)". The file is fetched
// and inlined after the removal of unused styles, which found no reader for these properties and
// removed their declarations: the saved page drew the file with its fallback colours.
//
// The page is saved with the same reference in a shadow root, where the browser resolves the
// properties through the host. A custom property nothing reads is still removed.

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
const PAGE = `<html><head><title>external sprite custom properties</title>
<style>:root { --in-sprite: green; --in-shadow-sprite: green; --unread: green }</style>
</head><body>
<svg width="40" height="40"><use href="sprite.svg#s"/></svg>
<div id="host"></div>
<script>document.getElementById("host").attachShadow({ mode: "open" }).innerHTML = '<svg width="40" height="40"><use href="shadow-sprite.svg#s"/></svg>';</script>
</body></html>`;
const SPRITES = {
	"/sprite.svg": getSprite("--in-sprite"),
	"/shadow-sprite.svg": getSprite("--in-shadow-sprite")
};

let capturePromise;

test("the files are inlined with their var()", { timeout: TEST_TIMEOUT }, async () => {
	const content = await getCaptureResult();
	assert.ok(content.includes("var(--in-sprite, red)") && content.includes("var(--in-shadow-sprite, red)"), "a file was not inlined");
});

test("a custom property read by an inlined file is kept", { timeout: TEST_TIMEOUT }, async () => {
	const content = await getCaptureResult();
	assert.match(getStyles(content), /--in-sprite:\s*green/, "the declaration was removed: " + getStyles(content));
});

test("a custom property read by a file inlined in a shadow root is kept", { timeout: TEST_TIMEOUT }, async () => {
	const content = await getCaptureResult();
	assert.match(getStyles(content), /--in-shadow-sprite:\s*green/, "the declaration was removed: " + getStyles(content));
});

test("a custom property nothing reads is removed", { timeout: TEST_TIMEOUT }, async () => {
	const content = await getCaptureResult();
	assert.ok(!getStyles(content).includes("--unread"), "the unused declaration was kept: " + getStyles(content));
});

function getSprite(propertyName) {
	return "<svg xmlns=\"http://www.w3.org/2000/svg\"><symbol id=\"s\" viewBox=\"0 0 40 40\"><rect width=\"40\" height=\"40\" fill=\"var(" + propertyName + ", red)\"/></symbol></svg>";
}

function getStyles(content) {
	return (content.match(/<style[^>]*>.*?<\/style>/gs) || []).join("\n");
}

function getCaptureResult() {
	capturePromise = capturePromise || savePage();
	return capturePromise;
}

async function savePage() {
	const server = createServer((request, response) => {
		const sprite = SPRITES[request.url];
		response.writeHead(200, { "content-type": sprite ? "image/svg+xml" : "text/html" }).end(sprite || PAGE);
	});
	await new Promise(resolve => server.listen(0, "localhost", resolve));
	const directory = await mkdtemp(join(tmpdir(), "single-file-test-"));
	try {
		const outputPath = join(directory, "out.html");
		await execFileAsync(process.execPath, [
			"single-file-node.js", ...fastCaptureArgs, "http://localhost:" + server.address().port + "/", outputPath
		], { cwd: cliDirectory });
		return await readFile(outputPath, "utf8");
	} finally {
		await rm(directory, { recursive: true, force: true });
		server.close();
	}
}
