// With the HTML compression, the end tag of a <p> was left out before a <table>. The start tag of
// a table closes an open paragraph only in a page with a doctype: in a page without one (quirks
// mode, usual on old pages) the HTML parser leaves the paragraph open, so the table of the saved
// page was inside the paragraph, within its border and its padding, with its font, and out of
// reach of a rule like `p + table` (seen in Chrome 159 and on screenshots, 2026-12-17).
//
// The saved page is saved again: the second save is what the browser made of the first one, so a
// table that moved into its paragraph shows there.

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
// no doctype: the page is in quirks mode
const PAGE = "<html><head><title>quirks</title></head><body><p>paragraph</p><table><tbody><tr><td>cell</td></tr></tbody></table><p>other</p><div>block</div></body></html>";

test("a table after a paragraph stays out of it in a page without a doctype, also when the page is saved again", { timeout: TEST_TIMEOUT }, async () => {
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
			assert.ok(!/<!doctype/i.test(page), label + ": control, the saved page has no doctype either");
			assert.match(page, /<p>paragraph<\/p><table>/, label + ": the table is inside the paragraph");
			assert.match(page, /<p>other<div>block<\/div>/, label + ": control, the end tag of a paragraph is still left out before a <div>");
		}
	} finally {
		await rm(directory, { recursive: true, force: true });
		await new Promise(resolve => server.close(resolve));
	}
});
