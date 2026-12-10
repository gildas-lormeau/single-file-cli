/* global URL */

// What a script kept in a saved page (--block-scripts=false) needs to still run there, fixed in
// single-file-core 1.28.0 and measured in Chrome 158 and Firefox 161 (2026-12-10).
//
// - A script is saved as a data: URI. One that is not UTF-8 (here the page says Shift_JIS in its
//   HTTP header only, and the script has no charset of its own) kept its bytes while the saved page
//   is UTF-8, so its strings were garbled when the saved page ran it. It is converted to UTF-8, which
//   needs the encoding the browser gave to the document: only a browser shows that part.
// - An inline script was written with every "</" escaped as "<\/". In a regular expression that
//   follows a "<" (1</a/.test(x)), the backslash changes the program: a syntax error, and the script
//   did not run. Only "</script" is escaped.
//
// The second case is read by saving the saved page again: the script counts its runs on the body,
// so the count goes from 1 to 2 when it runs in the saved page and stays at 1 when it cannot.

import { test } from "node:test";
import assert from "node:assert/strict";
import { createServer } from "node:http";
import { execFile } from "node:child_process";
import { promisify } from "node:util";
import { mkdtemp, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { pathToFileURL } from "node:url";
import process from "node:process";
import { Buffer } from "node:buffer";
import { cliDirectory, fastCaptureArgs } from "../target.js";

const execFileAsync = promisify(execFile);
const TEST_TIMEOUT = 180000;
const TEXT = "日本語";
// "日本語" in Shift_JIS
const SHIFT_JIS_TEXT = Buffer.from([0x93, 0xFA, 0x96, 0x7B, 0x8C, 0xEA]);
const CHARSET_PAGE = "<html><head><title>charset</title></head><body><p id=\"text\"></p><script src=\"text.js\"></script></body></html>";
const CHARSET_SCRIPT = Buffer.concat([Buffer.from("document.getElementById(\"text\").textContent = \""), SHIFT_JIS_TEXT, Buffer.from("\";")]);
const REGEXP_PAGE = "<html><head><title>regexp</title></head><body><p>text</p>" +
	"<script>document.body.dataset.compared = 1</a/.test(\"a\"); document.body.dataset.runs = Number(document.body.dataset.runs || 0) + 1;</script></body></html>";

let capturePromise;

test("a script in the encoding of its page is saved in UTF-8", { timeout: TEST_TIMEOUT }, async () => {
	const { charsetPage } = await getCaptureResult();
	const source = /<script[^>]*src="?data:[^,]*;base64,([A-Za-z0-9+/=]+)/.exec(charsetPage);
	assert.ok(source, "the saved page must carry the script as a base64 data URI");
	assert.ok(Buffer.from(source[1], "base64").toString("utf-8").includes(TEXT), "the script does not hold its text in UTF-8");
});

// the control: the text the script wrote in the live page is saved, so the page was read as
// Shift_JIS and the script ran before the capture
test("the text written by the script in the live page is saved", { timeout: TEST_TIMEOUT }, async () => {
	const { charsetPage } = await getCaptureResult();
	assert.match(charsetPage, new RegExp("<p id=\"?text\"?>" + TEXT + "<"), "the live page did not show the text");
});

test("a regular expression after a comparison still runs in the saved page", { timeout: TEST_TIMEOUT }, async () => {
	const { regexpPage, reopenedPage } = await getCaptureResult();
	assert.equal(getRuns(regexpPage), "1", "the script must have run once in the live page");
	assert.equal(getRuns(reopenedPage), "2", "the script did not run in the saved page");
});

function getRuns(page) {
	const runs = /data-runs="?(\d+)/.exec(page);
	return runs ? runs[1] : "no count";
}

function getCaptureResult() {
	if (!capturePromise) {
		capturePromise = runCaptures();
	}
	return capturePromise;
}

async function runCaptures() {
	const server = createServer((request, response) => {
		const { pathname } = new URL(request.url, "http://localhost");
		if (pathname === "/charset.html") {
			response.writeHead(200, { "content-type": "text/html; charset=shift_jis" }).end(CHARSET_PAGE);
		} else if (pathname === "/text.js") {
			response.writeHead(200, { "content-type": "text/javascript" }).end(CHARSET_SCRIPT);
		} else if (pathname === "/regexp.html") {
			response.writeHead(200, { "content-type": "text/html" }).end(REGEXP_PAGE);
		} else {
			response.writeHead(404).end();
		}
	});
	await new Promise(resolve => server.listen(0, "localhost", resolve));
	const origin = "http://localhost:" + server.address().port;
	const directory = await mkdtemp(join(tmpdir(), "single-file-test-"));
	try {
		const charsetPath = join(directory, "charset.html"), regexpPath = join(directory, "regexp.html"), reopenedPath = join(directory, "reopened.html");
		await runCli([origin + "/charset.html", charsetPath, "--block-scripts=false"]);
		await runCli([origin + "/regexp.html", regexpPath, "--block-scripts=false"]);
		await runCli([pathToFileURL(regexpPath).href, reopenedPath, "--block-scripts=false"]);
		return {
			charsetPage: await readFile(charsetPath, "utf-8"),
			regexpPage: await readFile(regexpPath, "utf-8"),
			reopenedPage: await readFile(reopenedPath, "utf-8")
		};
	} finally {
		await rm(directory, { recursive: true });
		server.close();
	}
}

function runCli(args) {
	return execFileAsync(process.execPath, ["single-file-node.js", ...fastCaptureArgs, ...args], { cwd: cliDirectory });
}
