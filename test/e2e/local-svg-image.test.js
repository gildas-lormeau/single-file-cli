import { test } from "node:test";
import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import { promisify } from "node:util";
import { mkdtemp, readFile, writeFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { pathToFileURL } from "node:url";
import process from "node:process";
import { cliDirectory, fastCaptureArgs } from "../target.js";

// A local file has no declared type and an SVG image has no signature in its first bytes, so the
// SVG images of a local page were saved as "application/octet-stream" with Chromium, a type
// browsers refuse for an image: the saved page showed broken images. Firefox was not affected.

const execFileAsync = promisify(execFile);
const SVG_IMAGE = "<svg xmlns=\"http://www.w3.org/2000/svg\" width=\"50\" height=\"50\"><rect width=\"50\" height=\"50\" fill=\"blue\"/></svg>";

test("the SVG images of a local page are saved with their type", { timeout: 120000 }, async () => {
	const directory = await mkdtemp(join(tmpdir(), "single-file-test-"));
	try {
		await writeFile(join(directory, "image.svg"), SVG_IMAGE);
		await writeFile(join(directory, "upper.SVG"), SVG_IMAGE.replace("blue", "red"));
		await writeFile(join(directory, "background.svg"), SVG_IMAGE.replace("blue", "green"));
		const pagePath = join(directory, "page.html");
		await writeFile(pagePath, "<html><head><style>h1 { background-image: url(background.svg); }</style></head><body><h1>title</h1><img src=\"image.svg\"><img src=\"upper.SVG?version=1\"></body></html>");
		const outputPath = join(directory, "out.html");
		await execFileAsync(process.execPath, ["single-file-node.js", ...fastCaptureArgs, pathToFileURL(pagePath).href, outputPath], { cwd: cliDirectory });
		const content = await readFile(outputPath, "utf8");
		assert.equal((content.match(/data:image\/svg\+xml/g) || []).length, 3, "the SVG images were not all saved with their type");
		assert.ok(!content.includes("application/octet-stream"), "an image was saved without its type");
	} finally {
		await rm(directory, { recursive: true, force: true });
	}
});
