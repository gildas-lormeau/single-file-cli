// The page is written as text and read again by an HTML parser before it is processed. A script
// element whose text was set by another script can hold what that parser reads as markup, and only
// `</script>` was rewritten. Measured in Chrome 159 and Firefox 162 (2026-12-17): `</script >` in
// a JSON-LD text closed the element, and the rest of the text was displayed in the saved page; and
// `<!--` followed by `<script` in a JSON-LD script of the head made the parser ignore the real end
// tag, so the saved page had an empty body. The JSON-LD scripts are the ones kept by default.
// The same opening in a JavaScript text made everything after the script disappear from the saved
// page. JavaScript has no other way to write `<`, so `<!--` is written `<\!--` in such a script,
// which is the same text in a string: with --block-scripts=false the script still runs and gives
// the value it gave in the page.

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
// written in two parts: the page below is itself read by an HTML parser
const END_TAG = "<\" + \"/script";
const getPage = body => "<!DOCTYPE html><html><head><title>script text</title><script>" +
	"const add = (id, text, parent, type) => { const element = document.createElement(\"script\"); if (type) { element.type = type; } element.id = id; element.textContent = text; parent.appendChild(element); };" +
	body + "</script></head><body><p>PAGE_TEXT</p></body></html>";
const END_TAG_PAGE = getPage(
	"add(\"data\", JSON.stringify({ articleBody: \"a " + END_TAG + " ><p>LEAKED_ONE<\" + \"/p> b " + END_TAG + "/><p>LEAKED_TWO<\" + \"/p>\" }), document.head, \"application/ld+json\");" +
	"add(\"code\", \"var a = '" + END_TAG + " ><p>LEAKED_THREE<\" + \"/p>';\", document.head);");
const COMMENT_PAGE = getPage("add(\"data\", JSON.stringify({ articleBody: \"<!-- <\" + \"script>\" }), document.head, \"application/ld+json\");");

const JAVASCRIPT_PAGE = "<!DOCTYPE html><html><head><title>script text</title></head><body><p>BEFORE_TEXT</p><script>" +
	"const element = document.createElement(\"script\"); element.textContent = \"document.body.dataset.value = '<!-- <\" + \"script>';\"; document.body.appendChild(element);" +
	"</script><p>AFTER_TEXT</p></body></html>";

async function save(page, args = []) {
	const server = createServer((request, response) =>
		response.writeHead(200, { "content-type": "text/html; charset=utf-8" }).end(page));
	await new Promise(resolve => server.listen(0, "127.0.0.1", resolve));
	const directory = await mkdtemp(join(tmpdir(), "single-file-test-"));
	try {
		const outputPath = join(directory, "saved.html");
		await execFileAsync(process.execPath, [
			"single-file-node.js", ...fastCaptureArgs, ...args, "http://localhost:" + server.address().port + "/", outputPath
		], { cwd: cliDirectory });
		return await readFile(outputPath, "utf8");
	} finally {
		await rm(directory, { recursive: true, force: true });
		await new Promise(resolve => server.close(resolve));
	}
}

function getData(content) {
	const match = content.match(/<script type="?application\/ld\+json"?[^>]*>(.*?)<\/script>/s);
	return match && JSON.parse(match[1]);
}

test("an end tag written in the text of a script inserted by a script stays in that text", { timeout: TEST_TIMEOUT }, async () => {
	const content = await save(END_TAG_PAGE);
	assert.ok(content.includes("PAGE_TEXT"), "control: the page was not saved");
	assert.deepEqual(getData(content), { articleBody: "a </script ><p>LEAKED_ONE</p> b </script/><p>LEAKED_TWO</p>" }, "the JSON-LD data changed");
	assert.ok(!/<p>LEAKED_(ONE|TWO)/.test(content), "the text of the JSON-LD script became elements of the page");
	assert.ok(!content.includes("LEAKED_THREE"), "the text of the JavaScript became content of the page");
});

test("a comment and a script opening in a JSON-LD text do not empty the saved page", { timeout: TEST_TIMEOUT }, async () => {
	const content = await save(COMMENT_PAGE);
	assert.match(content, /<body>.*PAGE_TEXT/s, "the body of the page is missing");
	assert.deepEqual(getData(content), { articleBody: "<!-- <script>" }, "the JSON-LD data changed");
});

test("a comment and a script opening in a JavaScript text do not cut the saved page", { timeout: TEST_TIMEOUT }, async () => {
	const content = await save(JAVASCRIPT_PAGE);
	assert.ok(content.includes("BEFORE_TEXT"), "control: the page was not saved");
	assert.ok(content.includes("AFTER_TEXT"), "the page was cut at the script");
	const contentWithScripts = await save(JAVASCRIPT_PAGE, ["--block-scripts=false"]);
	assert.ok(contentWithScripts.includes("AFTER_TEXT"), "the page saved with its scripts was cut at the script");
	assert.ok(contentWithScripts.includes("document.body.dataset.value = '<\\!-- <script>';"), "the script was not kept with its comment opening rewritten");
	assert.match(contentWithScripts, /data-value="<!-- <script>"/, "control: the script gave another value in the page");
});
