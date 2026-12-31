import { test } from "node:test";
import assert from "node:assert/strict";
import { getPageDataScriptSource } from "../../lib/single-file-script.js";
import { shortenCommandError, getMessageSizeLimitHint } from "../../lib/cdp-client-util.js";

// Some versions of Node.js close the connection to the browser when a message is larger than 4 MiB,
// and every page above this size failed there (issue #221)
const MAX_MESSAGE_SIZE = 4 * 1024 * 1024;
const MAX_ENCODED_CHARACTER_SIZE = 6;

test("the page is sent in parts smaller than the limit of a message", async () => {
	const content = "é".repeat(5 * 1024 * 1024);
	const parts = [];
	globalThis.window = { singlefile: { getPageData: async () => ({ content }) } };
	globalThis.setTestPageData = part => parts.push(part);
	try {
		await getPageDataScriptSource({}, ["", "", "setTestPageData"]);
	} finally {
		delete globalThis.window;
		delete globalThis.setTestPageData;
	}
	assert.equal(parts.pop(), "", "the end of the page was not signalled");
	assert.ok(JSON.parse(parts.join("")).content === content, "the parts do not hold the page");
	assert.ok(parts.every(part => part.length && part.length * MAX_ENCODED_CHARACTER_SIZE < MAX_MESSAGE_SIZE), "a part can exceed the limit");
});

test("an error does not display the script injected by the command that failed", () => {
	const error = new Error("connection closed when calling Runtime.evaluate({\"expression\":\"" + "x(\n)".repeat(1000) + "\"})");
	shortenCommandError(error);
	assert.equal(error.message, "connection closed when calling Runtime.evaluate");
	const shortError = new Error("Cannot navigate to invalid URL when calling Page.navigate({\"url\":\"x\"})");
	shortenCommandError(shortError);
	assert.match(shortError.message, /\{"url":"x"\}/, "the parameters of a short message were removed");
});

test("the size limit is only mentioned for the versions of Node.js that have it", () => {
	["24.14.1", "24.15.0", "24.16.0", "25.8.2", "25.9.0", "26.0.0"].forEach(node => assert.match(getMessageSizeLimitHint({ node }), new RegExp("Node.js " + node)));
	["24.0.0", "24.14.0", "24.17.0", "25.8.1", "25.10.0", "26.1.0", "27.0.0"].forEach(node => assert.equal(getMessageSizeLimitHint({ node }), "", node));
	assert.equal(getMessageSizeLimitHint({ node: "24.15.0", deno: "2.9.10" }), "");
	assert.equal(getMessageSizeLimitHint({ node: "24.15.0", bun: "1.4.0" }), "");
	assert.equal(getMessageSizeLimitHint({}), "");
});
