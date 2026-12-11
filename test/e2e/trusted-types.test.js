// A page whose Content Security Policy enforces Trusted Types: `require-trusted-types-for 'script'`
// forbids giving a plain string to DOMParser, innerHTML and the like. SingleFile parses HTML
// strings while it saves, and it runs in the page.
//
// With Chromium, it runs in an isolated world that is given an empty policy, so the page keeps its
// own: the script of the page is still refused. With Firefox, it runs in a sandbox of WebDriver
// BiDi, which the policy of the page applies to and which nothing can exempt: the save failed with
// "Sink type mismatch violation blocked by CSP" (fonts.google.com). Trusted Types are switched off
// in the temporary profile of Firefox, so the script of the page is not refused there either.
//
// A frame of another site is rendered in another process, where the empty policy has to be given
// again: without it the frame never answered, and it was saved empty after a wait of 13 seconds
// (the Followers widget, the navigation bar and the comment form of a Blogger page). The frame of
// the test holds a frame of its own site, which is rendered in that same process.

import { test } from "node:test";
import assert from "node:assert/strict";
import { createServer } from "node:http";
import { execFile } from "node:child_process";
import { promisify } from "node:util";
import { mkdtemp, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import process from "node:process";
import { cliDirectory, firefox, fastCaptureArgs } from "../target.js";

const execFileAsync = promisify(execFile);
const TEST_TIMEOUT = 120000;
const POLICY = "require-trusted-types-for 'script'";
const PAGE = `<html><head><title>trusted types</title></head><body><p>page text</p>
<script>
try {
	new DOMParser().parseFromString("<p>parsed</p>", "text/html");
	document.body.dataset.sink = "allowed";
} catch (error) {
	document.body.dataset.sink = "refused";
}
</script></body></html>`;
const SINK_SCRIPT = PAGE.substring(PAGE.indexOf("<script>"), PAGE.indexOf("</body>"));
const FRAME_PATH = "/frame.html";
const INNER_FRAME_PATH = "/inner-frame.html";
const FRAME_TEXT = "text of the frame of another site";
const INNER_FRAME_TEXT = "text of the frame inside it";

let capturePromise, frameCapturePromise;

test("a page enforcing Trusted Types is saved", { timeout: TEST_TIMEOUT }, async () => {
	const content = await getCaptureResult();
	assert.match(content, /page text/);
});

test("the policy of the page still applies to its own script", { timeout: TEST_TIMEOUT, skip: firefox && "Trusted Types are switched off in the profile of Firefox" }, async () => {
	const content = await getCaptureResult();
	assert.match(content, /data-sink="?refused/, "the script of the page was not refused: the page was not served with its policy, or the policy was lifted for the page");
});

test("a frame of another site enforcing Trusted Types is saved", { timeout: TEST_TIMEOUT }, async () => {
	const content = await getFrameCaptureResult();
	assert.ok(content.includes(FRAME_TEXT), "the frame was saved empty");
	assert.ok(content.includes(INNER_FRAME_TEXT), "the frame inside the frame was saved empty");
});

test("the policy of the frame still applies to its own script", { timeout: TEST_TIMEOUT, skip: firefox && "Trusted Types are switched off in the profile of Firefox" }, async () => {
	const content = await getFrameCaptureResult();
	// the frame is saved in a srcdoc attribute, where the quotes are written as entities
	const sinks = content.match(/data-sink=(?:"|&quot;|&amp;quot;)?(?:refused|allowed)/g) || [];
	assert.equal(sinks.length, 2, "the scripts of the two frames did not run");
	assert.ok(sinks.every(sink => sink.endsWith("refused")), "the script of a frame was not refused: the frame was not served with its policy, or the policy was lifted for the frame");
});

function getFrameCaptureResult() {
	frameCapturePromise = frameCapturePromise || savePageWithFrame();
	return frameCapturePromise;
}

// localhost and 127.0.0.1 are different sites, so the frame is rendered in another process
async function savePageWithFrame() {
	const frameServer = createServer((request, response) => {
		const content = request.url == INNER_FRAME_PATH ?
			"<html><body><p>" + INNER_FRAME_TEXT + "</p>" + SINK_SCRIPT + "</body></html>" :
			"<html><body><p>" + FRAME_TEXT + "</p><iframe src=\"" + INNER_FRAME_PATH + "\"></iframe>" + SINK_SCRIPT + "</body></html>";
		response.writeHead(200, { "content-type": "text/html", "content-security-policy": POLICY }).end(content);
	});
	await new Promise(resolve => frameServer.listen(0, "127.0.0.1", resolve));
	const frameUrl = "http://127.0.0.1:" + frameServer.address().port + FRAME_PATH;
	const server = createServer((request, response) =>
		response.writeHead(200, { "content-type": "text/html" }).end("<html><body><p>page text</p><iframe src=\"" + frameUrl + "\"></iframe></body></html>"));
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
		frameServer.close();
	}
}

function getCaptureResult() {
	capturePromise = capturePromise || savePage();
	return capturePromise;
}

async function savePage() {
	const server = createServer((request, response) =>
		response.writeHead(200, { "content-type": "text/html", "content-security-policy": POLICY }).end(PAGE));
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
