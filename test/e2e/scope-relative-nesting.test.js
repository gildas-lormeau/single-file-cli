// A rule nested in a rule that starts with a combinator inside `@scope`, as in
// `@scope (.a) { > .b { &:not(.d) { color: red } } }`. The outer rule is relative to the scope
// root, so the nested rule applies to the `.b` children of `.a`. The removal of unused styles
// resolved `&` without the scope root and found no element: the nested rule was removed, and the
// saved page lost the colour.
//
// Control: a nested rule whose parent matches no child of the root is still removed.
//
// This needs a browser: the DOM used by the unit tests of the core does not support `:scope` inside
// `:is()`, which the query of such a rule relies on.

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
const PAGE = `<html><head><title>scope relative nesting</title>
<style>@scope (.a) { > .b { &:not(.d) { color: red } } > .missing { &:not(.d) { color: blue } } }</style>
</head><body><div class="a"><p class="b">text</p></div></body></html>`;

test("a rule nested in a scope-relative rule is kept", { timeout: TEST_TIMEOUT }, async () => {
	const content = await savePage();
	assert.match(content, /@scope\s*\(\.a\)\s*\{\s*>\s*\.b\s*\{\s*&:not\(\.d\)\s*\{\s*color:\s*red/, "the nested rule was removed: " + getStyles(content));
});

test("a rule nested in a scope-relative rule matching nothing is removed", { timeout: TEST_TIMEOUT }, async () => {
	const content = await savePage();
	assert.ok(!getStyles(content).includes("blue"), "the unused nested rule was kept: " + getStyles(content));
});

function getStyles(content) {
	return (content.match(/<style[^>]*>.*?<\/style>/gs) || []).join("\n");
}

async function savePage() {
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
}
