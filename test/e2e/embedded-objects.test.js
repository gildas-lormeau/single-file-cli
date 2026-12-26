/* global URL, TextEncoder, TextDecoder, Buffer */

// An SVG file shown by an <object> or an <embed> is a document of its own. The scripts of the page
// are removed by default, and the file must be saved the same way. The unit tests of
// single-file-core cover the rules, but their DOM is not the one of a browser: it does not find an
// element written with a namespace prefix (`<h:script>`), does not parse a file whose declared
// encoding is not the one it is read with, and writes XML back as HTML. These cases were measured in
// Chrome 159 and Firefox on 2026-12-18 (each ran its script in the live page) and are kept here,
// where the capture runs in a real browser:
// - a script element, an event attribute, a prefixed script and a refresh in a <foreignObject>;
// - the same file inside a shadow root;
// - a data: URI saying `charset=utf-8` over a file declaring `encoding="gbk"`, in which the script
//   is a script when read as UTF-8 and text of a CDATA section when read as GBK.
// An <img> showing the same file runs nothing, but the file it was saved from did when it was opened
// on its own: as a tab from an opened archive, with the origin of the site serving the archive, or
// from the disk once extracted (Chrome 159 and Firefox 162, 2026-12-18). It is saved the same way.
// The same capture also holds two neighbours of these files: a PDF, which is kept as it is, and a
// rule selecting a link by its URL, which must still match once the page is saved.

import { test } from "node:test";
import assert from "node:assert/strict";
import { createServer } from "node:http";
import { execFile } from "node:child_process";
import { promisify } from "node:util";
import { mkdtemp, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import process from "node:process";
import { cliDirectory, importLibModule, fastCaptureArgs } from "../target.js";
const { configure, ZipReader, Uint8ArrayReader, Uint8ArrayWriter } = await importLibModule("single-file-archive.js");

const execFileAsync = promisify(execFile);
const TEST_TIMEOUT = 180000;
const SCRIPT = "top.postMessage('SCRIPT_MARKER', '*')";
const SVG = "<svg xmlns=\"http://www.w3.org/2000/svg\" xmlns:h=\"http://www.w3.org/1999/xhtml\" width=\"40\" height=\"40\" onload=\"" + SCRIPT + "\">" +
	"<rect id=\"kept\" width=\"40\" height=\"40\" fill=\"green\"/><script>" + SCRIPT + "</script>" +
	"<foreignObject width=\"40\" height=\"40\"><h:script>" + SCRIPT + "</h:script>" +
	"<h:meta http-equiv=\"refresh\" content=\"1;url=data:text/html,&lt;script&gt;" + SCRIPT + "&lt;/script&gt;\"/></foreignObject></svg>";
const encoder = new TextEncoder();
const ENCODED_SVG = Buffer.concat([
	encoder.encode("<?xml version=\"1.0\" encoding=\"gbk\"?><svg xmlns=\"http://www.w3.org/2000/svg\" width=\"40\" height=\"40\"><rect id=\"kept\" width=\"40\" height=\"40\"/><text><![CDATA["),
	Uint8Array.from([0xe4, 0xb8, 0xad]),
	encoder.encode("]]><script>" + SCRIPT + "</script><x a=\"]]>\"/></text></svg>")
]);
const PDF = "%PDF-1.4\n%%EOF\n";
const PAGE = "<!DOCTYPE html><html><head><title>embedded objects</title><style>a[href=\"/\"] { color: rgb(1, 2, 3); }</style></head><body>" +
	"<a id=\"home\" href=\"/\">home</a>" +
	"<object id=\"object\" data=\"/scripted.svg\" width=\"40\" height=\"40\"></object>" +
	"<embed id=\"embed\" src=\"/scripted.svg\" width=\"40\" height=\"40\">" +
	"<img id=\"picture\" src=\"/picture.svg\" width=\"40\" height=\"40\">" +
	"<div id=\"host\"><template shadowrootmode=\"open\"><object id=\"shadowed\" data=\"/scripted.svg\" width=\"40\" height=\"40\"></object></template></div>" +
	"<object id=\"encoded\" data=\"data:image/svg+xml;charset=utf-8;base64," + ENCODED_SVG.toString("base64") + "\" width=\"40\" height=\"40\"></object>" +
	"<embed id=\"pdf\" src=\"/doc.pdf\" width=\"40\" height=\"40\">" +
	"</body></html>";

async function save(args = []) {
	const server = createServer((request, response) => {
		const { pathname } = new URL(request.url, "http://localhost");
		if (pathname === "/") {
			response.writeHead(200, { "content-type": "text/html; charset=utf-8" }).end(PAGE);
		} else if (pathname === "/scripted.svg" || pathname === "/picture.svg") {
			response.writeHead(200, { "content-type": "image/svg+xml" }).end(SVG);
		} else if (pathname === "/doc.pdf") {
			response.writeHead(200, { "content-type": "application/pdf" }).end(PDF);
		} else {
			response.writeHead(404).end();
		}
	});
	await new Promise(resolve => server.listen(0, "127.0.0.1", resolve));
	const directory = await mkdtemp(join(tmpdir(), "single-file-test-"));
	try {
		const outputPath = join(directory, "saved.html");
		const { stderr } = await execFileAsync(process.execPath, [
			"single-file-node.js", ...fastCaptureArgs, ...args, "http://localhost:" + server.address().port + "/", outputPath
		], { cwd: cliDirectory });
		// Firefox announces the request of the file of an <object> or an <embed> and never its end:
		// the page did not reach networkIdle, and each capture waited the 60 s of the load timeout
		// before saving the page with a warning (Firefox 162, 2026-12-18: 62 s per capture against
		// 2 s for a page without such an element). Every capture of this file holds four of them.
		assert.ok(!stderr.includes("did not reach"), "the page was captured after a load timeout: " + stderr);
		return await readFile(outputPath);
	} finally {
		await rm(directory, { recursive: true, force: true });
		await new Promise(resolve => server.close(resolve));
	}
}

function getElement(content, id) {
	const match = content.match(new RegExp("<(?:object|embed|a|img) id=\"?" + id + "\"?[^>]*>"));
	return match ? match[0] : "";
}

function getURL(element) {
	const match = element.match(/ (?:data|src)="?([^" >]+)/);
	return match ? match[1] : "";
}

