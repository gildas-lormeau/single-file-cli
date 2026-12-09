// A rule a script gives to the browser (insertRule, or a constructed stylesheet) exists nowhere in
// the markup, so the capture reads it back from the browser. A shorthand holding var() that a
// longhand partly overrides comes back with empty longhands: for
// `p{margin:var(--m);margin-left:5px}` both Chrome 158 and Firefox 161 serialize
// `p { margin-top: ; margin-right: ; margin-bottom: ; margin-left: 5px; }`, which reads back as
// `margin-left` alone. The saved page lost the margins of rules inserted by CSS-in-JS libraries.
//
// The page script of the capture now keeps the text given to insertRule and writes it for such a
// rule, as long as the text still describes the rule; the stylesheets adopted by the document are
// read the same way, as those adopted by a shadow root already were.
//
// Control: a rule a script changed after inserting it is saved as the browser serializes it, the
// text it was inserted with would bring back the value the script replaced.
//
// This needs a browser: the DOM used by the unit tests of the core does not serialize rules that way.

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
const PAGE = `<html><head><title>inserted rules</title><style id="inserted-sheet"></style><style id="changed-sheet"></style></head><body>
	<p id="inserted">inserted</p><p id="changed">changed</p><p id="adopted">adopted</p><p id="adopted-inserted">adopted, inserted</p>
	<div id="host"></div>
	<script>
		const RULE = "{margin:var(--m);margin-left:5px;--m:7px}";
		document.getElementById("inserted-sheet").sheet.insertRule("#inserted" + RULE);
		const changedSheet = document.getElementById("changed-sheet").sheet;
		changedSheet.insertRule("#changed" + RULE);
		changedSheet.cssRules[0].style.setProperty("margin-left", "9px");
		const replacedSheet = new CSSStyleSheet();
		replacedSheet.replaceSync("#adopted" + RULE);
		const insertedSheet = new CSSStyleSheet();
		insertedSheet.insertRule("#adopted-inserted" + RULE);
		document.adoptedStyleSheets = [replacedSheet, insertedSheet];
		const shadowRoot = document.getElementById("host").attachShadow({ mode: "open" });
		shadowRoot.innerHTML = "<p id=shadow-inserted>shadow</p>";
		const shadowSheet = new CSSStyleSheet();
		shadowSheet.insertRule("#shadow-inserted" + RULE);
		shadowRoot.adoptedStyleSheets = [shadowSheet];
	</script>
</body></html>`;
const CASES = [
	["inserted", "a rule inserted in a style element"],
	["adopted", "a rule of a stylesheet adopted by the document"],
	["adopted-inserted", "a rule inserted in a stylesheet adopted by the document"],
	["shadow-inserted", "a rule inserted in a stylesheet adopted by a shadow root"]
];

let savedPage;

for (const [id, label] of CASES) {
	test(label + " keeps its shorthand holding var()", { timeout: TEST_TIMEOUT }, async () => {
		const rule = getRule(await savePage(), id);
		assert.ok(rule, "the rule of #" + id + " is missing from the saved page");
		assert.match(rule, /margin:\s*var\(--m\)/, "the shorthand is missing: " + rule);
		assert.match(rule, /margin-left:\s*5px/, "the longhand is missing: " + rule);
	});
}

test("a rule changed after its insertion is saved as the browser reads it", { timeout: TEST_TIMEOUT }, async () => {
	const rule = getRule(await savePage(), "changed");
	assert.ok(rule, "the rule of #changed is missing from the saved page");
	assert.match(rule, /margin-left:\s*9px/, "the value set by the script is missing: " + rule);
	assert.doesNotMatch(rule, /margin-left:\s*5px/, "the rule is saved as it was inserted: " + rule);
});

function getRule(content, id) {
	const match = content.match(new RegExp("#" + id + "\\s*\\{[^}]*\\}"));
	return match && match[0];
}

// one capture serves every test: they all read the same saved page
function savePage() {
	savedPage ||= (async () => {
		const server = createServer((request, response) =>
			response.writeHead(200, { "content-type": "text/html" }).end(PAGE));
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
	})();
	return savedPage;
}
