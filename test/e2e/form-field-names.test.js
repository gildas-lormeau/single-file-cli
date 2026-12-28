// In a form, a field named like a property of the form hides it: with <select id="style">,
// form.style is the field and not the style of the form. Browsers do it for the name and the id.
// Core read both properties directly. A hidden form with a field called "style" stopped the save
// with an error, so did one left out of a selection, and a form with a field called "attributes" was saved
// without its attributes.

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
const FIELDS = {
	"name": name => "<input name=\"" + name + "\" value=\"1\">",
	"id": name => "<select id=\"" + name + "\"><option>1</option></select>",
	"several fields with the same name": name => ("<input type=\"radio\" name=\"" + name + "\" value=\"1\">").repeat(2)
};
const getPage = field => "<!DOCTYPE html><html><head><title>fields</title><style>.closed { display: none }</style></head><body>" +
	"<p id=\"kept\">kept</p>" +
	"<form class=\"closed\">hidden by a class" + field("style") + "</form>" +
	"<form style=\"display: none\">hidden by its style" + field("style") + "</form>" +
	"<form class=\"closed\" style=\"display: block !important; color: red\">forced" + field("style") + "</form>" +
	"<form id=\"search\" class=\"bar\" action=\"/search\" onsubmit=\"marker()\">" + field("attributes") + "</form>" +
	"</body></html>";

async function save(page, args) {
	const server = createServer((request, response) =>
		response.writeHead(200, { "content-type": "text/html; charset=utf-8" }).end(page));
	await new Promise(resolve => server.listen(0, "127.0.0.1", resolve));
	const directory = await mkdtemp(join(tmpdir(), "single-file-test-"));
	const outputPath = join(directory, "page.html");
	try {
		await execFileAsync(process.execPath, [
			"single-file-node.js", ...fastCaptureArgs, ...args, "http://localhost:" + server.address().port + "/", outputPath
		], { cwd: cliDirectory });
		return await readFile(outputPath, "utf8");
	} finally {
		await rm(directory, { recursive: true, force: true });
		await new Promise(resolve => server.close(resolve));
	}
}

for (const [label, field] of Object.entries(FIELDS)) {
	test("a form keeps its attributes and does not stop the save with fields hiding its properties: " + label, { timeout: TEST_TIMEOUT }, async () => {
		const page = await save(getPage(field), []);
		assert.match(page, /<p id="?kept"?>kept/, "the page is not there");
		const form = page.match(/<form id="?search"?[^>]*>/);
		assert.ok(form, "the form lost its attributes");
		assert.match(form[0], /class="?bar"?/);
		assert.match(form[0], /action="?[^" >]*\/search"?/);
		assert.doesNotMatch(page, /marker\(\)/, "the event handler of the form is still there");
	});
}

// the rule on the position of the paragraph makes the save keep the form before it, hidden by its style
test("a form left out of the selection does not stop the save", { timeout: TEST_TIMEOUT }, async () => {
	const page = await save("<!DOCTYPE html><html><head><title>selection</title><style>p:nth-child(2) { color: red }</style></head><body>" +
		"<form style=\"color: red !important\">unselected" + FIELDS.name("style") + "</form><p id=\"kept\">kept</p></body></html>", ["--selected-elements-selector=#kept"]);
	assert.match(page, /<p id="?kept"?[^>]*>kept/, "the selected element is not there");
	assert.match(page, /<form[^>]*style="[^"]*important/, "the form before the selected element is not there");
	assert.doesNotMatch(page, /unselected/, "the content of the form is still there");
});
