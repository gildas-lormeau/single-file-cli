/*
 * Copyright 2010-2025 Gildas Lormeau
 * contact : gildas.lormeau <at> gmail.com
 * 
 * This file is part of SingleFile.
 *
 *   The code in this file is free software: you can redistribute it and/or 
 *   modify it under the terms of the GNU Affero General Public License 
 *   (GNU AGPL) as published by the Free Software Foundation, either version 3
 *   of the License, or (at your option) any later version.
 * 
 *   The code in this file is distributed in the hope that it will be useful, 
 *   but WITHOUT ANY WARRANTY; without even the implied warranty of 
 *   MERCHANTABILITY or FITNESS FOR A PARTICULAR PURPOSE. See the GNU Affero 
 *   General Public License for more details.
 *
 *   As additional permission under GNU AGPL version 3 section 7, you may 
 *   distribute UNMODIFIED VERSIONS OF THIS file without the copy of the GNU 
 *   AGPL normally required by section 4, provided you include this license 
 *   notice and a URL through which recipients can access the Corresponding 
 *   Source.
 */

/* global setTimeout, clearTimeout, fetch, URL, Headers */

import { Buffer } from "node:buffer";
import { Deno, isDeno, path } from "./deno-polyfill.js";

const ABORT_EVENT = "abort";
const HTTP_PROTOCOLS = ["http:", "https:"];
const HTTPS_PROTOCOL = "https:";
const REFERRER_POLICY_HEADER_NAME = "referrer-policy";
const DEFAULT_REFERRER_POLICY = "strict-origin-when-cross-origin";
const RELAXING_REFERRER_POLICIES = ["unsafe-url", "no-referrer-when-downgrade", "origin-when-cross-origin"];
const REFERRER_POLICIES = {
	"no-referrer": () => "",
	"no-referrer-when-downgrade": ({ documentUrl, downgrade }) => downgrade ? "" : documentUrl,
	"origin": ({ origin }) => origin,
	"origin-when-cross-origin": ({ documentUrl, origin, crossOrigin }) => crossOrigin ? origin : documentUrl,
	"same-origin": ({ documentUrl, crossOrigin }) => crossOrigin ? "" : documentUrl,
	"strict-origin": ({ origin, downgrade }) => downgrade ? "" : origin,
	"strict-origin-when-cross-origin": ({ documentUrl, origin, crossOrigin, downgrade }) => {
		if (downgrade) {
			return "";
		}
		return crossOrigin ? origin : documentUrl;
	},
	"unsafe-url": ({ documentUrl }) => documentUrl
};
const FILE_PROTOCOL = "file:";
const SVG_FILE_TEST = /\.svg$/i;
const SVG_CONTENT_TYPE = "image/svg+xml";
const REDIRECT_STATUSES = [301, 302, 303, 307, 308];
const LOCATION_HEADER_NAME = "location";
const MANUAL_REDIRECT_MODE = "manual";
// the limit of the Fetch standard
const MAX_REDIRECT_COUNT = 20;
const REDIRECT_PROTOCOL_ERROR_MESSAGE = "Redirection to a URL that is not HTTP";
const REDIRECT_COUNT_ERROR_MESSAGE = "Too many redirections";
const HTTP_PROTOCOL_TEST = /^https?:$/;
const ALL_HTTP_HEADER_ORIGINS = "*";
const WWW_HOSTNAME_PREFIX = /^www\./;
const PROXY_NOT_APPLIED_ERROR_MESSAGE = "--http-proxy-server is not applied to the requests made outside the browser on Node.js, the request was not sent";
const proxyClients = new Map();

export {
	fetchWithFileSupport as fetch,
	fetchWithHttpHeaderOrigins,
	getHttpHeaders,
	createHttpHeaderOrigins,
	addPageHttpHeaderOrigin,
	hasHttpHeaderOrigins,
	isLocalFileFetchAllowed,
	waitForTimeout,
	shortenCommandError,
	getMessageSizeLimitHint,
	arrayBufferToBase64,
	base64ToUint8Array,
	getAlternativeUrl,
	getReferer,
	getReferrerPolicy,
	getDocumentReferrerPolicy,
	getDocumentHeaderReferrerPolicy,
	getProxyFetchOptions
};

