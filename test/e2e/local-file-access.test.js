import { test } from "node:test";
import assert from "node:assert/strict";
import { createServer } from "node:http";
import { execFile } from "node:child_process";
import { promisify } from "node:util";
import { mkdtemp, readFile, writeFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { pathToFileURL } from "node:url";
import { Buffer } from "node:buffer";
import process from "node:process";
import { cliDirectory, fastCaptureArgs } from "../target.js";

// The resources a page cannot fetch itself are fetched outside the browser, and that fetch reads
// local files. A page from the web that referenced "file:///etc/hosts" as an image got the file
// embedded in its saved copy: whoever was given the saved page was given the file. These tests
// hold the rule that closed it (a local file is read for a local page only, and not for what that
// page loads from the web) and the case that must keep working, a local page with local resources.

const execFileAsync = promisify(execFile);
const TEST_TIMEOUT = 120000;
const LOCAL_CONTENT = "content of a local file 4f1c9a";
// a resource without a known type is embedded as base64, a stylesheet could inline it as text
const LOCAL_CONTENT_BASE64 = Buffer.from(LOCAL_CONTENT).toString("base64");

test("a page from the web does not get a local file embedded", { timeout: TEST_TIMEOUT }, async () => {
	await withLocalFile(async ({ directory, localFileUrl }) => {
		const server = await serve({
			"/page.html": { type: "text/html", body: "<html><body><img src=\"" + localFileUrl + "\"><p>page</p></body></html>" }
		});
		try {
			const content = await capture(directory, server.url + "/page.html");
			assertLocalFileAbsent(content);
		} finally {
			server.close();
		}
	});
});

test("a local page gets its local files embedded", { timeout: TEST_TIMEOUT }, async () => {
	await withLocalFile(async ({ directory, localFileUrl }) => {
		const pagePath = join(directory, "page.html");
		await writeFile(pagePath, "<html><body><img src=\"" + localFileUrl + "\"><p>page</p></body></html>");
		const content = await capture(directory, pathToFileURL(pagePath).href);
		assert.ok(content.includes(LOCAL_CONTENT_BASE64), "the local file of a local page was not embedded");
	});
});

test("a local page redirecting to the web does not get a local file embedded", { timeout: TEST_TIMEOUT }, async () => {
	await withLocalFile(async ({ directory, localFileUrl }) => {
		const server = await serve({
			"/page.html": { type: "text/html", body: "<html><body><img src=\"" + localFileUrl + "\"><p>redirected</p></body></html>" }
		});
		try {
			const pagePath = join(directory, "page.html");
			await writeFile(pagePath, "<html><head><script>location.replace(\"" + server.url + "/page.html\")</script></head><body></body></html>");
			const content = await capture(directory, pathToFileURL(pagePath).href);
			assert.ok(content.includes("redirected"), "the redirection was not followed");
			assertLocalFileAbsent(content);
		} finally {
			server.close();
		}
	});
});

// The two cases below never reach the test made outside the browser: the fetch of a local page
// reads the file itself (the frame case with both engines, the stylesheet case with Firefox, where
// the script of the tool runs with the rights of the page). They are closed in single-file-core,
// which refuses the request before asking for it.
test("a frame from the web in a local page does not get a local file embedded", { timeout: TEST_TIMEOUT }, async () => {
	await withLocalFile(async ({ directory, localFileUrl }) => {
		const server = await serve({
			"/frame.html": { type: "text/html", body: "<html><body><img src=\"" + localFileUrl + "\"><p>frame</p></body></html>" }
		});
		try {
			const pagePath = join(directory, "page.html");
			await writeFile(pagePath, "<html><body><iframe src=\"" + server.url + "/frame.html\"></iframe><p>page</p></body></html>");
			const content = await capture(directory, pathToFileURL(pagePath).href);
			assert.ok(content.includes("frame"), "the frame was not captured");
			assertLocalFileAbsent(content);
		} finally {
			server.close();
		}
	});
});

test("a stylesheet from the web in a local page does not get a local file embedded", { timeout: TEST_TIMEOUT }, async () => {
	await withLocalFile(async ({ directory, localFileUrl }) => {
		const server = await serve({
			"/style.css": { type: "text/css", body: "p { color: rgb(11, 22, 33); background-image: url(\"" + localFileUrl + "\"); }" }
		});
		try {
			const pagePath = join(directory, "page.html");
			await writeFile(pagePath, "<html><head><link rel=\"stylesheet\" href=\"" + server.url + "/style.css\"></head><body><p>page</p></body></html>");
			const content = await capture(directory, pathToFileURL(pagePath).href);
			assert.ok(/rgb\(11, ?22, ?33\)/.test(content), "the stylesheet was not captured");
			assertLocalFileAbsent(content);
		} finally {
			server.close();
		}
	});
});

function assertLocalFileAbsent(content) {
	assert.ok(!content.includes(LOCAL_CONTENT_BASE64) && !content.includes(LOCAL_CONTENT), "the content of a local file is in the saved page");
}

async function withLocalFile(callback) {
	const directory = await mkdtemp(join(tmpdir(), "single-file-test-"));
	try {
		const localFilePath = join(directory, "local-file");
		await writeFile(localFilePath, LOCAL_CONTENT);
		await callback({ directory, localFileUrl: pathToFileURL(localFilePath).href });
	} finally {
		await rm(directory, { recursive: true, force: true });
	}
}

async function serve(resources) {
	const server = createServer((request, response) => {
		const resource = resources[request.url];
		if (resource) {
			response.writeHead(200, { "content-type": resource.type }).end(resource.body);
		} else {
			response.writeHead(404).end();
		}
	});
	await new Promise(resolve => server.listen(0, "127.0.0.1", resolve));
	return { url: "http://127.0.0.1:" + server.address().port, close: () => server.close() };
}

async function capture(directory, url) {
	const outputPath = join(directory, "out.html");
	await execFileAsync(process.execPath, ["single-file-node.js", ...fastCaptureArgs, url, outputPath], { cwd: cliDirectory });
	return readFile(outputPath, "utf8");
}
