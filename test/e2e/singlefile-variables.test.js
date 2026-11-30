// SingleFile#1504: a saved page did not say which tool and which version saved it, and two versions
// do not save a page the same way. The {singlefile-name}, {singlefile-version} and {singlefile-url}
// template variables write it, in the infobar or in the filename.
//
// single-file-core cannot know the first two: it is a library, used by the extensions and by this
// tool, and what a user knows is the version of the tool. The tool says who it is in two options,
// and that is the part this test covers: the unit tests of core give the options by hand, so they
// pass whether the tool sets them or not.
//
// The values are read in the header comment of the page, where the infobar content is written after
// "info:" whether the infobar itself is included or not.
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
import { cliDirectory, fastCaptureArgs } from "../target.js";

const execFileAsync = promisify(execFile);
const BUNDLE = await readFile(join(cliDirectory, "lib", "single-file-bundle.js"), "utf8");
const SKIP = BUNDLE.includes("singlefile-version") ? false : "the pinned single-file-core does not carry the variables yet";
// The version the tool prints, read from where the tool under test reads it: a development build has
// a version of its own ("2.30.0-dev+fd26062"), which a constant of the test would not follow.
const { version } = await import(pathToFileURL(join(cliDirectory, "lib", "version.js")));

test("the template variables name the tool, its version and the website", { timeout: 120000, skip: SKIP }, async () => {
	const server = createServer((_, response) => response
		.writeHead(200, { "content-type": "text/html" })
		.end("<html><head><title>Variables</title></head><body>content</body></html>"));
	await new Promise(resolve => server.listen(0, "localhost", resolve));
	const directory = await mkdtemp(join(tmpdir(), "single-file-test-"));
	try {
		const outputPath = join(directory, "page.html");
		const url = "http://localhost:" + server.address().port + "/";
		const { stderr } = await execFileAsync(process.execPath, [
			"single-file-node.js", ...fastCaptureArgs, url, outputPath,
			"--infobar-template=[{singlefile-name}] [{singlefile-version}] [{singlefile-url}]"
		], { cwd: cliDirectory });
		let content;
		try {
			content = await readFile(outputPath, "utf8");
		} catch (error) {
			throw new Error("missing output file, stderr: " + stderr, { cause: error });
		}
		assert.match(version, /^\d+\.\d+\.\d+/);
		assert.ok(content.includes("info: [single-file-cli] [" + version + "] [https://www.getsinglefile.com]"),
			"header comment: " + content.slice(0, content.indexOf("-->")));
	} finally {
		await rm(directory, { recursive: true });
		server.close();
	}
});
