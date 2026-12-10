// What a selection save leaves of the elements written before the selection. They are hidden, not
// removed, so that the selection keeps its place for selectors and counters: one class,
// sf-unselected, and one stylesheet written first in the page.
//
// - In a flex container with a gap, each hidden element still counted for one gap: three elements
//   before the selection in a column with gap:40px left 120 px above it. The page-side code marks
//   such a container, which needs the computed style, and its hidden children are taken out of the
//   flow. A grid is left alone: there the hidden elements keep the selection in its cell.
// - The stylesheet was added once more each time a saved selection was saved again.
// - It was also written by a whole-page save of a page using the class name for itself, which hid
//   the elements carrying it.
//
// The unit tests of the core cover the last two on their DOM; the mark of the flex container only
// exists in a browser.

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
const SELECTOR_ARGS = ["--selected-elements-selector", "#selected"];
const STYLESHEET_PATTERN = /@layer sf-unselected\{\.sf-unselected\{/g;
const LAYOUT_PAGE = `<html><head><title>hidden siblings</title><style>
	.flex { display: flex; flex-direction: column; gap: 40px }
	.plain-flex { display: flex }
	.grid { display: grid; gap: 40px }
</style></head><body>
	<div class="grid"><p id="grid-before">before</p><div class="plain-flex"><p id="plain-before">before</p>
		<div class="flex"><p id="flex-before">before</p><p id="selected">selected</p><p>after</p></div>
	</div></div>
</body></html>`;
const OWN_CLASS_PAGE = "<html><head><title>own class</title></head><body><p class=\"sf-unselected\">text of the page</p></body></html>";

test("an element hidden before the selection in a flex container with a gap is taken out of the flow", { timeout: TEST_TIMEOUT }, async () => {
	const [content] = await save([{ page: LAYOUT_PAGE, args: SELECTOR_ARGS }]);
	assert.match(content, /selected<\/p>/, "the selected element was not saved");
	assert.match(getStartTag(content, "flex-before"), /sf-unselected/, "the element before the selection is not hidden");
	assert.match(getStartTag(content, "flex-before"), /position:\s*absolute\s*!important/);
});

test("control: in a flex container without a gap and in a grid it stays in the flow", { timeout: TEST_TIMEOUT }, async () => {
	const [content] = await save([{ page: LAYOUT_PAGE, args: SELECTOR_ARGS }]);
	assert.match(getStartTag(content, "plain-before"), /sf-unselected/);
	assert.doesNotMatch(getStartTag(content, "plain-before"), /position/);
	assert.match(getStartTag(content, "grid-before"), /sf-unselected/);
	assert.doesNotMatch(getStartTag(content, "grid-before"), /position/);
});

test("the mark of the flex container does not reach the saved page", { timeout: TEST_TIMEOUT }, async () => {
	const [content] = await save([{ page: LAYOUT_PAGE, args: SELECTOR_ARGS }]);
	assert.doesNotMatch(content, /data-single-file-flex-gap/);
});

test("a saved selection saved again keeps one stylesheet for its hidden elements", { timeout: TEST_TIMEOUT }, async () => {
	const [firstSave, secondSave, thirdSave] = await save([
		{ page: LAYOUT_PAGE, args: SELECTOR_ARGS },
		{ args: [] },
		{ args: SELECTOR_ARGS }
	]);
	assert.equal(firstSave.match(STYLESHEET_PATTERN).length, 1, "the first save does not write the stylesheet once");
	assert.equal(secondSave.match(STYLESHEET_PATTERN).length, 1, "saved again whole");
	assert.equal(thirdSave.match(STYLESHEET_PATTERN).length, 1, "saved again as a selection");
	assert.match(getStartTag(secondSave, "flex-before"), /sf-unselected/, "the hidden element lost its class");
});

test("a whole-page save of a page using the class name writes no stylesheet", { timeout: TEST_TIMEOUT }, async () => {
	const [content] = await save([{ page: OWN_CLASS_PAGE, args: [] }]);
	assert.match(content, /text of the page/);
	assert.doesNotMatch(content, /@layer sf-unselected/);
});

// the start tag of the element with this id; SingleFile writes compressed markup, without quotes
function getStartTag(content, id) {
	const match = content.match(new RegExp("<[a-z]+[^>]*\\sid=\"?" + id + "[\"\\s>][^>]*>?"));
	assert.ok(match, "the element " + id + " is not in the saved page");
	const start = match.index;
	return content.substring(start, content.indexOf(">", start) + 1);
}

// Saves a page, then each following step saves the result of the step before it, served again.
async function save(steps) {
	let page;
	const server = createServer((request, response) =>
		response.writeHead(200, { "content-type": "text/html; charset=utf-8" }).end(page));
	await new Promise(resolve => server.listen(0, "localhost", resolve));
	const directory = await mkdtemp(join(tmpdir(), "single-file-test-"));
	const contents = [];
	try {
		for (const [indexStep, step] of steps.entries()) {
			page = step.page || contents[indexStep - 1];
			const outputPath = join(directory, "out-" + indexStep + ".html");
			await execFileAsync(process.execPath, [
				"single-file-node.js", ...fastCaptureArgs, "http://localhost:" + server.address().port + "/", outputPath, ...step.args
			], { cwd: cliDirectory });
			contents.push(await readFile(outputPath, "utf8"));
		}
		return contents;
	} finally {
		await rm(directory, { recursive: true, force: true });
		await new Promise(resolve => server.close(resolve));
	}
}
