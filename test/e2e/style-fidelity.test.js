// What only a browser shows about styles, for the fixes of the unused-styles pass and of the shadow
// roots that the test DOM of single-file-core cannot observe (measured in Chrome 158 and Firefox
// 161, 2026-12-10).
//
// - A rule of an @scope that selects a limit element matches nothing, but "&" in a rule nested in
//   it stands for that element: the nested rule applies and was removed with its parent.
// - Under a default @namespace, Chrome applies a :not() rule Firefox does not apply; the pass
//   removed it for both.
// - An @scope in a rule in an @scope: Chrome reads its start from the outer scoping root, Firefox
//   from the rule; the pass removed it for both.
// - The white space a shadow root starts with was lost, which shows inside a <pre>.
// - The text given to replaceSync keeps an @import the browser ignores; saved as a <style>, the
//   import was read again.
// - A second set of titled stylesheets is not applied by the browser, and was saved alone.
// - In a shadow root, ":not(.dark p)" does not see a ".dark" element outside the root, so the rule
//   applies; the pass queried the whole document, found the paragraph excluded and removed the rule.
// - A datalist is never displayed, and was saved without the options its input suggests.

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
const PAGE = `<html><head><title>style fidelity</title>
<style title="first">.set{color:green}</style><style title="second">.set{color:red}</style>
<style>@scope (.b) to (.c) { :scope .c { & + .a { color: red } } }</style>
<style>@scope (.o) { .p { @scope (.s) { #q { background: red } } } }</style>
<style>@namespace url(http://www.w3.org/1999/xhtml); *|g *|*:not(.c .a) { fill: green }</style>
</head><body>
<p class="set">set</p>
<div class="b"><span class="c">c</span><span class="a">a</span></div>
<div class="o"><div class="p">p</div><div class="s"><div id="q">q</div></div></div>
<svg width="20" height="20"><g class="c"><text class="a" y="10">t</text></g></svg>
<pre>line<span id="space"></span>end</pre>
<div id="adopted"></div>
<input list="choices"><datalist id="choices"><option value="one"><option value="two"></datalist>
<div class="dark"><div id="negated"></div></div>
<script>
document.getElementById("space").attachShadow({ mode: "open" }).innerHTML = "\\n\\n<span>x</span>";
const root = document.getElementById("adopted").attachShadow({ mode: "open" });
root.innerHTML = "<p>shadow</p>";
const sheet = new CSSStyleSheet();
sheet.replaceSync('@import url("imported.css"); p{color:green}');
root.adoptedStyleSheets = [sheet];
document.getElementById("negated").attachShadow({ mode: "open" }).innerHTML = "<style>i:not(.dark i){color:green}i:not(* > i){margin:0}.none:not(.x){color:red}</style><i>t</i>";
</script>
</body></html>`;
const RESOURCES = { "/imported.css": { body: "p{outline:9px solid}", contentType: "text/css" } };

let capturePromise;

test("a rule nested in a scoped rule selecting a limit element is kept", { timeout: TEST_TIMEOUT }, async () => {
	const { content } = await getCaptureResult();
	assert.ok(content.includes("@scope (.b) to (.c){:scope .c{&+.a{color:red}}}"), "the nested rule is missing");
});

test("a scope in a rule in a scope is kept", { timeout: TEST_TIMEOUT }, async () => {
	const { content } = await getCaptureResult();
	assert.ok(content.includes("@scope (.o){.p{@scope (.s){#q{background:red}}}}"), "the scope is missing");
});

test("a :not() rule under a default namespace is kept", { timeout: TEST_TIMEOUT }, async () => {
	const { content } = await getCaptureResult();
	assert.ok(content.includes(":not(.c .a){fill:green}"), "the rule is missing");
});

test("a shadow root keeps the white space it starts with", { timeout: TEST_TIMEOUT }, async () => {
	const { content } = await getCaptureResult();
	assert.match(content, /<span id="?space"?><template shadowrootmode="?open"?>\n\n<span>x<\/span>/);
});

test("the @import of a constructed stylesheet is not saved", { timeout: TEST_TIMEOUT }, async () => {
	const { content, requests } = await getCaptureResult();
	assert.ok(content.includes("p{color:green}"), "the adopted rule is missing");
	assert.ok(!content.includes("outline") && !content.includes("imported.css"), "the import was saved");
	assert.ok(!requests.includes("/imported.css"), "the imported stylesheet was requested");
});

test("only the preferred set of titled stylesheets is saved", { timeout: TEST_TIMEOUT }, async () => {
	const { content } = await getCaptureResult();
	assert.ok(content.includes(".set{color:green}"), "the preferred stylesheet is missing");
	assert.ok(!content.includes(".set{color:red}"), "the stylesheet of the other set was saved");
});

test("a :not() rule of a shadow root reaching outside the root is kept", { timeout: TEST_TIMEOUT }, async () => {
	const { content } = await getCaptureResult();
	assert.ok(content.includes("i:not(.dark i){color:green}"), "the rule excluding an ancestor outside the root is missing");
	assert.ok(content.includes("i:not(*>i){margin:0}"), "the rule excluding a child of any element is missing");
	assert.ok(!content.includes(".none:not(.x)"), "control: an unused rule with a simple :not() was not removed");
});

test("a datalist keeps its options", { timeout: TEST_TIMEOUT }, async () => {
	const { content } = await getCaptureResult();
	assert.match(content, /<datalist id="?choices"?><option value="?one"?><option value="?two"?>/);
});

function getCaptureResult() {
	capturePromise = capturePromise || savePage();
	return capturePromise;
}

async function savePage() {
	const requests = [];
	const server = createServer((request, response) => {
		requests.push(request.url);
		const resource = RESOURCES[request.url];
		if (resource) {
			response.writeHead(200, { "content-type": resource.contentType }).end(resource.body);
		} else if (request.url == "/") {
			response.writeHead(200, { "content-type": "text/html" }).end(PAGE);
		} else {
			response.writeHead(404).end();
		}
	});
	await new Promise(resolve => server.listen(0, "localhost", resolve));
	const directory = await mkdtemp(join(tmpdir(), "single-file-test-"));
	try {
		const outputPath = join(directory, "out.html");
		await execFileAsync(process.execPath, [
			"single-file-node.js", ...fastCaptureArgs, "http://localhost:" + server.address().port + "/", outputPath
		], { cwd: cliDirectory });
		return { content: await readFile(outputPath, "utf8"), requests };
	} finally {
		await rm(directory, { recursive: true, force: true });
		server.close();
	}
}
