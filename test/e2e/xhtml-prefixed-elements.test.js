/* global URL */

// A page served as `application/xhtml+xml` is read by the XML parser, and its elements may carry a
// namespace prefix: `<svg:svg>` with `xmlns:svg` declared on the root. The saved page is an HTML
// file, read by the HTML parser, which knows no prefix. core wrote the name as it stood, so the
// saved page held an unknown element named `svg:svg` and the drawing was gone: 30x30 on the page,
// 0x18 in the saved page, measured in Chrome 158.
//
// That the element is drawn is something only a browser shows, so the check is made on the saved
// page reopened from its file: a script records the namespace and the box of the element there,
// and they must be the ones the page had. The plain `<svg>` next to it is the control: it is
// written as before and must stay drawn.
//
// The second test is about the style sheets of such a page. They reach the prefixed elements
// through `@namespace` rules (`s|rect`), which select on the namespace and not on the prefix
// written in the markup. Once the element is back in its namespace the same rules apply in the
// saved page, provided the `@namespace` rules are kept; a rule that did not apply on the page
// because of its namespace must not start to apply either.
//
// The fix shipped in single-file-core 1.21.1, so these run against the committed lib/ as well.

import { test } from "node:test";
import assert from "node:assert/strict";
import { createServer } from "node:http";
import { execFile } from "node:child_process";
import { promisify } from "node:util";
import { mkdtemp, readFile, writeFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { pathToFileURL } from "node:url";
import process from "node:process";
import { cliDirectory, fastCaptureArgs } from "../target.js";

const execFileAsync = promisify(execFile);
const TEST_TIMEOUT = 180000;
const XHTML_NAMESPACE_URI = "http://www.w3.org/1999/xhtml";
const SVG_NAMESPACE_URI = "http://www.w3.org/2000/svg";
const MATHML_NAMESPACE_URI = "http://www.w3.org/1998/Math/MathML";
const PAGE_START = "<?xml version=\"1.0\" encoding=\"UTF-8\"?>" +
	"<!DOCTYPE html PUBLIC \"-//W3C//DTD XHTML 1.0 Strict//EN\" \"http://www.w3.org/TR/xhtml1/DTD/xhtml1-strict.dtd\">" +
	"<html xmlns=\"" + XHTML_NAMESPACE_URI + "\" xmlns:svg=\"" + SVG_NAMESPACE_URI + "\" xmlns:m=\"" + MATHML_NAMESPACE_URI + "\">";
const PAGES = {
	"/drawn": PAGE_START + "<head><title>drawn</title></head><body>" +
		"<svg:svg id=\"prefixed\" width=\"30\" height=\"20\"><svg:rect id=\"prefixed-shape\" width=\"30\" height=\"20\" fill=\"red\"/></svg:svg>" +
		"<svg xmlns=\"" + SVG_NAMESPACE_URI + "\" id=\"plain\" width=\"40\" height=\"10\"><rect width=\"40\" height=\"10\" fill=\"green\"/></svg>" +
		"</body></html>",
	// `rect#other` has no prefix, so it selects in the default namespace, which the first rule
	// sets to XHTML: it matches no SVG element on the page
	"/styled": PAGE_START + "<head><title>styled</title><style type=\"text/css\">" +
		"@namespace url(" + XHTML_NAMESPACE_URI + ");" +
		"@namespace s url(" + SVG_NAMESPACE_URI + ");" +
		"@namespace mm url(" + MATHML_NAMESPACE_URI + ");" +
		"s|rect#shape{fill:rgb(0,128,0)}" +
		"rect#other{fill:rgb(1,2,3)}" +
		"mm|mi{color:rgb(9,9,9)}" +
		"</style></head><body>" +
		"<svg:svg width=\"30\" height=\"20\"><svg:rect id=\"shape\" width=\"10\" height=\"10\"/><svg:rect id=\"other\" width=\"10\" height=\"10\"/></svg:svg>" +
		"<m:math><m:mi id=\"identifier\">x</m:mi></m:math>" +
		"</body></html>"
};
const DRAWN_PROBE = "const probe={contentType:document.contentType};" +
	"[\"prefixed\",\"prefixed-shape\",\"plain\"].forEach(id=>{const element=document.getElementById(id);" +
	"if(element){const box=element.getBoundingClientRect();probe[id]=element.namespaceURI+\" \"+box.width+\"x\"+box.height;}});";
const STYLED_PROBE = "const probe={contentType:document.contentType};" +
	"[[\"shape\",\"fill\"],[\"other\",\"fill\"],[\"identifier\",\"color\"]].forEach(([id,property])=>{const element=document.getElementById(id);" +
	"if(element){probe[id]=getComputedStyle(element).getPropertyValue(property);}});";
const EXPECTED_DRAWN_PROBE = {
	prefixed: SVG_NAMESPACE_URI + " 30x20",
	"prefixed-shape": SVG_NAMESPACE_URI + " 30x20",
	plain: SVG_NAMESPACE_URI + " 40x10"
};
const EXPECTED_STYLED_PROBE = {
	shape: "rgb(0, 128, 0)",
	other: "rgb(0, 0, 0)",
	identifier: "rgb(9, 9, 9)"
};

test("an element written with a namespace prefix in an XHTML page is drawn in the saved page", { timeout: TEST_TIMEOUT }, async () => {
	const { saved, reopened } = await captureAndReopen("/drawn", DRAWN_PROBE);
	assert.deepEqual(getProbe(saved, "page"), { contentType: "application/xhtml+xml", ...EXPECTED_DRAWN_PROBE }, "the fixture is not the XHTML page the test is about");
	assert.deepEqual(getProbe(reopened, "saved"), { contentType: "text/html", ...EXPECTED_DRAWN_PROBE });
});

test("the rules selecting prefixed elements by namespace apply in the saved page as on the page", { timeout: TEST_TIMEOUT }, async () => {
	const { saved, reopened } = await captureAndReopen("/styled", STYLED_PROBE);
	assert.deepEqual(getProbe(saved, "page"), { contentType: "application/xhtml+xml", ...EXPECTED_STYLED_PROBE }, "the fixture is not the XHTML page the test is about");
	assert.deepEqual(getProbe(reopened, "saved"), { contentType: "text/html", ...EXPECTED_STYLED_PROBE });
});

// what a browser script wrote on the body, under a name of its own for each pass: the reopened
// page carries both, and one attribute would let a script that did not run pass for a script that
// measured the same thing
function getProbe(html, name) {
	const match = html.match(new RegExp("data-" + name + "-probe=(?:\"([^\"]*)\"|'([^']*)')"));
	return match && JSON.parse((match[1] || match[2]).replace(/&quot;/g, "\""));
}

async function captureAndReopen(pathname, probe) {
	const server = createServer((request, response) => {
		const page = PAGES[new URL(request.url, "http://localhost").pathname];
		if (page) {
			response.writeHead(200, { "content-type": "application/xhtml+xml", "cache-control": "no-store" }).end(page);
		} else {
			response.writeHead(404).end();
		}
	});
	await new Promise(resolve => server.listen(0, "localhost", resolve));
	const directory = await mkdtemp(join(tmpdir(), "single-file-test-"));
	try {
		const savedPath = join(directory, "saved.html");
		const reopenedPath = join(directory, "reopened.html");
		await runCli(["http://localhost:" + server.address().port + pathname, savedPath, "--browser-script", await writeProbe(directory, "page", probe)]);
		await runCli([pathToFileURL(savedPath).href, reopenedPath, "--browser-script", await writeProbe(directory, "saved", probe)]);
		return { saved: await readFile(savedPath, "utf-8"), reopened: await readFile(reopenedPath, "utf-8") };
	} finally {
		await rm(directory, { recursive: true });
		server.close();
	}
}

async function writeProbe(directory, name, probe) {
	const scriptPath = join(directory, "probe-" + name + ".js");
	await writeFile(scriptPath, "addEventListener(\"load\",()=>{" + probe + "document.body.setAttribute(\"data-" + name + "-probe\",JSON.stringify(probe));});");
	return scriptPath;
}

function runCli(args) {
	return execFileAsync(process.execPath, ["single-file-node.js", ...fastCaptureArgs, ...args], { cwd: cliDirectory });
}
