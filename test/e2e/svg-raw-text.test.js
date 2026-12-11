// Only the <script> and <style> of HTML hold raw text. An HTML parser reads those of an inline SVG
// as ordinary content, where `<` followed by a letter opens a tag and `&` starts a character
// reference, and a CDATA section is the usual way to give them one. Their text was written as it is:
// the page is serialized and parsed again during the save, so with the default options already the
// <rect> following a script holding `i<n` was missing from the saved file, and the shapes following
// a style holding `content:"<b>"` were written after the </svg>, inside a <b> (measured with the
// Chromium and Firefox engines, 2026-12-11). The text is now escaped, and a second save gives the
// same markup. The <style> of the page itself is the control: it is HTML and keeps its `<`.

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
const PAGE = "<!doctype html><html><head><title>svg raw text</title><style>#control::before{content:\"<i> & b\"}</style></head><body>" +
	"<svg id=\"scripted\" width=\"100\" height=\"40\"><script><![CDATA[for(var i=0;i<n;i++){}]]></script><rect id=\"after-script\" width=\"100\" height=\"40\"/></svg>" +
	"<svg id=\"styled\" width=\"100\" height=\"40\"><style><![CDATA[#label::before{content:\"<b> &copy; a\"}]]></style><rect id=\"after-style\" width=\"100\" height=\"40\"/><text id=\"label\" y=\"20\">x</text></svg>" +
	"<p id=\"control\">control</p></body></html>";

test("the shapes following a <script> or a <style> in an inline SVG are kept, also when the page is saved again", { timeout: TEST_TIMEOUT }, async () => {
	await withSavedPages([], ["first save", "second save"], (page, label) => {
		assert.match(page, /<svg id="?scripted"?[^>]*><script><\/script><rect id="?after-script"?[^>]*><\/rect><\/svg>/, label + ": the <rect> following the script was lost");
		assert.match(page, /<svg id="?styled"?[^>]*><style>[^<]*<\/style><rect id="?after-style"?[^>]*><\/rect><text id="?label"?[^>]*>x<\/text><\/svg>/, label + ": the shapes following the style left the <svg>");
		assert.ok(page.includes("#label::before{content:\"&lt;b&gt; &amp;copy; a\"}"), label + ": the text of the SVG <style> is not escaped");
		assert.ok(page.includes("#control::before{content:\"<i> & b\"}"), label + ": the text of the HTML <style> changed");
	});
});

test("the text of a script kept in an inline SVG is escaped", { timeout: TEST_TIMEOUT }, async () => {
	await withSavedPages(["--block-scripts=false"], ["save"], page =>
		assert.match(page, /<svg id="?scripted"?[^>]*><script>for\(var i=0;i&lt;n;i\+\+\)\{\}<\/script><rect id="?after-script"?/));
});

// saves the page once for each label, each save reading the file the previous one wrote
async function withSavedPages(args, labels, check) {
	let page = PAGE;
	const server = createServer((request, response) =>
		response.writeHead(200, { "content-type": "text/html; charset=utf-8" }).end(page));
	await new Promise(resolve => server.listen(0, "localhost", resolve));
	const directory = await mkdtemp(join(tmpdir(), "single-file-test-"));
	try {
		for (const label of labels) {
			const outputPath = join(directory, label.replace(" ", "-") + ".html");
			await execFileAsync(process.execPath, [
				"single-file-node.js", ...fastCaptureArgs, ...args, "http://localhost:" + server.address().port + "/", outputPath
			], { cwd: cliDirectory });
			page = await readFile(outputPath, "utf8");
			check(page, label);
		}
	} finally {
		await rm(directory, { recursive: true, force: true });
		await new Promise(resolve => server.close(resolve));
	}
}
