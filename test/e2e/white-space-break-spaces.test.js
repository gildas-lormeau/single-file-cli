// The HTML compression collapses the white space of the text, except in the elements whose
// computed `white-space` keeps it. `break-spaces` keeps the spaces and the line breaks as
// `pre-wrap` does, and was not on the list: the text was saved with one space and one line break
// where the page displayed several, and the saved page showed it that way since the style is kept
// (Chrome 159, 2026-12-17). It is the value CodeMirror 6 gives to its wrapped lines.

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
const TEXT = "first    line\n\n\n    indented";
const PAGE = "<!DOCTYPE html><html><head><title>spaces</title></head><body>" +
	"<p id=\"kept\" style=\"white-space:break-spaces\">" + TEXT + "</p>" +
	"<p id=\"wrapped\" style=\"white-space:pre-wrap\">" + TEXT + "</p>" +
	"<p id=\"normal\">" + TEXT + "</p></body></html>";

test("the white space of a text displayed with white-space: break-spaces is kept", { timeout: TEST_TIMEOUT }, async () => {
	const server = createServer((request, response) =>
		response.writeHead(200, { "content-type": "text/html; charset=utf-8" }).end(PAGE));
	await new Promise(resolve => server.listen(0, "127.0.0.1", resolve));
	const directory = await mkdtemp(join(tmpdir(), "single-file-test-"));
	try {
		const outputPath = join(directory, "saved.html");
		await execFileAsync(process.execPath, [
			"single-file-node.js", ...fastCaptureArgs, "http://localhost:" + server.address().port + "/", outputPath
		], { cwd: cliDirectory });
		const content = await readFile(outputPath, "utf8");
		const getText = id => (content.match(new RegExp("<p id=\"?" + id + "\"?[^>]*>([^<]*)")) || [])[1];
		assert.equal(getText("kept"), TEXT, "the text displayed with break-spaces lost its white space");
		assert.equal(getText("wrapped"), TEXT, "control: the text displayed with pre-wrap changed");
		assert.equal(getText("normal"), "first line\n indented", "control: the white space of an ordinary paragraph is still collapsed");
	} finally {
		await rm(directory, { recursive: true, force: true });
		await new Promise(resolve => server.close(resolve));
	}
});
