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

// Chromium reports "networkIdle", the default of --browser-wait-until, for the document of the
// page alone: a frame of another site is rendered in another process and is not waited for. The
// capture started about a second after the page was parsed, and a frame stops loading when it is
// asked for its content: a frame whose script ran for 4 seconds was saved cut at that script, and
// one that took 6 seconds was missing from the saved page, with the default options (Chrome 159).
// It was found through the alert test of javascript-dialogs.test.js, which failed once on a slow
// CI runner with its frame cut at the alert. The "load" event is now waited for as well.
//
// The script below keeps the frame busy for longer than the second the browser takes to report
// "networkIdle": with the delays of the tests, the frame was cut from 1000 ms on.

const execFileAsync = promisify(execFile);
const BLOCKING_TIME = 2000;
const FRAME_MARKER = "AFTER_THE_SLOW_SCRIPT";

test("a frame of another site that is still running a script is saved whole", { timeout: 120000 }, async () => {
	const frameServer = createServer((request, response) => response.writeHead(200, { "content-type": "text/html" }).end(
		"<html><head><title>Frame</title></head><body><script>const start=Date.now();while(Date.now()-start<" + BLOCKING_TIME + ");</script><p>" + FRAME_MARKER + "</p></body></html>"));
	// localhost and 127.0.0.1 are different sites, so the frame is rendered in another process
	await new Promise(resolve => frameServer.listen(0, "127.0.0.1", resolve));
	const frameUrl = "http://127.0.0.1:" + frameServer.address().port + "/frame.html";
	const server = createServer((request, response) => response.writeHead(200, { "content-type": "text/html" }).end(
		"<html><head><title>Page</title></head><body><p>PAGE_TEXT</p><iframe src=\"" + frameUrl + "\"></iframe></body></html>"));
	await new Promise(resolve => server.listen(0, "localhost", resolve));
	const directory = await mkdtemp(join(tmpdir(), "single-file-test-"));
	try {
		const savedPath = join(directory, "saved.html");
		await execFileAsync(process.execPath, ["single-file-node.js", ...fastCaptureArgs, "http://localhost:" + server.address().port + "/", savedPath], { cwd: cliDirectory });
		const content = await readFile(savedPath, "utf8");
		assert.ok(content.includes("PAGE_TEXT"), "control: the page itself was not saved");
		assert.ok(content.includes("srcdoc"), "the frame is missing from the saved page");
		assert.ok(content.includes(FRAME_MARKER), "the frame was saved cut at its script");
	} finally {
		await rm(directory, { recursive: true });
		server.close();
		frameServer.close();
	}
});
