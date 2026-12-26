/* global fetch, URL */

import { test } from "node:test";
import assert from "node:assert/strict";
import { createServer } from "node:http";
import { execFile } from "node:child_process";
import { promisify } from "node:util";
import { mkdtemp, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import process from "node:process";
import { cliDirectory, fastCaptureArgs, firefox, importLibModule } from "../target.js";

const execFileAsync = promisify(execFile);

// --browser-server had no test at all, and the only form that worked with Chromium was the HTTP
// address of the debugging port. The URL a browser prints at startup and returns in json/version is
// the WebSocket of its browser target, and passing that one ended in "fetch failed"
// (single-file-cli#219). Both forms are saved here through the same running browser.
test("--browser-server takes the HTTP address of the debugging port and its WebSocket URL", {
	timeout: 120000,
	skip: firefox && "the browser is launched through lib/chromium.js, and the Firefox client already converted the URL"
}, async () => {
	const HEADING = "page saved through a running browser";
	const server = createServer((request, response) => {
		response.writeHead(200, { "content-type": "text/html" }).end("<html><body><h1>" + HEADING + "</h1></body></html>");
	});
	await new Promise(resolve => server.listen(0, "127.0.0.1", resolve));
	const directory = await mkdtemp(join(tmpdir(), "single-file-test-"));
	const { launchChromium, closeChromium } = await importLibModule("chromium.js");
	try {
		const apiUrl = await launchChromium({ headless: true });
		const { webSocketDebuggerUrl } = await (await fetch(new URL("json/version", apiUrl))).json();
		assert.match(webSocketDebuggerUrl, /^ws:\/\/[^/]+\/devtools\/browser\//, "the browser did not return the URL of its browser target");
		const url = "http://localhost:" + server.address().port + "/";
		for (const [name, browserServer] of [["http", apiUrl], ["ws", webSocketDebuggerUrl]]) {
			const outputPath = join(directory, name + ".html");
			await execFileAsync(process.execPath, [
				"single-file-node.js", ...fastCaptureArgs, url, outputPath,
				"--browser-server", browserServer
			], { cwd: cliDirectory });
			assert.ok((await readFile(outputPath, "utf8")).includes(HEADING), "the page was not saved with the " + name + " URL");
		}
		// the browser belongs to this test, not to the tool: it must still answer after two captures
		assert.ok((await fetch(new URL("json/version", apiUrl))).ok, "the tool closed a browser it did not launch");
	} finally {
		await closeChromium();
		await rm(directory, { recursive: true, force: true });
		await new Promise(resolve => server.close(resolve));
	}
});