// the browser got the proxy at launch, so a request made outside the browser leaves the machine
// directly unless it gets the same proxy here. Deno takes one per request through a client;
// Node has no per-request proxy without a dependency, and its process-wide one is read at
// bootstrap, so the request is refused rather than sent around the proxy the user configured
function getProxyFetchOptions(options) {
	if (!options.httpProxyServer) {
		return {};
	}
	if (!isDeno) {
		throw new Error(PROXY_NOT_APPLIED_ERROR_MESSAGE);
	}
	const url = options.httpProxyServer.includes("://") ? options.httpProxyServer : "http://" + options.httpProxyServer;
	const key = JSON.stringify([url, options.httpProxyUsername, options.httpProxyPassword]);
	let client = proxyClients.get(key);
	if (!client) {
		const proxy = { url };
		if (options.httpProxyUsername !== undefined || options.httpProxyPassword !== undefined) {
			proxy.basicAuth = { username: options.httpProxyUsername || "", password: options.httpProxyPassword || "" };
		}
		client = globalThis.Deno.createHttpClient({ proxy });
		proxyClients.set(key, client);
	}
	return { client };
}

function getReferer(url, documentUrl, referrerPolicy, { disallowCrossSiteRelaxing } = {}) {
	let documentLocation, location;
	try {
		documentLocation = new URL(documentUrl);
		location = new URL(url, documentUrl);
	} catch {
		return "";
	}
	if (!HTTP_PROTOCOLS.includes(documentLocation.protocol) || !HTTP_PROTOCOLS.includes(location.protocol)) {
		return "";
	}
	documentLocation.hash = "";
	documentLocation.username = "";
	documentLocation.password = "";
	let policy = getReferrerPolicy(referrerPolicy);
	if (disallowCrossSiteRelaxing && RELAXING_REFERRER_POLICIES.includes(policy) &&
		(location.protocol != documentLocation.protocol || location.hostname != documentLocation.hostname)) {
		policy = DEFAULT_REFERRER_POLICY;
	}
	return REFERRER_POLICIES[policy]({
		documentUrl: documentLocation.href,
		origin: documentLocation.origin + "/",
		crossOrigin: location.origin != documentLocation.origin,
		downgrade: documentLocation.protocol == HTTPS_PROTOCOL && location.protocol != HTTPS_PROTOCOL
	});
}

function getReferrerPolicy(referrerPolicy) {
	let policy = DEFAULT_REFERRER_POLICY;
	String(referrerPolicy || "").split(",").forEach(value => {
		value = value.trim().toLowerCase();
		if (REFERRER_POLICIES[value]) {
			policy = value;
		}
	});
	return policy;
}

function getDocumentReferrerPolicy(documentUrl, documentInfo, metaReferrerPolicy) {
	const policies = [];
	if (documentInfo && documentInfo.referrerPolicy && isSameDocument(documentUrl, documentInfo.url)) {
		policies.push(documentInfo.referrerPolicy);
	}
	if (metaReferrerPolicy) {
		policies.push(metaReferrerPolicy);
	}
	return policies.join(",");
}

function getDocumentHeaderReferrerPolicy(headers) {
	return (headers || [])
		.filter(header => header.name.toLowerCase() == REFERRER_POLICY_HEADER_NAME)
		.map(header => header.value)
		.join(",");
}

function isSameDocument(documentUrl, url) {
	try {
		const documentLocation = new URL(documentUrl);
		const location = new URL(url);
		documentLocation.hash = "";
		location.hash = "";
		return documentLocation.href == location.href;
	} catch {
		return false;
	}
}

// The fetch made outside the browser reads local files, which the browser itself refuses to a
// web page. Without this test, a page served over HTTP that referenced "file:///etc/hosts" as an
// image got the content of the file embedded in its saved copy (measured with both engines), so
// whoever received the saved page received the file. A local file is read only when the page
// given to the tool is a local file, and when neither the document asking for it (a frame of that
// page can come from the web) nor the stylesheet referencing it was served over HTTP. The URLs are
// parsed because the scheme is case-insensitive and "file:/path" is a file URL too.
function isLocalFileFetchAllowed(url, { pageUrl, documentUrl, stylesheetURL } = {}) {
	if (getProtocol(url) != FILE_PROTOCOL) {
		return true;
	}
	return getProtocol(pageUrl) == FILE_PROTOCOL &&
		!HTTP_PROTOCOL_TEST.test(getProtocol(documentUrl)) &&
		!HTTP_PROTOCOL_TEST.test(getProtocol(stylesheetURL));
}

