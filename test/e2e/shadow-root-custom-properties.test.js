// A custom property nothing reads is removed before the resources are fetched, but the stylesheets
// of the shadow roots were left out. The LinkedIn feed declares 270 illustrations under the :host of
// a shadow root: a save asked the site for each of them, and stored them, although nothing read them
// (Firefox, 2026-12-27). What a shadow root declares is inherited by its content, by the shadow roots
// nested in it and by the elements of the page shown in its slots, so that each of them counts.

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
const SVG = "<svg xmlns=\"http://www.w3.org/2000/svg\" width=\"9\" height=\"9\"><rect width=\"9\" height=\"9\"/></svg>";
const READ_ICONS = ["rule", "alias", "inline", "svg", "nested", "slotted", "page"];
const declare = names => names.map(name => "--icon-" + name + ": url(/" + name + ".svg);").join(" ");
const PAGE = "<!DOCTYPE html><html><head><title>icons</title><style>:root { " + declare(["page"]) + " } .slotted { background: var(--icon-slotted) }</style></head><body>" +
	"<div id=\"host\"><template shadowrootmode=\"open\">" +
	"<style>:host { " + declare(READ_ICONS.filter(name => name != "page").concat("unused")) + " --other: var(--icon-alias) }" +
	"p { background: var(--icon-rule) } u { background: var(--other) } b { background: var(--icon-page) } .none { background: var(--icon-unused) }</style>" +
	"<p>rule</p><u>alias</u><b>page</b><i style=\"background: var(--icon-inline)\">inline</i>" +
	"<svg width=\"9\" height=\"9\"><rect width=\"9\" height=\"9\" fill=\"var(--icon-svg)\"/></svg>" +
	"<div><template shadowrootmode=\"open\"><style>em { background: var(--icon-nested) }</style><em>nested</em></template></div>" +
	"<slot></slot></template><div class=\"slotted\">slotted</div></div></body></html>";

for (const args of [[], ["--block-scripts=false"]]) {
	const scriptsKept = Boolean(args.length);
	test(scriptsKept ? "control: every icon of a shadow root is kept with the scripts, which can read them" : "the icons of a shadow root nothing reads are neither fetched nor kept", { timeout: TEST_TIMEOUT }, async () => {
		const requests = new Set();
		const server = createServer((request, response) => {
			if (request.url.endsWith(".svg")) {
				requests.add(request.url.slice(1, -4));
				response.writeHead(200, { "content-type": "image/svg+xml" }).end(SVG);
			} else {
				response.writeHead(200, { "content-type": "text/html; charset=utf-8" }).end(PAGE);
			}
		});
		await new Promise(resolve => server.listen(0, "127.0.0.1", resolve));
		const directory = await mkdtemp(join(tmpdir(), "single-file-test-"));
		const outputPath = join(directory, "page.html");
		try {
			await execFileAsync(process.execPath, [
				"single-file-node.js", ...fastCaptureArgs, ...args, "http://localhost:" + server.address().port + "/", outputPath
			], { cwd: cliDirectory });
			const page = await readFile(outputPath, "utf8");
			assert.equal((page.match(/shadowrootmode/g) || []).length, 2, "a shadow root is missing");
			READ_ICONS.forEach(name => {
				assert.ok(requests.has(name), "the icon was not fetched: " + name);
				assert.match(page, new RegExp("--icon-" + name + ":\\s*url\\(\"?data:image/svg"), "the icon was not kept: " + name);
			});
			assert.equal(requests.has("unused"), scriptsKept, "the icon nothing reads");
			assert.equal(page.includes("--icon-unused"), scriptsKept, "the property nothing reads");
		} finally {
			await rm(directory, { recursive: true, force: true });
			await new Promise(resolve => server.close(resolve));
		}
	});
}
