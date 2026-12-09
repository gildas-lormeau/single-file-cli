/* global setTimeout, clearTimeout */

// Every capture starts the browser on a new profile, and a new profile fetches the data of the
// browser itself: media plugins, remote settings, tracking-protection lists and so on. With Firefox
// that was 26 MB in the first 30 seconds of an idle start, for each saved page. The launch now
// switches these downloads off.
//
// The browser is given a proxy that records what it is asked for and answers nothing. The page is
// served on a loopback address, which the browser reaches without the proxy, so every request the
// proxy sees is one the browser makes for itself. The page takes a few seconds to load, the time a
// browser needs to start these requests.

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
const IMAGE_DELAY = 5000;
const PAGE = "<html><head><title>own requests</title></head><body><p>page text</p><img src=\"/slow.png\"></body></html>";

test("the browser makes no request of its own during a capture", { timeout: TEST_TIMEOUT }, async () => {
	const proxyRequests = [];
	const proxy = createServer((request, response) => {
		proxyRequests.push(request.url);
		response.writeHead(502).end();
	});
	proxy.on("connect", (request, socket) => {
		proxyRequests.push(request.url);
		socket.on("error", () => { });
		socket.end("HTTP/1.1 502 Bad Gateway\r\n\r\n");
	});
	await new Promise(resolve => proxy.listen(0, "127.0.0.1", resolve));
	let imageTimeout;
	const server = createServer((request, response) => {
		if (request.url == "/slow.png") {
			// the load event of the page waits for this image
			imageTimeout = setTimeout(() => response.writeHead(404).end(), IMAGE_DELAY);
		} else {
			response.writeHead(200, { "content-type": "text/html" }).end(PAGE);
		}
	});
	await new Promise(resolve => server.listen(0, "localhost", resolve));
	const directory = await mkdtemp(join(tmpdir(), "single-file-test-"));
	try {
		const outputPath = join(directory, "out.html");
		await execFileAsync(process.execPath, [
			"single-file-node.js", ...fastCaptureArgs, "http://localhost:" + server.address().port + "/", outputPath,
			"--http-proxy-server", "127.0.0.1:" + proxy.address().port
		], { cwd: cliDirectory });
		assert.match(await readFile(outputPath, "utf8"), /page text/);
		assert.deepEqual(proxyRequests, [], "the browser asked for data of its own");
	} finally {
		clearTimeout(imageTimeout);
		server.close();
		server.closeAllConnections();
		proxy.close();
		proxy.closeAllConnections();
		await rm(directory, { recursive: true, force: true });
	}
});