// The headers of --http-header often carry a token. They used to go to every host the page loads
// resources from, and the page chooses those hosts: a third-party host received an Authorization
// header meant for the site (seen in the log of a test server, from the browser and from the fetch
// made outside it). They are now sent to the origin of the page only. When the page is redirected,
// they follow it to the same host with or without "www.", over the same protocol or from http to
// https, which is what a site does to reach its canonical address; a redirection to any other
// host, a login provider for instance, goes without them (curl drops Authorization in that case
// too). --http-header-origin replaces that rule with a list of origins, and "*" in it brings back
// the headers sent to every host.
function hasHttpHeaderOrigins(options) {
	return Boolean(options.httpHeaders) && !(options.httpHeaderOrigins || []).includes(ALL_HTTP_HEADER_ORIGINS);
}

// the state of one capture: the origins of the page are only known while it loads
function createHttpHeaderOrigins(options) {
	const listedOrigins = options.httpHeaderOrigins || [];
	if (listedOrigins.includes(ALL_HTTP_HEADER_ORIGINS)) {
		return { all: true, origins: new Set() };
	}
	if (listedOrigins.length) {
		return { origins: new Set(listedOrigins) };
	}
	const pageOrigin = getHttpOrigin(options.url);
	return { origins: new Set(pageOrigin ? [pageOrigin] : []), pageUrl: options.url };
}

// called with each URL the document of the page is redirected to
function addPageHttpHeaderOrigin(httpHeaderOrigins, url) {
	if (httpHeaderOrigins.pageUrl && isCanonicalRedirection(httpHeaderOrigins.pageUrl, url)) {
		httpHeaderOrigins.origins.add(new URL(url).origin);
	}
}

// the port is compared as it is written: it is empty for the default port of each protocol, so
// http://example.com and https://www.example.com match, and a service on another port does not
function isCanonicalRedirection(pageUrl, redirectUrl) {
	try {
		const page = new URL(pageUrl);
		const redirect = new URL(redirectUrl);
		return HTTP_PROTOCOL_TEST.test(page.protocol) &&
			(redirect.protocol == page.protocol || redirect.protocol == HTTPS_PROTOCOL) &&
			redirect.port == page.port &&
			redirect.hostname.replace(WWW_HOSTNAME_PREFIX, "") == page.hostname.replace(WWW_HOSTNAME_PREFIX, "");
	} catch {
		return false;
	}
}

// a local file or a data: URL has the opaque origin "null", which must never match another one
function getHttpOrigin(url) {
	try {
		const { protocol, origin } = new URL(url);
		return HTTP_PROTOCOL_TEST.test(protocol) ? origin : undefined;
	} catch {
		return;
	}
}

function getHttpHeaders(url, options, httpHeaderOrigins) {
	if (!options.httpHeaders) {
		return;
	}
	if (!httpHeaderOrigins.all) {
		const origin = getHttpOrigin(url);
		if (!origin || !httpHeaderOrigins.origins.has(origin)) {
			return;
		}
	}
	return options.httpHeaders;
}

// fetch follows the redirections itself and sends the same headers at each step, so a listed
// origin answering 302 would hand the headers to the host it redirects to. The redirections are
// followed here instead, the headers being computed again for each URL. Only HTTP redirections
// are followed: this function reads local files, which a server must not be able to point to.
async function fetchWithHttpHeaderOrigins(url, fetchOptions, getHeaders) {
	for (let redirectCount = 0; redirectCount <= MAX_REDIRECT_COUNT; redirectCount++) {
		const response = await fetchWithFileSupport(url, Object.assign({}, fetchOptions, { headers: getHeaders(url), redirect: MANUAL_REDIRECT_MODE }));
		const location = REDIRECT_STATUSES.includes(response.status) && response.headers.get(LOCATION_HEADER_NAME);
		if (!location) {
			return response;
		}
		if (response.body) {
			await response.body.cancel();
		}
		const redirectUrl = new URL(location, url);
		if (!HTTP_PROTOCOL_TEST.test(redirectUrl.protocol)) {
			throw new Error(REDIRECT_PROTOCOL_ERROR_MESSAGE);
		}
		url = redirectUrl.href;
	}
	throw new Error(REDIRECT_COUNT_ERROR_MESSAGE);
}

function getProtocol(url) {
	try {
		return new URL(url).protocol;
	} catch {
		return "";
	}
}

