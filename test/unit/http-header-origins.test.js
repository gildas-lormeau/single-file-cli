import { test } from "node:test";
import assert from "node:assert/strict";
import { createHttpHeaderOrigins, addPageHttpHeaderOrigin, getHttpHeaders } from "../../lib/cdp-client-util.js";

// The destinations of the headers of --http-header, see the comment above hasHttpHeaderOrigins in
// lib/cdp-client-util.js. The end-to-end tests hold the paths the headers take in each browser;
// the cases below are the redirections that cannot be served from one machine (https, the
// default ports, real host names).

const HEADERS = { authorization: "Bearer token" };

function getDestinations(options, redirections, urls) {
	options = Object.assign({ httpHeaders: HEADERS }, options);
	const httpHeaderOrigins = createHttpHeaderOrigins(options);
	redirections.forEach(url => addPageHttpHeaderOrigin(httpHeaderOrigins, url));
	return urls.filter(url => getHttpHeaders(url, options, httpHeaderOrigins));
}

test("the headers go to the origin of the page only by default", () => {
	assert.deepEqual(getDestinations({ url: "https://example.com/page" }, [], [
		"https://example.com/image.png",
		"https://example.com:8443/image.png",
		"http://example.com/image.png",
		"https://www.example.com/image.png",
		"https://cdn.example.com/image.png",
		"https://example.org/image.png",
		"data:text/plain,test",
		"file:///etc/hosts",
		"not a URL"
	]), ["https://example.com/image.png"]);
});

test("a page that is not served over HTTP has no origin to send the headers to", () => {
	assert.deepEqual(getDestinations({ url: "file:///tmp/page.html" }, [], ["file:///tmp/image.png", "https://example.com/image.png", "data:text/plain,test"]), []);
});

test("the headers follow the page to its canonical host and to no other", () => {
	const followed = (url, redirection) => getDestinations({ url }, [redirection], [redirection]).length == 1;
	assert.ok(followed("http://example.com/", "https://example.com/"), "from http to https");
	assert.ok(followed("https://example.com/", "https://www.example.com/"), "to the www. host");
	assert.ok(followed("https://www.example.com/", "https://example.com/"), "from the www. host");
	assert.ok(followed("http://example.com/", "https://www.example.com/home"), "to the www. host over https");
	assert.ok(followed("http://example.com:8080/", "http://www.example.com:8080/"), "to the www. host on the same port");
	assert.ok(!followed("https://example.com/", "http://example.com/"), "from https to http");
	assert.ok(!followed("https://example.com/", "https://login.example.com/"), "to another host of the site");
	assert.ok(!followed("https://example.com/", "https://example.org/"), "to another site");
	assert.ok(!followed("https://example.com/", "https://example.com.evil.test/"), "to a host that starts with the name of the page");
	assert.ok(!followed("https://example.com/", "https://wwwexample.com/"), "to a host that starts with www without the dot");
	assert.ok(!followed("https://example.com/", "https://example.com:8443/"), "to another port");
	assert.ok(!followed("http://example.com:8080/", "https://example.com/"), "from a port to the default one");
});

test("listed origins are the only destinations, and * is every host", () => {
	const urls = ["https://example.com/a", "https://api.example.com/a", "https://example.org/a"];
	assert.deepEqual(getDestinations({ url: "https://example.com/", httpHeaderOrigins: ["https://api.example.com"] }, ["https://www.example.com/"], [...urls, "https://www.example.com/a"]), ["https://api.example.com/a"]);
	assert.deepEqual(getDestinations({ url: "https://example.com/", httpHeaderOrigins: ["*"] }, [], urls), urls);
});
