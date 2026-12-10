// An HTML parser drops a newline that comes right after the start tag of <pre>, <textarea> and
// <listing>. The page is read as a DOM, where that newline is already gone, and written back as
// text: an element whose content begins with a newline was written with that single newline, which
// the parser of the saved page dropped in turn. A code block lost its first empty line. One more
// newline is now written, and a second save gives the same text.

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
// two newlines after each start tag: the parser drops the first, the content begins with the second
const PAGE = "<html><head><title>leading newline</title></head><body><pre id=\"code\">\n\nfirst line</pre><textarea id=\"note\">\n\nnote</textarea><pre id=\"plain\">plain</pre></body></html>";

test("the newline a <pre> and a <textarea> begin with is kept, also when the page is saved again", { timeout: TEST_TIMEOUT }, async () => {
	let page = PAGE;
	const server = createServer((request, response) =>
		response.writeHead(200, { "content-type": "text/html; charset=utf-8" }).end(page));
	await new Promise(resolve => server.listen(0, "localhost", resolve));
	const directory = await mkdtemp(join(tmpdir(), "single-file-test-"));
	try {
		for (const label of ["first save", "second save"]) {
			const outputPath = join(directory, label.replace(" ", "-") + ".html");
			await execFileAsync(process.execPath, [
				"single-file-node.js", ...fastCaptureArgs, "http://localhost:" + server.address().port + "/", outputPath
			], { cwd: cliDirectory });
			page = await readFile(outputPath, "utf8");
			assert.match(page, /<pre id="?code"?>\n\nfirst line<\/pre>/, label + ": the <pre> lost its first line");
			assert.match(page, /<textarea id="?note"?>\n\nnote<\/textarea>/, label + ": the <textarea> lost its first line");
			assert.match(page, /<pre id="?plain"?>plain<\/pre>/, label + ": a <pre> without a leading newline changed");
		}
	} finally {
		await rm(directory, { recursive: true, force: true });
		await new Promise(resolve => server.close(resolve));
	}
});