async function fetchWithFileSupport(url, fetchOptions = {}) {
	const isFileUrl = url.startsWith("file://");
	if (!isFileUrl) {
		return await fetch(url, fetchOptions);
	}
	const isSVGFile = SVG_FILE_TEST.test(new URL(url).pathname);
	if (isDeno) {
		const response = await fetch(url, fetchOptions);
		return isSVGFile ? new globalThis.Response(response.body, { status: response.status, headers: { ...Object.fromEntries(response.headers), "content-type": SVG_CONTENT_TYPE } }) : response;
	}
	const { readFile } = Deno;
	try {
		const fileData = await readFile(await path.fromFileUrl(url));
		return createFileResponse(fileData, 200);
	} catch {
		return createFileResponse(new ArrayBuffer(0), 404);
	}

	// A file has no declared type, and none is given here for one that was read: with
	// "application/octet-stream", the stylesheets of a local page were refused as not being text
	// and the page was saved without them (Chromium on Node.js; Deno, whose fetch reads the file
	// itself, declares no type and saved them). The type is then deduced from the use of the
	// resource and from its content, as it is on Deno. An SVG file is the exception, on both: its
	// first bytes do not identify it, and it was saved as an image no browser displays.
	function createFileResponse(data, status) {
		const isError = status === 404;
		const headers = new Headers({ "content-length": data.length ? data.length.toString() : "0" });
		if (isError) {
			headers.set("content-type", "text/plain");
		} else if (isSVGFile) {
			headers.set("content-type", SVG_CONTENT_TYPE);
		}
		return {
			status,
			headers,
			arrayBuffer: () => data.buffer || data
		};
	}
}

function waitForTimeout(abortSignal, maxDelay, errorMessage, errorCode) {
	return new Promise((resolve, reject) => {
		abortSignal.addEventListener(ABORT_EVENT, onAbort);
		const timeoutId = setTimeout(() => {
			abortSignal.removeEventListener(ABORT_EVENT, onAbort);
			const error = new Error(errorMessage);
			error.code = errorCode;
			reject(error);
		}, maxDelay);

		// the promise must stay pending on abort: the abort fires after the
		// Promise.race around this timeout has settled, and settling here would
		// either make the race winner destructure undefined or raise an
		// unhandled rejection
		function onAbort() {
			abortSignal.removeEventListener(ABORT_EVENT, onAbort);
			clearTimeout(timeoutId);
		}
	});
}

// simple-cdp ends the message of an error with the parameters of the command, and those of the
// capture hold the whole injected script: 75 KB were displayed for a connection that was closed
function shortenCommandError(error) {
	const MAX_MESSAGE_LENGTH = 1000;
	const COMMAND_PARAMETERS_TEST = /( when calling [\w.]+)\([\s\S]*$/;
	if (error && error.message && error.message.length > MAX_MESSAGE_LENGTH) {
		error.message = error.message.replace(COMMAND_PARAMETERS_TEST, "$1");
	}
}

// The page is sent in parts small enough for these versions, a screenshot and a PDF file cannot be
// (https://github.com/nodejs/undici/issues/4944). They are not excluded in the engines field: npm
// would install an older release of the tool instead, which fails on the pages as well
function getMessageSizeLimitHint(versions = getRuntimeVersions()) {
	const [major, minor, patch] = (versions.node || "").split(".").map(Number);
	const limited = !versions.deno && !versions.bun && (
		(major == 24 && (minor == 15 || minor == 16 || (minor == 14 && patch >= 1))) ||
		(major == 25 && (minor == 9 || (minor == 8 && patch >= 2))) ||
		(major == 26 && minor == 0));
	return limited ?
		`. Node.js ${versions.node} closes the connection to the browser when it receives more than 4 MiB at once, e.g. a large screenshot or PDF file: use a more recent version of Node.js` :
		"";
}

function getRuntimeVersions() {
	return globalThis.process ? globalThis.process.versions : {};
}

function arrayBufferToBase64(arrayBuffer) {
	return Buffer.from(arrayBuffer).toString("base64");
}

function base64ToUint8Array(base64) {
	return new Uint8Array(Buffer.from(base64, "base64"));
}

function getAlternativeUrl(url) {
	const alternativeUrl = new URL(url);
	if (!alternativeUrl.pathname.endsWith("/")) {
		alternativeUrl.pathname = alternativeUrl.pathname + "/";
	}
	return alternativeUrl.href;
}