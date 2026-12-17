/* global TextDecoder */

import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtemp, writeFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import process from "node:process";
import { path } from "../../lib/deno-polyfill.js";
import { fetch as fetchWithFileSupport, isLocalFileFetchAllowed } from "../../lib/cdp-client-util.js";

// on Windows, a file URL without a drive letter is not a path and is refused
const windows = process.platform == "win32";
const ROOT_URL = windows ? "file:///C:/" : "file:///";
const ROOT_PATH = windows ? "C:\\" : "/";

test("fromFileUrl decodes percent-encoded characters", async () => {
	assert.equal(await path.fromFileUrl(ROOT_URL + "tmp/some%20dir/page.html"), join(ROOT_PATH, "tmp", "some dir", "page.html"));
});

test("fromFileUrl ignores query and fragment", async () => {
	assert.equal(await path.fromFileUrl(ROOT_URL + "tmp/page.html?query=1#fragment"), join(ROOT_PATH, "tmp", "page.html"));
});

test("fetch reads a file URL with a query", async () => {
	const directory = await mkdtemp(join(tmpdir(), "single-file-test-"));
	try {
		const filePath = join(directory, "resource dir");
		await writeFile(filePath, "file content");
		const fileUrl = await path.toFileUrl(filePath);
		const response = await fetchWithFileSupport(fileUrl + "?query=1");
		assert.equal(response.status, 200);
		const content = new TextDecoder().decode(await response.arrayBuffer());
		assert.equal(content, "file content");
	} finally {
		await rm(directory, { recursive: true });
	}
});

test("fetch returns 404 for a missing file URL", async () => {
	const response = await fetchWithFileSupport("file:///nonexistent/path/resource");
	assert.equal(response.status, 404);
});

// test/e2e/local-file-access.test.js holds the captures, this holds the spellings of a file URL a
// test on the start of the string would miss: Deno reads all of them
test("a local file is not read for a page from the web, however the URL is written", () => {
	const pageUrl = "https://example.com/page.html";
	// the URL with a host is a network path on Windows (a UNC path): reading it contacts that host
	["file:///etc/hosts", "FILE:///etc/hosts", "file:/etc/hosts", "file://localhost/etc/hosts", " file:///etc/hosts", "file://host.example/share/file", "file:////host.example/share/file"].forEach(url =>
		assert.equal(isLocalFileFetchAllowed(url, { pageUrl, documentUrl: pageUrl }), false, url));
});

test("a local file is read for a local page only", () => {
	const url = ROOT_URL + "tmp/image.png";
	const pageUrl = ROOT_URL + "tmp/page.html";
	assert.equal(isLocalFileFetchAllowed(url, { pageUrl, documentUrl: pageUrl }), true);
	assert.equal(isLocalFileFetchAllowed(url, { pageUrl, documentUrl: "about:srcdoc" }), true);
	assert.equal(isLocalFileFetchAllowed(url, { pageUrl, documentUrl: "https://example.com/" }), false);
	assert.equal(isLocalFileFetchAllowed(url, { pageUrl, documentUrl: pageUrl, stylesheetURL: "https://example.com/style.css" }), false);
	assert.equal(isLocalFileFetchAllowed(url, { pageUrl: "https://example.com/", documentUrl: "about:srcdoc" }), false);
	assert.equal(isLocalFileFetchAllowed(url, {}), false);
	assert.equal(isLocalFileFetchAllowed("https://example.com/image.png", { pageUrl: "https://example.com/" }), true);
});