function decodeDataURI(dataURI) {
	const index = dataURI.indexOf(",");
	return dataURI.substring(0, index).endsWith(";base64") ? Buffer.from(dataURI.substring(index + 1), "base64").toString("utf8") : decodeURIComponent(dataURI.substring(index + 1));
}

function assertClean(svg, label) {
	assert.ok(svg.includes("id=\"kept\""), "control: the SVG file of " + label + " was not saved: " + svg.slice(0, 200));
	assert.ok(!svg.includes("SCRIPT_MARKER"), "a script is left in the SVG file of " + label + ": " + svg);
	assert.ok(!/<(\w+:)?script|<(\w+:)?meta|onload/i.test(svg), "a script element, a refresh or an event attribute is left in the SVG file of " + label + ": " + svg);
}

test("the SVG file of an object or an embed is saved without its scripts", { timeout: TEST_TIMEOUT }, async () => {
	const content = (await save()).toString("utf8");
	for (const id of ["object", "embed", "shadowed", "encoded", "picture"]) {
		const element = getElement(content, id);
		assert.ok(element, "control: the element " + id + " is missing from the saved page");
		assert.match(getURL(element), /^data:image\/svg\+xml;base64,/, "the element " + id + " does not hold an SVG file: " + element.slice(0, 200));
		assertClean(decodeDataURI(getURL(element)), id);
	}
	assert.ok(!content.includes("SCRIPT_MARKER"), "a script is left in the saved page");
	assert.ok(!content.includes(Buffer.from(SCRIPT).toString("base64").slice(0, 16)), "an encoded script is left in the saved page");
	assert.equal(decodeDataURI(getURL(getElement(content, "pdf"))), PDF, "the PDF was not kept as it was");

	const contentWithScripts = (await save(["--block-scripts=false"])).toString("utf8");
	assert.ok(decodeDataURI(getURL(getElement(contentWithScripts, "object"))).includes("SCRIPT_MARKER"), "control: the script is not kept when the scripts of the page are");
});

test("an archive stores the SVG file of an object or an embed without its scripts", { timeout: TEST_TIMEOUT }, async () => {
	const data = await save(["--compress-content"]);
	configure({ useWebWorkers: false });
	const entries = await new ZipReader(new Uint8ArrayReader(new Uint8Array(data))).getEntries();
	const files = new Map(await Promise.all(entries.filter(entry => !entry.directory).map(async entry => [entry.filename, new TextDecoder().decode(await entry.getData(new Uint8ArrayWriter()))])));
	const content = files.get("index.html");
	assert.ok(content, "control: the archive holds no index.html");
	for (const id of ["object", "embed", "shadowed", "picture"]) {
		const name = getURL(getElement(content, id));
		assert.match(name, /\.svg$/, "the element " + id + " does not point at an SVG file: " + getElement(content, id));
		assert.ok(files.has(name), "the file " + name + " of the element " + id + " is not in the archive");
		assertClean(files.get(name), id);
	}
	assertClean(decodeDataURI(getURL(getElement(content, "encoded"))), "encoded");
	const scriptedFiles = Array.from(files).filter(([name, text]) => !name.startsWith("http") && text.includes("SCRIPT_MARKER")).map(([name]) => name);
	assert.deepEqual(scriptedFiles, [], "a script is left in the archive");
	const pdfName = getURL(getElement(content, "pdf"));
	assert.match(pdfName, /\.pdf$/, "the PDF is not stored as a PDF");
	assert.equal(files.get(pdfName), PDF, "the PDF was not kept as it was");
});

test("a rule selecting a link by its URL still selects it in the saved page", { timeout: TEST_TIMEOUT }, async () => {
	const content = (await save()).toString("utf8");
	const marker = getElement(content, "home").match(/data-sf-url-selector="?([^" >]+)/);
	assert.ok(marker, "the link carries no marker: " + getElement(content, "home"));
	const rule = content.match(/([^{}]*)\{color:rgb\(1,\s*2,\s*3\)/);
	assert.ok(rule, "control: the rule is missing from the saved page");
	assert.ok(rule[1].includes("[data-sf-url-selector~=\"" + marker[1].split(" ")[0] + "\"]") || rule[1].includes("[data-sf-url-selector~=" + marker[1].split(" ")[0] + "]"), "the rule does not select the marker of the link: " + rule[1]);
});
