// A page whose Content Security Policy enforces Trusted Types: `require-trusted-types-for 'script'`
// forbids giving a plain string to DOMParser, innerHTML and the like. SingleFile parses HTML
// strings while it saves, and it runs in the page.
//
// With Chromium, it runs in an isolated world that is given an empty policy, so the page keeps its
// own: the script of the page is still refused. With Firefox, it runs in a sandbox of WebDriver
// BiDi, which the policy of the page applies to and which nothing can exempt: the save failed with
// "Sink type mismatch violation blocked by CSP" (fonts.google.com). Trusted Types are switched off
// in the temporary profile of Firefox, so the script of the page is not refused there either.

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

let capturePromise;

test("a page enforcing Trusted Types is saved", { timeout: TEST_TIMEOUT }, async () => {
	const content = await getCaptureResult();
	assert.match(content, /page text/);
});

test("the policy of the page still applies to its own script", { timeout: TEST_TIMEOUT, skip: firefox && "Trusted Types are switched off in the profile of Firefox" }, async () => {
	const content = await getCaptureResult();
	assert.match(content, /data-sink="?refused/, "the script of the page was not refused: the page was not served with its policy, or the policy was lifted for the page");
});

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
