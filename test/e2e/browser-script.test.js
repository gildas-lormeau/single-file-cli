// The injected script is one concatenation: the SingleFile bundle, then the scripts named by
// --browser-script, then the call that hands SingleFile its options and its fetch fallback. A
// throw anywhere in it stops the rest, and nothing reported it — the browser does not surface an
// exception raised by a preload script, and the only guard was "is `singlefile` defined", which is
// already true by then. So a script that threw produced a save that looked ordinary and was
// missing the fetch fallback the CLI installs for the resources the page itself cannot get.

import { test } from "node:test";
import assert from "node:assert/strict";
import { createServer } from "node:http";
import { execFile } from "node:child_process";
import { promisify } from "node:util";
import { mkdtemp, readFile, writeFile, rm } from "node:fs/promises";
import { existsSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import process from "node:process";
import { cliDirectory, fastCaptureArgs } from "../target.js";

const execFileAsync = promisify(execFile);
const TEST_TIMEOUT = 120000;

test("a browser script runs in the page it saves", { timeout: TEST_TIMEOUT }, async () => {
	const MARKER = "browser-script-marker";
	await withPage(async ({ url, directory }) => {
		const scriptPath = join(directory, "marker.js");
		await writeFile(scriptPath, "addEventListener(\"DOMContentLoaded\",()=>{" +
			"const marker=document.createElement(\"p\");marker.id=\"" + MARKER + "\";document.body.appendChild(marker);});");
		const outputPath = join(directory, "out.html");
		await execFileAsync(process.execPath, [
			"single-file-node.js", ...fastCaptureArgs, url, outputPath,
			"--browser-script", scriptPath
		], { cwd: cliDirectory });
		assert.match(await readFile(outputPath, "utf8"), new RegExp(MARKER));
	});
});

test("a browser script that throws fails the save instead of degrading it", { timeout: TEST_TIMEOUT }, async () => {
	const SCRIPT_ERROR_MESSAGE = "browser script boom";
	await withPage(async ({ url, directory }) => {
		const scriptPath = join(directory, "throwing.js");
		await writeFile(scriptPath, "throw new Error(\"" + SCRIPT_ERROR_MESSAGE + "\");");
		const outputPath = join(directory, "out.html");
		let exitCode = 0, stderr = "";
		try {
			await execFileAsync(process.execPath, [
				"single-file-node.js", ...fastCaptureArgs, url, outputPath,
				"--browser-script", scriptPath
			], { cwd: cliDirectory });
		} catch (error) {
			({ code: exitCode, stderr } = error);
		}
		assert.notEqual(exitCode, 0, "a save whose injected script threw was reported as a success");
		// the message the script threw is what says which script to look at: without it the
		// failure names the execution context and leaves the cause to be guessed
		assert.match(stderr, new RegExp(SCRIPT_ERROR_MESSAGE), "the failure does not name the error the script threw");
		assert.ok(!existsSync(outputPath), "a page was written for a save that failed");
	});
});

// The same concatenation swallowed code across file boundaries. The scripts were joined with "",
// and the initSingleFile call appended straight onto the last one, so a file whose final line was a
// // comment commented out whatever came next. It only bites when that file has no trailing newline,
// which is why it went unnoticed: an editor that adds one hides it completely. The last-file case
// failed loudly (initSingleFile never ran, "no valid SingleFile execution context"), but a file
// eating the NEXT script was silent — exit 0, a valid save, and one script quietly skipped.
test("a browser script ending in a comment does not swallow the next one", { timeout: TEST_TIMEOUT }, async () => {
	const MARKER = "second-script-marker";
	await withPage(async ({ url, directory }) => {
		const firstPath = join(directory, "first.js");
		const secondPath = join(directory, "second.js");
		// deliberately no trailing newline: that is the whole trigger
		await writeFile(firstPath, "globalThis.__first = 1; // a trailing comment");
		await writeFile(secondPath, "addEventListener(\"DOMContentLoaded\",()=>{" +
			"const marker=document.createElement(\"p\");marker.id=\"" + MARKER + "\";document.body.appendChild(marker);});\n");
		const outputPath = join(directory, "out.html");
		await execFileAsync(process.execPath, [
			"single-file-node.js", ...fastCaptureArgs, url, outputPath,
			"--browser-script", firstPath,
			"--browser-script", secondPath
		], { cwd: cliDirectory });
		assert.match(await readFile(outputPath, "utf8"), new RegExp(MARKER),
			"the first script's trailing comment swallowed the second one");
	});
});

test("a lone browser script ending in a comment still saves the page", { timeout: TEST_TIMEOUT }, async () => {
	await withPage(async ({ url, directory }) => {
		const scriptPath = join(directory, "only.js");
		await writeFile(scriptPath, "globalThis.__only = 1; // a trailing comment");
		const outputPath = join(directory, "out.html");
		await execFileAsync(process.execPath, [
			"single-file-node.js", ...fastCaptureArgs, url, outputPath,
			"--browser-script", scriptPath
		], { cwd: cliDirectory });
		assert.match(await readFile(outputPath, "utf8"), /<h1>page<\/h1>/,
			"the trailing comment reached the initSingleFile call");
	});
});

// A page calls its own functions, which a script running in the isolated world of SingleFile cannot
// replace (issue #206). The page also declares PATCHED with const: a script whose own names reached
// the globals of the page would stop it on a syntax error.
const PATCHED_PAGE = "<html><body><h1>page</h1><script>const PATCHED=document.title;" +
	"document.body.append(Object.assign(document.createElement(\"p\"),{textContent:\"result-\"+Math.max(1,2)}));</script></body></html>";
const PATCH_SCRIPT = "const PATCHED = \"patched\"; Math.max = () => PATCHED; // a trailing comment";

test("a main world script replaces the functions the page calls, in its frames too", { timeout: TEST_TIMEOUT }, async () => {
	const page = PATCHED_PAGE.replace("<h1>page</h1>", "<iframe src=\"/frame\"></iframe>");
	await withPage(async ({ url, directory }) => {
		const scriptPath = join(directory, "patch.js");
		await writeFile(scriptPath, PATCH_SCRIPT);
		const [content, isolatedContent] = await Promise.all([
			save(url, join(directory, "out.html"), "--browser-main-world-script", scriptPath),
			save(url, join(directory, "isolated.html"), "--browser-script", scriptPath)
		]);
		assert.equal(content.match(/result-patched/g)?.length, 2, "the script did not reach the page and its frame");
		assert.equal(isolatedContent.match(/result-2/g)?.length, 2, "the page is expected to be unchanged with --browser-script");
	}, request => request.url == "/frame" ? PATCHED_PAGE : page);
});

// such a frame is rendered in another process, where the script is registered separately
test("a main world script reaches a frame of another site", { timeout: TEST_TIMEOUT }, async () => {
	await withPage(async ({ url, directory }) => {
		const scriptPath = join(directory, "patch.js");
		await writeFile(scriptPath, PATCH_SCRIPT);
		const content = await save(url, join(directory, "out.html"), "--browser-main-world-script", scriptPath);
		assert.match(content, /result-patched/);
	}, request => request.url == "/frame" ? PATCHED_PAGE :
		"<html><body><iframe src=\"http://127.0.0.1:" + request.socket.localPort + "/frame\"></iframe></body></html>");
});

// the script was run before the one of SingleFile, which was not listening yet when the event API was
// asked for: the capture did not wait for the script, and it was never told about it (2.43.0)
test("a main world script uses the event API, and the capture waits for it", { timeout: TEST_TIMEOUT }, async () => {
	await withPage(async ({ url, directory }) => {
		const scriptPath = join(directory, "events.js");
		await writeFile(scriptPath, "dispatchEvent(new CustomEvent(\"single-file-user-script-init\"));" +
			"addEventListener(\"single-file-on-before-capture-request\", event => { event.preventDefault(); setTimeout(() => {" +
			"document.body.append(Object.assign(document.createElement(\"p\"), { textContent: \"added-before-capture\" }));" +
			"dispatchEvent(new CustomEvent(\"single-file-on-before-capture-response\")); }, 200); });");
		const content = await save(url, join(directory, "out.html"), "--browser-main-world-script", scriptPath);
		assert.match(content, /added-before-capture/);
	});
});

test("a main world script that throws or cannot be parsed fails the save", { timeout: TEST_TIMEOUT }, async () => {
	await withPage(async ({ url, directory }) => {
		await Promise.all([
			["throwing", "throw new Error(\"main world boom\");", /--browser-main-world-script failed: Error: main world boom/],
			["invalid", "const = 1;", /--browser-main-world-script failed: it did not run, check its syntax/]
		].map(async ([name, source, message]) => {
			const scriptPath = join(directory, name + ".js");
			const outputPath = join(directory, name + ".html");
			await writeFile(scriptPath, source);
			await assert.rejects(save(url, outputPath, "--browser-main-world-script", scriptPath), ({ stderr }) => message.test(stderr));
			assert.ok(!existsSync(outputPath), "a page was written for a save that failed");
		}));
	});
});

async function save(url, outputPath, ...args) {
	await execFileAsync(process.execPath, ["single-file-node.js", ...fastCaptureArgs, url, outputPath, ...args], { cwd: cliDirectory });
	return await readFile(outputPath, "utf8");
}

async function withPage(run, getPage = () => "<html><body><h1>page</h1></body></html>") {
	const server = createServer((request, response) =>
		response.writeHead(200, { "content-type": "text/html" }).end(getPage(request)));
	await new Promise(resolve => server.listen(0, "127.0.0.1", resolve));
	const directory = await mkdtemp(join(tmpdir(), "single-file-test-"));
	try {
		await run({ url: "http://localhost:" + server.address().port + "/", directory });
	} finally {
		await rm(directory, { recursive: true, force: true });
		server.close();
	}
}
