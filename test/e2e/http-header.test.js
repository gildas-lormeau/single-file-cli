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
			"--http-header", "x-test-header=yes",
			// the stylesheet is on another origin than the page, which no longer gets the header
			// unless it is listed
			"--http-header-origin", new URL(styleUrl).origin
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

// Without --http-header-origin the headers used to go to every host. They now go to the origin of
// the page only, and "*" asks for every host again. When the page is redirected, the headers
// follow it to the same host with or without "www." and from http to https, the way a site sends
// to its canonical address, and to no other host: a site that redirects to a login provider would
// hand it the token otherwise. The page below is reached through a redirection from another host
// and loads one resource from each of three origins: the one the capture was started on, its
// own, and a third one. Each resource is requested by the browser and again outside it, as above.
[
	{ label: "a header that is not safelisted", name: "x-test-token", value: "secret" },
	{ label: "a safelisted header", name: "accept-language", value: "tlh" }
].forEach(({ label, name, value }) => {
	const run = async (args, check) => {
		const requests = [];
		const createTestServer = (host, hostname, getPage) => {
			const testServer = createServer((request, response) => {
				const { pathname } = new URL(request.url, "http://localhost");
				requests.push({ host, pathname, header: request.headers[name], browser: request.headers["sec-fetch-dest"] !== undefined });
				if (pathname === "/start") {
					response.writeHead(302, { location: getPage() }).end();
				} else if (pathname === "/top.html") {
					response.writeHead(200, { "content-type": "text/html" }).end(getPage());
				} else {
					response.writeHead(200, { "content-type": "application/octet-stream" }).end("resource");
				}
			});
			return new Promise(resolve => testServer.listen(0, hostname, () => resolve(testServer)));
		};
		const otherServer = await createTestServer("other", "127.0.0.1");
		const otherOrigin = "http://127.0.0.1:" + otherServer.address().port;
		let startOrigin;
		const pageServer = await createTestServer("page", "localhost", () =>
			"<html><body><img src=\"/direct.bin\"><img src=\"" + startOrigin + "/direct.bin\"><img src=\"" + otherOrigin + "/direct.bin\"><p>page</p></body></html>");
		const pageOrigin = "http://localhost:" + pageServer.address().port;
		const startServer = await createTestServer("start", "127.0.0.1", () => pageOrigin + "/top.html");
		startOrigin = "http://127.0.0.1:" + startServer.address().port;
		const directory = await mkdtemp(join(tmpdir(), "single-file-test-"));
		try {
			await execFileAsync(process.execPath, [
				"single-file-node.js", ...fastCaptureArgs, startOrigin + "/start", join(directory, "out.html"),
				"--http-header", name + "=" + value, ...args
			], { cwd: cliDirectory });
			// every request counted below was made: an origin that received nothing would pass too
			assert.equal(requests.filter(({ host, pathname }) => host === "start" && pathname === "/start").length, 1, "the capture did not start on the redirection");
			assert.equal(requests.filter(({ host, pathname }) => host === "page" && pathname === "/top.html").length, 1, "the page was not reached");
			["start", "other"].forEach(host => {
				assert.ok(requests.some(request => request.host === host && request.pathname === "/direct.bin" && request.browser), "the browser did not request the resource of " + host);
				assert.ok(requests.some(request => request.host === host && request.pathname === "/direct.bin" && !request.browser), "no request made outside the browser for the resource of " + host);
			});
			check(host => requests.filter(request => request.host === host));
		} finally {
			await rm(directory, { recursive: true });
			startServer.close();
			pageServer.close();
			otherServer.close();
		}
	};

	test("extra HTTP headers are sent to the origin of the page only by default: " + label, { timeout: 120000 }, async () => {
		await run([], getRequests => {
			assert.deepEqual(getRequests("start").filter(({ header }) => header !== value), [], "a request to the origin the capture started on went without the header");
			assert.deepEqual(getRequests("page").filter(({ header }) => header === value), [], "the host the page was redirected to received the header");
			assert.deepEqual(getRequests("other").filter(({ header }) => header === value), [], "another origin received the header");
		});
	});

	// one server answers for both names, on the same port: the browsers resolve every name under
	// "localhost" to the machine itself. The requests made outside the browser are not counted,
	// whether the runtime resolves "www.localhost" depends on the system
	test("extra HTTP headers follow a redirection of the page to its www. host: " + label, { timeout: 120000 }, async () => {
		const requests = [];
		const otherServer = createServer((request, response) => {
			requests.push({ host: "other", header: request.headers[name] });
			response.writeHead(200, { "content-type": "application/octet-stream" }).end("resource");
		});
		await new Promise(resolve => otherServer.listen(0, "127.0.0.1", resolve));
		const otherOrigin = "http://127.0.0.1:" + otherServer.address().port;
		const server = createServer((request, response) => {
			const { pathname } = new URL(request.url, "http://localhost");
			const canonical = request.headers.host.startsWith("www.");
			requests.push({ host: canonical ? "www" : "bare", pathname, header: request.headers[name] });
			if (!canonical && pathname === "/start") {
				response.writeHead(302, { location: "http://www." + request.headers.host + "/top.html" }).end();
			} else if (pathname === "/top.html") {
				response.writeHead(200, { "content-type": "text/html" }).end(
					"<html><body><img src=\"/direct.bin\"><img src=\"" + otherOrigin + "/direct.bin\"><p>page</p></body></html>");
			} else {
				response.writeHead(200, { "content-type": "application/octet-stream" }).end("resource");
			}
		});
		await new Promise(resolve => server.listen(0, "localhost", resolve));
		const directory = await mkdtemp(join(tmpdir(), "single-file-test-"));
		try {
			await execFileAsync(process.execPath, [
				"single-file-node.js", ...fastCaptureArgs, "http://localhost:" + server.address().port + "/start", join(directory, "out.html"),
				"--http-header", name + "=" + value
			], { cwd: cliDirectory });
			const find = (host, pathname) => requests.filter(request => request.host === host && (!pathname || request.pathname === pathname));
			assert.equal(find("bare", "/start").length, 1, "the capture did not start on the redirection");
			assert.ok(find("www", "/top.html").length, "the page was not reached on its www. host");
			assert.ok(find("www", "/direct.bin").length, "the resource of the page was not requested");
			assert.ok(find("other").length, "the resource of the other origin was not requested");
			assert.equal(find("bare", "/start")[0].header, value, "the first request of the page went without the header");
			assert.deepEqual(find("www").filter(({ header }) => header !== value), [], "a request to the www. host went without the header");
			assert.deepEqual(find("other").filter(({ header }) => header === value), [], "another origin received the header");
		} finally {
			await rm(directory, { recursive: true });
			server.close();
			otherServer.close();
		}
	});

	test("--http-header-origin=* sends the extra HTTP headers to every host: " + label, { timeout: 120000 }, async () => {
		await run(["--http-header-origin", "*"], getRequests => {
			["start", "page", "other"].forEach(host =>
				assert.deepEqual(getRequests(host).filter(({ header }) => header !== value), [], "a request to " + host + " went without the header"));
		});
	});
});

test("--http-header-origin requires --http-header", { timeout: 120000 }, async () => {
	await assert.rejects(
		execFileAsync(process.execPath, ["single-file-node.js", ...fastCaptureArgs, "http://localhost/", "--http-header-origin", "http://localhost"], { cwd: cliDirectory }),
		error => error.stderr.includes("--http-header-origin requires --http-header"));
});
