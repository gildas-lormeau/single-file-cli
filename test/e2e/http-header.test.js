/* global URL */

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

test("extra HTTP headers do not make cross-origin resources send a preflight", { timeout: 120000 }, async () => {
	const STYLE = "rgb(11,22,33)";
	const requests = [];
	// a server sharing its resources with any origin but not answering preflights,
	// the shape that loses the resource when the request is preflighted
	const resourceServer = createServer((request, response) => {
		const { pathname } = new URL(request.url, "http://127.0.0.1");
		requests.push({ method: request.method, headers: request.headers });
		if (request.method === "OPTIONS") {
			response.writeHead(403).end();
		} else if (pathname === "/cors.css") {
			response.writeHead(200, { "content-type": "text/css", "access-control-allow-origin": "*" }).end("h2 { color: " + STYLE + "; }");
		} else {
			response.writeHead(404).end();
		}
	});
	await new Promise(resolve => resourceServer.listen(0, "127.0.0.1", resolve));
	const styleUrl = "http://127.0.0.1:" + resourceServer.address().port + "/cors.css";
	const server = createServer((request, response) => {
		response.writeHead(200, { "content-type": "text/html" }).end(
			"<html><head><link rel=\"stylesheet\" href=\"" + styleUrl + "\"></head><body><h2>styled</h2></body></html>");
	});
	await new Promise(resolve => server.listen(0, "localhost", resolve));
	const directory = await mkdtemp(join(tmpdir(), "single-file-test-"));
	try {
		const outputPath = join(directory, "out.html");
		const url = "http://localhost:" + server.address().port + "/top.html";
		await execFileAsync(process.execPath, [
			"single-file-node.js", ...fastCaptureArgs, url, outputPath,
			"--http-header", "x-test-header=yes"
		], { cwd: cliDirectory });
		const content = await readFile(outputPath, "utf8");
		assert.ok(!requests.some(({ method }) => method === "OPTIONS"), "the extra HTTP header made the request send a preflight");
		// a request the browser made carries a destination and a site, which a runtime has no notion
		// of. Node sends sec-fetch-mode on every fetch and the backend lane presents the browser's
		// user agent, so neither of those tells the two apart. It matters here because a preflight
		// failure loses the resource in the browser and the backend fetch then gets it anyway,
		// hiding the regression behind a working save
		const browserRequests = requests.filter(({ headers }) => headers["sec-fetch-dest"] && headers["sec-fetch-site"]);
		assert.equal(browserRequests.length, requests.length, "the backend fetch ran, which hides a preflight failure behind a working save");
		const corsRequest = browserRequests.find(({ headers }) => headers["sec-fetch-mode"] === "cors");
		assert.ok(corsRequest, "the resource was not fetched by the browser");
		assert.equal(corsRequest.headers["x-test-header"], "yes", "the extra HTTP header was not sent");
		assert.ok(content.includes(STYLE), "the cross-origin stylesheet was not inlined");
	} finally {
		await rm(directory, { recursive: true });
		server.close();
		resourceServer.close();
	}
});

// A header of --http-header often carries a token, and without --http-header-origin it goes to
// every host the page loads resources from: a third-party host received an Authorization header
// meant for the site, from the browser and from the fetch made outside it. These tests hold the
// option on the three paths a header takes (the page itself, the resources the browser loads, the
// resources fetched outside the browser because their server does not share them) and on the
// redirection from a listed origin to another host, the way around a test made on the first URL.
// The safelisted header takes another path than the others in Chromium (it is set on the network
// layer unless origins are given), hence the two runs.
[
	{ label: "a header that is not safelisted", name: "x-test-token", value: "secret" },
	{ label: "a safelisted header", name: "accept-language", value: "tlh" }
].forEach(({ label, name, value }) => {
	test("extra HTTP headers are sent to the listed origins only: " + label, { timeout: 120000 }, async () => {
		const requests = [];
		// no access-control-allow-origin: the browser requests the resource for the image, the
		// page cannot read it and it is fetched again outside the browser
		const createResourceServer = (host, redirectUrl) => {
			const resourceServer = createServer((request, response) => {
				const { pathname } = new URL(request.url, "http://127.0.0.1");
				requests.push({ host, pathname, header: request.headers[name], browser: request.headers["sec-fetch-dest"] !== undefined });
				if (pathname === "/redirect.bin" && redirectUrl) {
					response.writeHead(302, { location: redirectUrl() }).end();
				} else {
					response.writeHead(200, { "content-type": "application/octet-stream" }).end("resource");
				}
			});
			return new Promise(resolve => resourceServer.listen(0, "127.0.0.1", () => resolve(resourceServer)));
		};
		const otherServer = await createResourceServer("other");
		const otherOrigin = "http://127.0.0.1:" + otherServer.address().port;
		const listedServer = await createResourceServer("listed", () => otherOrigin + "/redirected.bin");
		const listedOrigin = "http://127.0.0.1:" + listedServer.address().port;
		const server = createServer((request, response) => {
			requests.push({ host: "page", pathname: request.url, header: request.headers[name], browser: true });
			response.writeHead(200, { "content-type": "text/html" }).end(
				"<html><body><img src=\"" + listedOrigin + "/direct.bin\"><img src=\"" + listedOrigin + "/redirect.bin\"><img src=\"" + otherOrigin + "/direct.bin\"><p>page</p></body></html>");
		});
		await new Promise(resolve => server.listen(0, "localhost", resolve));
		const pageOrigin = "http://localhost:" + server.address().port;
		const directory = await mkdtemp(join(tmpdir(), "single-file-test-"));
		try {
			await execFileAsync(process.execPath, [
				"single-file-node.js", ...fastCaptureArgs, pageOrigin + "/top.html", join(directory, "out.html"),
				"--http-header", name + "=" + value,
				"--http-header-origin", pageOrigin,
				"--http-header-origin", listedOrigin
			], { cwd: cliDirectory });
			const find = (host, pathname, browser) => requests.filter(request => request.host === host && request.pathname === pathname && request.browser === browser);
			// every request counted below was made: an origin that received nothing would pass too
			[["listed", "/direct.bin"], ["listed", "/redirect.bin"], ["other", "/direct.bin"], ["other", "/redirected.bin"]].forEach(([host, pathname]) => {
				assert.ok(find(host, pathname, true).length, "the browser did not request " + host + pathname);
				assert.ok(find(host, pathname, false).length, "no request made outside the browser for " + host + pathname);
			});
			assert.equal(find("page", "/top.html", true)[0].header, value, "the page did not receive the header");
			const listedRequests = requests.filter(({ host }) => host === "listed");
			assert.deepEqual(listedRequests.filter(({ header }) => header !== value), [], "a request to the listed origin went without the header");
			const otherRequests = requests.filter(({ host }) => host === "other");
			assert.deepEqual(otherRequests.filter(({ header }) => header === value), [], "an origin that is not listed received the header");
		} finally {
			await rm(directory, { recursive: true });
			server.close();
			listedServer.close();
			otherServer.close();
		}
	});
});

test("--http-header-origin requires --http-header", { timeout: 120000 }, async () => {
	await assert.rejects(
		execFileAsync(process.execPath, ["single-file-node.js", ...fastCaptureArgs, "http://localhost/", "--http-header-origin", "http://localhost"], { cwd: cliDirectory }),
		error => error.stderr.includes("--http-header-origin requires --http-header"));
});
