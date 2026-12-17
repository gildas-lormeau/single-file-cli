import { test } from "node:test";
import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import { promisify } from "node:util";
import { mkdtemp, readFile, writeFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { pathToFileURL } from "node:url";
import { Buffer } from "node:buffer";
import process from "node:process";
import { cliDirectory, fastCaptureArgs } from "../target.js";

// A local page saved with Chromium on Node.js lost its local stylesheets: the page cannot read
// them itself there, they are read outside the browser, and that read declared them as
// "application/octet-stream", which is refused for a stylesheet. Measured on a page with nine
// local images: the seven of the document were embedded, the two of the stylesheets were not,
// and no rule of the stylesheets was saved. Firefox and Deno were not affected.

const execFileAsync = promisify(execFile);
const IMAGE_CONTENT = "image of a local stylesheet 7c2e";
const IMPORTED_IMAGE_CONTENT = "image of an imported local stylesheet 91ab";

test("a local page is saved with its local stylesheets and what they reference", { timeout: 120000 }, async () => {
	const directory = await mkdtemp(join(tmpdir(), "single-file-test-"));
	try {
		await writeFile(join(directory, "image.bin"), IMAGE_CONTENT);
		await writeFile(join(directory, "imported-image.bin"), IMPORTED_IMAGE_CONTENT);
		await writeFile(join(directory, "imported.css"), "h2 { color: rgb(44, 55, 66); background-image: url(imported-image.bin); }");
		await writeFile(join(directory, "style.css"), "@import \"imported.css\";\nh1 { color: rgb(11, 22, 33); background-image: url(image.bin); }");
		const pagePath = join(directory, "page.html");
		await writeFile(pagePath, "<html><head><link rel=\"stylesheet\" href=\"style.css\"></head><body><h1>title</h1><h2>subtitle</h2></body></html>");
		const outputPath = join(directory, "out.html");
		await execFileAsync(process.execPath, ["single-file-node.js", ...fastCaptureArgs, pathToFileURL(pagePath).href, outputPath], { cwd: cliDirectory });
		const content = await readFile(outputPath, "utf8");
		assert.ok(/rgb\(11, ?22, ?33\)/.test(content), "the rules of the local stylesheet were not saved");
		assert.ok(/rgb\(44, ?55, ?66\)/.test(content), "the rules of the imported local stylesheet were not saved");
		assert.ok(content.includes(Buffer.from(IMAGE_CONTENT).toString("base64")), "the image of the local stylesheet was not embedded");
		assert.ok(content.includes(Buffer.from(IMPORTED_IMAGE_CONTENT).toString("base64")), "the image of the imported local stylesheet was not embedded");
	} finally {
		await rm(directory, { recursive: true, force: true });
	}
});
