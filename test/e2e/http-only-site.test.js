import { test } from "node:test";
import assert from "node:assert/strict";
import { createServer } from "node:http";
import { execFile } from "node:child_process";
import { promisify } from "node:util";
import { mkdtemp, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import process from "node:process";
import { cliDirectory, fastCaptureArgs, firefox } from "../target.js";

const execFileAsync = promisify(execFile);

// Chrome 159 fails the navigation to an http:// address of a public host name whose https side
// does not answer (net::ERR_BLOCKED_BY_CLIENT): where a person gets a warning page with a button
// to go on, a capture has nobody to click. http://info.cern.ch could not be saved for that reason.
// A local address is exempt, and so is a port other than 80, which is why the test maps the ports
// 80 and 443 of a public name to a server that only speaks http.
test("a site that only works over http is saved", {
	timeout: 120000,
	skip: firefox && "the host name is mapped with a Chromium switch, and Firefox does not refuse such a site"
}, async () => {
	const HOST_NAME = "http-only.example.com";
	const TEXT = "page of an http only site";
	const server = createServer((request, response) =>
		response.writeHead(200, { "content-type": "text/html" }).end("<!doctype html><title>http only</title><p>" + TEXT + "</p>"));
	await new Promise(resolve => server.listen(0, "127.0.0.1", resolve));
	const directory = await mkdtemp(join(tmpdir(), "single-file-test-"));
	try {
		const outputPath = join(directory, "out.html");
		const address = "127.0.0.1:" + server.address().port;
		const resolverRules = "MAP " + HOST_NAME + ":80 " + address + ", MAP " + HOST_NAME + ":443 " + address;
		await execFileAsync(process.execPath, [
			"single-file-node.js", ...fastCaptureArgs, "http://" + HOST_NAME + "/", outputPath,
			"--browser-args", JSON.stringify(["--host-resolver-rules=" + resolverRules])
		], { cwd: cliDirectory });
		const content = await readFile(outputPath, "utf8");
		assert.ok(content.includes(TEXT), "the page of the http only site was not saved");
	} finally {
		await rm(directory, { recursive: true });
		server.close();
	}
});
