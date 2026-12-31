/*
 * Copyright 2010-2026 Gildas Lormeau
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

/* global setTimeout, clearTimeout, URL, AbortController, TextDecoder, TextEncoder, window, btoa, ReadableStream, WritableStream */

import {
	launchFirefox,
	closeFirefox,
	hasFirefoxExited,
	getFirefoxOptions
} from "./firefox.js";
import { connect } from "./bidi.js";
import { brotliCompress, brotliDecompress, constants as zlibConstants } from "node:zlib";
import {
	BODY_ENCODING_DECODED,
	BODY_ENCODING_TEXT,
	MAX_BODY_SIZE,
	createTransport,
	recordBackendFetch,
	sha256,
	base64ToBytes,
	collectHandshakes,
	assembleManifest
} from "./manifest.js";
import {
	FETCH_FUNCTION_NAME,
	RESOLVE_FETCH_FUNCTION_NAME,
	REJECT_FETCH_FUNCTION_NAME,
	BROTLI_FUNCTION_NAME,
	RESOLVE_BROTLI_FUNCTION_NAME,
	SET_VIEWPORT_FUNCTION_NAME,
	RESOLVE_VIEWPORT_FUNCTION_NAME,
	SCRIPT_READY_PROPERTY_NAME,
	SCRIPT_ERROR_PROPERTY_NAME,
	MAIN_WORLD_SCRIPT_STATUS_EXPRESSION,
	getScriptSource,
	getMainWorldScriptSource,
	checkMainWorldScriptStatus,
	getHookScriptSource,
	getPageDataScriptSource,
	getPageOptions
} from "./single-file-script.js";
import {
	fetch,
	fetchWithHttpHeaderOrigins,
	getHttpHeaders,
	createHttpHeaderOrigins,
	addPageHttpHeaderOrigin,
	hasHttpHeaderOrigins,
	isLocalFileFetchAllowed,
	waitForTimeout,
	arrayBufferToBase64,
	getAlternativeUrl,
	getReferer,
	getDocumentReferrerPolicy,
	getDocumentHeaderReferrerPolicy,
	getProxyFetchOptions
} from "./cdp-client-util.js";
import { webStreamsPonyfill } from "./single-file-bundle.js";

const LOAD_TIMEOUT_ERROR = "ERR_LOAD_TIMEOUT";
const CAPTURE_TIMEOUT_ERROR = "ERR_CAPTURE_TIMEOUT";
const NETWORK_STATES = ["InteractiveTime", "networkIdle", "networkAlmostIdle", "load", "DOMContentLoaded"];
const NETWORK_IDLE_STATE = "networkIdle";
const NETWORK_ALMOST_IDLE_STATE = "networkAlmostIdle";
const LOAD_STATE = "load";
const DOM_CONTENT_LOADED_STATE = "DOMContentLoaded";
const INTERACTIVE_TIME_STATE = "InteractiveTime";
const MOBILE_VIEWPORT_WIDTH = 360;
const MOBILE_VIEWPORT_HEIGHT = 800;
const MOBILE_DEVICE_SCALE_FACTOR = 2;
const MAX_VIEWPORT_HEIGHT = 10000000;
const NETWORK_IDLE_DELAY = 500;
const NETWORK_ALMOST_IDLE_MAX_REQUESTS = 2;
const SINGLE_FILE_SANDBOX_NAME = "singlefile";
const CAPTURE_SCREENSHOT_FUNCTION_NAME = "captureScreenshot";
const PRINT_TO_PDF_FUNCTION_NAME = "printToPDF";
const SET_SCREENSHOT_FUNCTION_NAME = "setScreenshot";
const SET_PDF_FUNCTION_NAME = "setPDF";
const SET_PAGE_DATA_FUNCTION_NAME = "setPageData";
const SINGLE_FILE_GLOBAL_ASSIGNMENT = "globalThis.singlefile=window.singlefile=singlefile;";
const SERVER_CONNECT_TIMEOUT = 30000;
const SESSION_TIMEOUT = 120000;
const SERVER_SESSION_PATH = "/session";
const WEB_SOCKET_PROTOCOLS = { "http:": "ws:", "https:": "wss:" };
const BROWSER_EXITED_MAX_DELAY = 2000;
const USER_AGENT_HEADER_NAME = "user-agent";
const REFERER_HEADER_NAME = "referer";
const INCHES_TO_CENTIMETERS = 2.54;
const CONSOLE_LOG_TYPE = "console";
const CONSOLE_API_SOURCE = "console-api";
const JAVASCRIPT_SOURCE = "javascript";
const WARNING_LEVEL = "warning";
const WARN_LEVEL = "warn";
// subscribed on its own: a Firefox that does not know the event refuses the whole
// subscription it is part of
const NAVIGATION_COMMITTED_EVENT = "browsingContext.navigationCommitted";
const SESSION_EVENTS = [
	"browsingContext.contextCreated",
	"browsingContext.contextDestroyed",
	"browsingContext.navigationStarted",
	"browsingContext.navigationFailed",
	"browsingContext.domContentLoaded",
	"browsingContext.load",
	"network.beforeRequestSent",
	"network.responseStarted",
	"network.responseCompleted",
	"network.fetchError",
	"network.authRequired",
	"script.message"
];
const CONSOLE_EVENT = "log.entryAdded";
const RESPONSE_DATA_TYPE = "response";
const NETWORK_URL_PREFIXES = ["http:", "https:"];
const BASE64_BYTES_TYPE = "base64";
const LOCATION_HEADER_NAME = "location";
const SET_COOKIE_HEADER_NAME = "set-cookie";
const FIREFOX_ENGINE = "firefox";
const PROXY_AUTHENTICATION_REQUIRED_STATUS = 407;
const PROXY_AUTHENTICATE_HEADER_NAME = "proxy-authenticate";
const SERVER_AUTHENTICATE_HEADER_NAME = "www-authenticate";
const CONTENT_SECURITY_POLICY_HEADER_NAME = "content-security-policy";
const TRUSTED_TYPES_DIRECTIVE_NAMES = ["require-trusted-types-for", "trusted-types"];
const STRING_VALUE_TYPE = "string";
const NO_TIMEOUT = { timeout: 0 };

let session, browserInfo = {};

export {
	initialize,
	getPageData,
	closeBrowser
};

async function initialize(singleFileOptions) {
	let server;
	if (singleFileOptions.browserServer) {
		server = { url: getServerUrl(singleFileOptions.browserServer), timeout: SERVER_CONNECT_TIMEOUT };
	} else {
		server = await launchFirefox(getFirefoxOptions(singleFileOptions));
	}
	try {
		session = await connect(server.url, { timeout: server.timeout, isClosed: hasFirefoxExited });
		const { capabilities } = await session.send("session.new", {
			capabilities: {
				alwaysMatch: {
					acceptInsecureCerts: Boolean(singleFileOptions.browserIgnoreInsecureCerts)
				}
			}
		}, { timeout: SESSION_TIMEOUT });
		browserInfo = { userAgent: capabilities.userAgent, browserName: capabilities.browserName, browserVersion: capabilities.browserVersion };
	} catch (error) {
		await closeBrowser();
		throw error;
	}
}

function getServerUrl(browserServer) {
	const url = new URL(browserServer);
	if (WEB_SOCKET_PROTOCOLS[url.protocol]) {
		url.protocol = WEB_SOCKET_PROTOCOLS[url.protocol];
		if (url.pathname == "/") {
			url.pathname = SERVER_SESSION_PATH;
		}
	}
	return url.href;
}

async function closeBrowser() {
	const closing = Boolean(session);
	if (session) {
		let timeoutId;
		try {
			await Promise.race([
				session.send("browser.close"),
				new Promise(resolve => timeoutId = setTimeout(resolve, BROWSER_EXITED_MAX_DELAY))
			]);
		} catch {
			// ignored
		} finally {
			clearTimeout(timeoutId);
		}
		session.close();
		session = undefined;
	}
	await closeFirefox({ waitForExit: closing });
}

async function getPageData(options) {
	const blockedURLPatterns = (options.blockedURLPatterns || []).map(pattern => new RegExp(pattern));
	const pageContext = {
		options,
		consoleMessages: [],
		debugMessages: [],
		httpInfo: {},
		documentInfo: {},
		browserInfo,
		blockedURLPatterns,
		fetchAbortController: new AbortController(),
		listeners: [],
		preloadScripts: [],
		subscriptions: [],
		intercepts: [],
		transport: options.manifest ? createTransport() : undefined,
		pendingBodies: [],
		collectors: [],
		httpHeaderOrigins: createHttpHeaderOrigins(options)
	};
	let context;
	try {
		logData(["Creating tab"], pageContext);
		({ context } = await session.send("browsingContext.create", { type: "tab" }));
		pageContext.context = context;
		pageContext.contexts = new Set([context]);
		await setupSubscriptions(pageContext);
		setupContextTracking(pageContext);
		setupConsoleLogging(pageContext);
		await setupDeviceEmulation(pageContext);
		await setupNetwork(pageContext);
		if (options.manifest) {
			await setupTransportCapture(pageContext);
		}
		await setupScriptInjection(pageContext);
		const pageDataPromise = setupPageDataCapture(pageContext);
		setupFetchRequests(pageContext);
		await loadPage(pageContext);
		await checkSingleFileContext(pageContext);
		await capturePageData(pageContext);
		return await finalizePageData(pageDataPromise, pageContext);
	} catch (error) {
		attachDebugInfo(error, pageContext);
		throw error;
	} finally {
		logData(["Closing tab"], pageContext);
		pageContext.fetchAbortController.abort();
		await cleanup(pageContext);
		logData(["Finishing"], pageContext);
	}
}

async function setupSubscriptions({ options, context, subscriptions }) {
	const events = options.consoleMessagesFile ? SESSION_EVENTS.concat(CONSOLE_EVENT) : SESSION_EVENTS;
	const result = await session.send("session.subscribe", { events, contexts: [context] });
	if (result && result.subscription) {
		subscriptions.push(result.subscription);
	}
	try {
		const committedResult = await session.send("session.subscribe", { events: [NAVIGATION_COMMITTED_EVENT], contexts: [context] });
		if (committedResult && committedResult.subscription) {
			subscriptions.push(committedResult.subscription);
		}
	} catch {
		// ignored
	}
}

function setupContextTracking(pageContext) {
	const { contexts } = pageContext;
	listen(pageContext, "browsingContext.contextCreated", params => {
		if (params.parent && contexts.has(params.parent)) {
			contexts.add(params.context);
		}
	});
	listen(pageContext, "browsingContext.contextDestroyed", params => {
		if (params.context !== pageContext.context) {
			contexts.delete(params.context);
		}
	});
}

function getURLWithoutFragment(url) {
	return String(url).split("#")[0];
}

function isOwnContext(pageContext, params) {
	return params.context !== null && params.context !== undefined && pageContext.contexts.has(params.context);
}

function setupConsoleLogging(pageContext) {
	const { options, context, consoleMessages } = pageContext;
	if (options.consoleMessagesFile) {
		logData(["Enabling console messages"], pageContext);
		listen(pageContext, CONSOLE_EVENT, params => {
			if (params.source && params.source.context === context) {
				const callFrame = params.stackTrace && params.stackTrace.callFrames && params.stackTrace.callFrames[0];
				consoleMessages.push({
					source: params.type === CONSOLE_LOG_TYPE ? CONSOLE_API_SOURCE : JAVASCRIPT_SOURCE,
					level: params.level === WARN_LEVEL ? WARNING_LEVEL : params.level,
					text: params.text,
					url: callFrame && callFrame.url,
					line: callFrame && callFrame.lineNumber,
					column: callFrame && callFrame.columnNumber,
					timestamp: params.timestamp
				});
			}
		});
	}
}

async function setupDeviceEmulation(pageContext) {
	const { options, context } = pageContext;
	const viewportOptions = { context };
	const width = options.browserDeviceWidth || (options.browserMobileEmulation ? MOBILE_VIEWPORT_WIDTH : options.browserWidth);
	const height = options.browserDeviceHeight || (options.browserMobileEmulation ? MOBILE_VIEWPORT_HEIGHT : options.browserHeight);
	if (width && height) {
		viewportOptions.viewport = { width, height };
		pageContext.viewport = viewportOptions.viewport;
	}
	const devicePixelRatio = options.browserDeviceScaleFactor || (options.browserMobileEmulation ? MOBILE_DEVICE_SCALE_FACTOR : undefined);
	if (devicePixelRatio) {
		viewportOptions.devicePixelRatio = devicePixelRatio;
	}
	if (viewportOptions.viewport || viewportOptions.devicePixelRatio) {
		logData(["Emulating viewport", JSON.stringify(viewportOptions)], pageContext);
		await session.send("browsingContext.setViewport", viewportOptions);
	}
}

async function setupNetwork(pageContext) {
	const { options, context, blockedURLPatterns, intercepts } = pageContext;
	const hasBlockedURLPatterns = blockedURLPatterns.length > 0;
	const hasHttpHeaders = Boolean(options.httpHeaders) && Object.keys(options.httpHeaders).length > 0;
	const handleAuthRequests = Boolean(options.httpProxyUsername);
	const phases = [];
	if (hasBlockedURLPatterns || hasHttpHeaders) {
		phases.push("beforeRequestSent");
	}
	if (handleAuthRequests) {
		phases.push("authRequired");
	}
	if (phases.length) {
		const { intercept } = await session.send("network.addIntercept", { phases, contexts: [context] });
		intercepts.push(intercept);
	}
	await setupTrustedTypesRemoval(pageContext);
	if (handleAuthRequests) {
		const proxyAuthenticatedRequests = new Set();
		listen(pageContext, "network.authRequired", ignoringErrors(async params => {
			if (!params.isBlocked || !isOwnContext(pageContext, params)) {
				return;
			}
			const requestId = params.request.request;
			// The status alone does not tell who is asking: behind a proxy that has been answered,
			// Firefox 162 still reports 407 for the 401 of the server (the status of the earlier
			// challenge), and answering it sent the credentials of the proxy to that server in an
			// Authorization header, again and again (594 times in one capture). The headers are
			// those of the response being answered, so they tell the two challenges apart.
			//
			// Firefox 164 (Nightly, 2026-12-17) reports the whole earlier response for the 401 of
			// the server, headers and challenges of the proxy included: nothing in the event tells
			// the two apart any more, and the credentials went to the server 553 times in 40
			// seconds. Both events carry the same request, so the proxy is answered once per
			// request: a second challenge is the server asking, or the proxy refusing the
			// credentials it was just given, and neither is answered.
			const headerNames = params.response.headers.map(({ name }) => name.toLowerCase());
			if (params.response.status === PROXY_AUTHENTICATION_REQUIRED_STATUS && !proxyAuthenticatedRequests.has(requestId) &&
				headerNames.includes(PROXY_AUTHENTICATE_HEADER_NAME) && !headerNames.includes(SERVER_AUTHENTICATE_HEADER_NAME)) {
				proxyAuthenticatedRequests.add(requestId);
				logData(["Authenticating"], pageContext);
				await session.send("network.continueWithAuth", {
					request: requestId,
					action: "provideCredentials",
					credentials: { type: "password", username: options.httpProxyUsername, password: options.httpProxyPassword }
				});
			} else {
				// "default" leaves the challenge to the prompt of the browser, which nobody answers:
				// the capture then waited for the load timeout (61 s measured). Cancelling displays
				// the page the server sent with its 401, which is what Chromium does.
				await session.send("network.continueWithAuth", { request: requestId, action: "cancel" });
			}
		}, pageContext));
	}
	if (hasBlockedURLPatterns || hasHttpHeaders) {
		listen(pageContext, "network.beforeRequestSent", ignoringErrors(async params => {
			if (!params.isBlocked || !isOwnContext(pageContext, params)) {
				return;
			}
			const requestId = params.request.request;
			if (blockedURLPatterns.some(pattern => pattern.test(params.request.url))) {
				logData(["Blocking request", params.request.url], pageContext);
				await session.send("network.failRequest", { request: requestId });
			} else if (hasHttpHeaders && getHttpHeaders(params.request.url, options, pageContext.httpHeaderOrigins)) {
				// the event is raised again for each redirection, with the URL of that step
				await session.send("network.continueRequest", { request: requestId, headers: getMergedHeaders(params.request.headers, options.httpHeaders) });
			} else {
				await session.send("network.continueRequest", { request: requestId });
			}
		}, pageContext));
	}
	setupHttpInfoCapture(pageContext);
	if (options.browserCookies && options.browserCookies.length) {
		await setupCookies(pageContext);
	}
}

// SingleFile runs in a sandbox of WebDriver BiDi, which has the principal of the page: its Content
// Security Policy applies to it, and on a page enforcing Trusted Types the calls to DOMParser are
// refused ("Sink type mismatch violation blocked by CSP", no file saved; a frame enforcing them is
// saved empty). Firefox has no way to exempt the sandbox (browsingContext.setBypassCSP is not
// implemented, Mozilla bug 2017298; looked for in Firefox 162 and Nightly 164). Until Firefox 161
// the temporary profile switched Trusted Types off with dom.security.trusted_types.enabled, a
// preference that no longer exists in Firefox 162: the two tests of trusted-types.test.js failed
// the day that version was installed.
//
// The two directives are now removed from the policy the documents are served with, the rest of
// the policy is kept. As with the preference, the scripts of the page are not held to Trusted
// Types either. A policy given in a meta element is out of reach.
//
// A response is told apart by the intercept and not by its context: the document of a frame can
// answer before its context is known here, and a blocked response that is not continued never ends.
async function setupTrustedTypesRemoval(pageContext) {
	const { context, intercepts } = pageContext;
	const { intercept } = await session.send("network.addIntercept", { phases: ["responseStarted"], contexts: [context] });
	intercepts.push(intercept);
	listen(pageContext, "network.responseStarted", ignoringErrors(async params => {
		if (!params.isBlocked || !params.intercepts || !params.intercepts.includes(intercept)) {
			return;
		}
		// only a document is given a policy that applies to the sandbox: the scripts and the style
		// sheets of Google Fonts carry one too, and are left as they are
		const headers = params.navigation ? getHeadersWithoutTrustedTypes(params.response.headers) : undefined;
		if (headers) {
			logData(["Removing the Trusted Types directives", params.request.url], pageContext);
			try {
				await session.send("network.continueResponse", { request: params.request.request, headers });
				return;
			} catch (error) {
				// Firefox checks the header values and refuses the command when one is not valid (it
				// did for a value starting with a space): the response is then still blocked, and a
				// blocked response makes the page load until the timeout. It is released as it is
				logData(["Trusted Types directives not removed", error.message], pageContext);
			}
		}
		await session.send("network.continueResponse", { request: params.request.request });
	}, pageContext));
}

// returns undefined when there is nothing to remove, so that the response is continued as it is
function getHeadersWithoutTrustedTypes(responseHeaders) {
	let changed = false;
	const headers = [];
	responseHeaders.forEach(header => {
		if (header.name.toLowerCase() === CONTENT_SECURITY_POLICY_HEADER_NAME && header.value.type === STRING_VALUE_TYPE) {
			// a header value can hold several policies, separated by commas
			const policies = header.value.value.split(",").map(policy => policy.split(";").map(directive => directive.trim()));
			const keptPolicies = policies.map(directives => directives
				.filter(directive => directive && !TRUSTED_TYPES_DIRECTIVE_NAMES.includes(directive.split(/\s+/)[0].toLowerCase())));
			if (keptPolicies.some((directives, indexPolicy) => directives.length != policies[indexPolicy].filter(Boolean).length)) {
				const value = keptPolicies.filter(directives => directives.length).map(directives => directives.join("; ")).join(", ");
				changed = true;
				if (value) {
					headers.push({ name: header.name, value: { type: STRING_VALUE_TYPE, value } });
				}
				return;
			}
		}
		headers.push(header);
	});
	return changed ? headers : undefined;
}

function getMergedHeaders(requestHeaders, extraHeaders) {
	const headers = new Map();
	requestHeaders.forEach(header => headers.set(header.name.toLowerCase(), header));
	Object.entries(extraHeaders).forEach(([name, value]) => headers.set(name.toLowerCase(), { name, value: { type: "string", value } }));
	return Array.from(headers.values());
}

function setupHttpInfoCapture(pageContext) {
	const REDIRECT_STATUS_CODES = [301, 302, 303, 307, 308];
	const DOCUMENT_RESOURCE_TYPE = "Document";
	const { options, context, httpInfo, documentInfo } = pageContext;
	const urlState = { url: options.url, alternativeUrl: getAlternativeUrl(options.url) };
	listen(pageContext, "network.responseStarted", params => {
		const { request, response, navigation } = params;
		const isDocument = params.context === context && navigation &&
			(request.url === urlState.url || request.url === urlState.alternativeUrl);
		if (isDocument) {
			if (REDIRECT_STATUS_CODES.includes(response.status)) {
				const redirect = getHeaderValue(response.headers, "location");
				if (redirect) {
					urlState.url = new URL(redirect, urlState.url).href;
					// this event comes before the request of the next step is intercepted, so
					// the origin is known when the headers of that request are decided
					addPageHttpHeaderOrigin(pageContext.httpHeaderOrigins, urlState.url);
				}
				logData(["Redirecting", urlState.url], pageContext);
			} else {
				const responseHeaders = response.headers.map(header => ({ name: header.name, value: header.value.value }));
				if (!documentInfo.url) {
					Object.assign(documentInfo, {
						url: request.url,
						referrerPolicy: getDocumentHeaderReferrerPolicy(responseHeaders)
					});
				}
				if ((options.outputJson || options.dumpJson) && !httpInfo.request) {
					Object.assign(httpInfo, {
						request: {
							url: request.url,
							method: request.method,
							headers: getHeadersObject(request.headers)
						},
						resourceType: DOCUMENT_RESOURCE_TYPE,
						response: {
							status: response.status,
							statusText: response.statusText,
							headers: responseHeaders
						}
					});
				}
			}
		}
	});
}

// Firefox follows an HSTS upgrade of an http:// URL without emitting any event for the http hop,
// so the record starts at the https request; the redirectCount it reports still counts that hop,
// which is how a reader can tell a hop was followed but not reported
async function setupTransportCapture(pageContext) {
	const { context, transport, pendingBodies, collectors } = pageContext;
	const REDIRECT_STATUS_CODES = [301, 302, 303, 307, 308];
	let collector;
	try {
		({ collector } = await session.send("network.addDataCollector", { dataTypes: [RESPONSE_DATA_TYPE], maxEncodedDataSize: MAX_BODY_SIZE, contexts: [context] }));
		collectors.push(collector);
	} catch (error) {
		logData(["Ignoring data collector error", error.message], pageContext);
	}
	listen(pageContext, "network.beforeRequestSent", params => {
		if (isOwnContext(pageContext, params) && isNetworkUrl(params.request.url)) {
			const record = getTransportRecord(transport, params.request.request, params.request.url);
			if (!record.method) {
				record.method = params.request.method;
				record.started = new Date(params.timestamp).toISOString();
			}
		}
	});
	listen(pageContext, "network.responseStarted", params => {
		if (isOwnContext(pageContext, params) && isNetworkUrl(params.request.url) && REDIRECT_STATUS_CODES.includes(params.response.status)) {
			const record = getTransportRecord(transport, params.request.request, params.request.url);
			const redirect = { url: params.response.url, status: params.response.status };
			const location = getHeaderValue(params.response.headers, LOCATION_HEADER_NAME);
			if (location) {
				redirect.location = location;
			}
			record.redirects.push(redirect);
		}
	});
	listen(pageContext, "network.responseCompleted", params => {
		if (isOwnContext(pageContext, params) && isNetworkUrl(params.request.url)) {
			const { request, response } = params;
			const record = getTransportRecord(transport, request.request, request.url);
			Object.assign(record, {
				finalUrl: response.url,
				status: response.status,
				statusText: response.statusText,
				protocol: response.protocol,
				mimeType: response.mimeType,
				headers: Object.fromEntries(response.headers
					.map(header => [header.name.toLowerCase(), header.value.value])
					.filter(([name]) => name != SET_COOKIE_HEADER_NAME)),
				fromCache: Boolean(response.fromCache),
				encodedSize: response.bytesReceived,
				redirectCount: params.redirectCount
			});
			if (collector && response.status >= 200 && response.status < 300 && response.status != 204) {
				pendingBodies.push(recordResponseBody(record, request.request, collector));
			}
		}
	});
	listen(pageContext, "network.fetchError", params => {
		if (isOwnContext(pageContext, params) && isNetworkUrl(params.request.url)) {
			const record = getTransportRecord(transport, params.request.request, params.request.url);
			record.error = params.errorText;
		}
	});
}

// Firefox hands a body back as a string when the server declared it text, whatever it holds:
// a font served as text/plain comes back re-encoded and a stylesheet loses its BOM, so such a
// hash is marked as taken on text, not on the bytes. A response served from the cache was
// never collected, and that is not an error worth recording
async function recordResponseBody(record, request, collector) {
	try {
		const { bytes } = await session.send("network.getData", { request, dataType: RESPONSE_DATA_TYPE, collector, disown: true });
		const binary = bytes.type == BASE64_BYTES_TYPE;
		const data = binary ? base64ToBytes(bytes.value) : new TextEncoder().encode(bytes.value);
		record.body = { size: data.length, sha256: await sha256(data), encoding: binary ? BODY_ENCODING_DECODED : BODY_ENCODING_TEXT };
	} catch (error) {
		if (!record.fromCache) {
			record.body = { error: error.message };
		}
	}
}

function isNetworkUrl(url) {
	return NETWORK_URL_PREFIXES.some(prefix => url.startsWith(prefix));
}

function getTransportRecord(transport, requestId, url) {
	let record = transport.requests.get(requestId);
	if (!record) {
		record = { id: requestId, url, redirects: [] };
		transport.requests.set(requestId, record);
	}
	return record;
}

function getHeaderValue(headers, name) {
	const header = headers.find(header => header.name.toLowerCase() === name);
	return header && header.value.value;
}

function getHeadersObject(headers) {
	return Object.fromEntries(headers.map(header => [header.name, header.value.value]));
}

async function setupCookies(pageContext) {
	const { options } = pageContext;
	logData(["Setting cookies", JSON.stringify(options.browserCookies)], pageContext);
	for (const cookie of options.browserCookies) {
		const domain = cookie.domain || (cookie.url && new URL(cookie.url).hostname);
		const cookieParams = {
			name: cookie.name,
			value: { type: "string", value: cookie.value },
			domain
		};
		if (cookie.path) {
			cookieParams.path = cookie.path;
		}
		if (cookie.secure !== undefined) {
			cookieParams.secure = cookie.secure;
		}
		if (cookie.httpOnly !== undefined) {
			cookieParams.httpOnly = cookie.httpOnly;
		}
		if (cookie.sameSite) {
			cookieParams.sameSite = cookie.sameSite.toLowerCase();
		}
		if (cookie.expires) {
			cookieParams.expiry = Math.round(cookie.expires);
		}
		await session.send("storage.setCookie", { cookie: cookieParams });
	}
}

async function setupScriptInjection(pageContext) {
	const { options, context, preloadScripts } = pageContext;
	const scriptSource = await getScriptSource(options, SINGLE_FILE_GLOBAL_ASSIGNMENT);
	const mainWorldScriptSource = await getMainWorldScriptSource(options);
	const hookScript = await session.send("script.addPreloadScript", {
		functionDeclaration: "() => {" + getHookScriptSource(options) + "}",
		contexts: [context]
	});
	preloadScripts.push(hookScript.script);
	// the sandbox has no brotli stream: the fonts in the WOFF2 format are decoded and encoded here,
	// as with Chromium, or --remove-unused-glyphs would leave them as they are
	const channelNames = [SET_PAGE_DATA_FUNCTION_NAME, FETCH_FUNCTION_NAME, BROTLI_FUNCTION_NAME];
	if (options.embedScreenshot && options.compressContent) {
		channelNames.push(CAPTURE_SCREENSHOT_FUNCTION_NAME);
	}
	if (options.embedPdf && options.compressContent) {
		channelNames.push(PRINT_TO_PDF_FUNCTION_NAME);
	}
	if (options.loadDeferredContentExpandViewport && pageContext.viewport) {
		channelNames.push(SET_VIEWPORT_FUNCTION_NAME);
	}
	const parameters = channelNames.map((name, index) => "channel" + index);
	const sandboxPrelude = webStreamsPonyfill + ";(" + installSandboxGlobals.toString() + ")();" +
		channelNames.map((name, index) => "globalThis[" + JSON.stringify(name) + "]=channel" + index + ";").join("");
	const singleFileScript = await session.send("script.addPreloadScript", {
		functionDeclaration: "(" + parameters.join(",") + ") => {" + sandboxPrelude + scriptSource + "}",
		arguments: channelNames.map(name => ({ type: "channel", value: { channel: name } })),
		sandbox: SINGLE_FILE_SANDBOX_NAME,
		contexts: [context]
	});
	preloadScripts.push(singleFileScript.script);
	// no sandbox: the script runs in the realm of the page, where it can patch
	// the prototypes and globals the page itself uses. It is added after the script of SingleFile,
	// which must be listening when the script dispatches single-file-user-script-init
	if (mainWorldScriptSource) {
		const mainWorldScript = await session.send("script.addPreloadScript", {
			functionDeclaration: "() => {" + mainWorldScriptSource + "}",
			contexts: [context]
		});
		preloadScripts.push(mainWorldScript.script);
	}
}

function getSingleFileTarget(context) {
	return { context, sandbox: SINGLE_FILE_SANDBOX_NAME };
}

function installSandboxGlobals() {
	const BYTE_PRESERVING_ENCODING = "x-user-defined";
	const BYTE_MASK = 0xff;
	const CHUNK_SIZE = 8192;
	const DEFAULT_BLOB_TYPE = "application/octet-stream";
	const READY_STATE_EMPTY = 0;
	const READY_STATE_LOADING = 1;
	const READY_STATE_DONE = 2;
	const RealBlob = globalThis.Blob;
	const RealFileReader = globalThis.FileReader;
	const RealURL = globalThis.URL;
	const RealCompressionStream = globalThis.CompressionStream;
	const RealDecompressionStream = globalThis.DecompressionStream;
	const realCrypto = globalThis.crypto;
	const nativeFetch = window.fetch.bind(window);
	const byteDecoder = new TextDecoder(BYTE_PRESERVING_ENCODING);

	function encodeUTF8(text) {
		const bytes = [];
		for (let index = 0; index < text.length; index++) {
			let codePoint = text.codePointAt(index);
			if (codePoint > 0xffff) {
				index++;
			}
			if (codePoint >= 0xd800 && codePoint <= 0xdfff) {
				codePoint = 0xfffd;
			}
			if (codePoint < 0x80) {
				bytes.push(codePoint);
			} else if (codePoint < 0x800) {
				bytes.push(0xc0 | (codePoint >> 6), 0x80 | (codePoint & 0x3f));
			} else if (codePoint < 0x10000) {
				bytes.push(0xe0 | (codePoint >> 12), 0x80 | ((codePoint >> 6) & 0x3f), 0x80 | (codePoint & 0x3f));
			} else {
				bytes.push(0xf0 | (codePoint >> 18), 0x80 | ((codePoint >> 12) & 0x3f), 0x80 | ((codePoint >> 6) & 0x3f), 0x80 | (codePoint & 0x3f));
			}
		}
		return new Uint8Array(bytes);
	}

	function binaryStringToBytes(text) {
		const bytes = new Uint8Array(text.length);
		for (let index = 0; index < text.length; index++) {
			bytes[index] = text.charCodeAt(index) & BYTE_MASK;
		}
		return bytes;
	}

	function bytesToBinaryString(bytes) {
		let text = "";
		for (let offset = 0; offset < bytes.length; offset += CHUNK_SIZE) {
			text += String.fromCharCode.apply(null, bytes.subarray(offset, offset + CHUNK_SIZE));
		}
		return text;
	}

	function isRealBlob(value) {
		return value instanceof RealBlob;
	}

	function isSandboxBlob(value) {
		return value !== null && typeof value == "object" && Object.getPrototypeOf(value) === SandboxBlob.prototype;
	}

	function readRealBlob(blob, method) {
		return new Promise((resolve, reject) => {
			const reader = new RealFileReader();
			reader.onload = () => resolve(reader.result);
			reader.onerror = () => reject(reader.error);
			reader[method](blob);
		});
	}

	function toBytes(part) {
		if (typeof part == "string") {
			return encodeUTF8(part);
		}
		if (ArrayBuffer.isView(part)) {
			return new Uint8Array(part.buffer, part.byteOffset, part.byteLength).slice();
		}
		if (part instanceof ArrayBuffer) {
			return new Uint8Array(part).slice();
		}
		return encodeUTF8(String(part));
	}

	class SandboxBlob {
		#parts;
		#size;
		#type;
		#bytes;
		#range;

		constructor(parts = [], options = {}) {
			this.#type = String(options.type || "").toLowerCase();
			this.#parts = Array.from(parts).map(part => isSandboxBlob(part) || isRealBlob(part) ? part : toBytes(part));
			this.#size = this.#parts.reduce((size, part) => size + (part instanceof Uint8Array ? part.length : part.size), 0);
		}

		static [Symbol.hasInstance](value) {
			return isSandboxBlob(value) || isRealBlob(value);
		}

		get size() {
			return this.#size;
		}

		get type() {
			return this.#type;
		}

		get [Symbol.toStringTag]() {
			return "Blob";
		}

		slice(start = 0, end = this.#size, type = "") {
			const size = this.#size;
			start = start < 0 ? Math.max(size + start, 0) : Math.min(start, size);
			end = end < 0 ? Math.max(size + end, 0) : Math.min(end, size);
			const blob = new SandboxBlob([], { type });
			blob.#range = { source: this, start, end: Math.max(end, start) };
			blob.#size = Math.max(end - start, 0);
			return blob;
		}

		bytesSync() {
			if (!this.#bytes) {
				if (this.#range) {
					this.#bytes = this.#range.source.bytesSync().subarray(this.#range.start, this.#range.end).slice();
				} else {
					if (this.#parts.some(part => !(part instanceof Uint8Array) && !isSandboxBlob(part))) {
						throw new Error("The blob content is not available synchronously");
					}
					this.#bytes = concatenate(this.#parts.map(part => part instanceof Uint8Array ? part : part.bytesSync()), this.#size);
				}
			}
			return this.#bytes;
		}

		async bytes() {
			if (!this.#bytes) {
				if (this.#range) {
					this.#bytes = (await this.#range.source.bytes()).subarray(this.#range.start, this.#range.end).slice();
				} else {
					const chunks = [];
					for (const part of this.#parts) {
						if (part instanceof Uint8Array) {
							chunks.push(part);
						} else if (isSandboxBlob(part)) {
							chunks.push(await part.bytes());
						} else {
							chunks.push(binaryStringToBytes(await readRealBlob(part, "readAsBinaryString")));
						}
					}
					this.#bytes = concatenate(chunks, this.#size);
				}
			}
			return this.#bytes;
		}

		async arrayBuffer() {
			return (await this.bytes()).buffer;
		}

		async text() {
			return new TextDecoder().decode(await this.bytes());
		}

		stream() {
			const blob = this;
			return new ReadableStream({
				async start(controller) {
					controller.enqueue(await blob.bytes());
					controller.close();
				}
			});
		}

		toRealBlob() {
			return new RealBlob([this.bytesSync()], { type: this.#type });
		}
	}

	function concatenate(chunks, size) {
		const bytes = new Uint8Array(size);
		let offset = 0;
		chunks.forEach(chunk => {
			bytes.set(chunk, offset);
			offset += chunk.length;
		});
		return bytes;
	}

	class SandboxFileReader {
		#listeners = new Map();

		constructor() {
			this.result = null;
			this.error = null;
			this.readyState = READY_STATE_EMPTY;
		}

		addEventListener(type, listener) {
			if (!this.#listeners.has(type)) {
				this.#listeners.set(type, new Set());
			}
			this.#listeners.get(type).add(listener);
		}

		removeEventListener(type, listener) {
			const listeners = this.#listeners.get(type);
			if (listeners) {
				listeners.delete(listener);
			}
		}

		dispatch(type) {
			const event = { type, target: this };
			const handler = this["on" + type];
			if (typeof handler == "function") {
				handler.call(this, event);
			}
			const listeners = this.#listeners.get(type);
			if (listeners) {
				Array.from(listeners).forEach(listener => listener.call(this, event));
			}
		}

		abort() {
		}

		readAsDataURL(blob) {
			this.#read(blob, "readAsDataURL", bytes => "data:" + (blob.type || DEFAULT_BLOB_TYPE) + ";base64," + btoa(bytesToBinaryString(bytes)));
		}

		readAsBinaryString(blob) {
			this.#read(blob, "readAsBinaryString", bytes => bytesToBinaryString(bytes));
		}

		readAsText(blob, encoding) {
			this.#read(blob, "readAsText", bytes => new TextDecoder(encoding || "utf-8").decode(bytes));
		}

		readAsArrayBuffer(blob) {
			this.#read(blob, "readAsArrayBuffer", bytes => bytes.slice().buffer);
		}

		#read(blob, method, convert) {
			this.readyState = READY_STATE_LOADING;
			const resultPromise = isRealBlob(blob) ?
				(method == "readAsArrayBuffer" ?
					readRealBlob(blob, "readAsBinaryString").then(text => binaryStringToBytes(text).buffer) :
					readRealBlob(blob, method)) :
				blob.bytes().then(convert);
			resultPromise.then(result => {
				this.result = result;
				this.readyState = READY_STATE_DONE;
				this.dispatch("load");
				this.dispatch("loadend");
			}, error => {
				this.error = error;
				this.readyState = READY_STATE_DONE;
				this.dispatch("error");
				this.dispatch("loadend");
			});
		}
	}
	SandboxFileReader.EMPTY = READY_STATE_EMPTY;
	SandboxFileReader.LOADING = READY_STATE_LOADING;
	SandboxFileReader.DONE = READY_STATE_DONE;

	class SandboxURL extends RealURL {
		static createObjectURL(object) {
			return RealURL.createObjectURL(isSandboxBlob(object) ? object.toRealBlob() : object);
		}

		static revokeObjectURL(url) {
			return RealURL.revokeObjectURL(url);
		}
	}

	class SandboxTextEncoder {
		get encoding() {
			return "utf-8";
		}

		encode(text = "") {
			return encodeUTF8(String(text));
		}

		encodeInto(text, destination) {
			text = String(text);
			let read = 0, written = 0;
			for (const character of text) {
				const bytes = encodeUTF8(character);
				if (written + bytes.length > destination.length) {
					break;
				}
				destination.set(bytes, written);
				written += bytes.length;
				read += character.length;
			}
			return { read, written };
		}
	}

	function createCodecStreamClass(RealCodecStream) {
		return class SandboxCodecStream {
			constructor(format) {
				const codecStream = new RealCodecStream(format);
				const nativeWriter = codecStream.writable.getWriter();
				this.writable = new WritableStream({
					write: chunk => nativeWriter.write(chunk),
					close: () => nativeWriter.close(),
					abort: reason => nativeWriter.abort(reason)
				});
				this.readable = new ReadableStream({
					async start(controller) {
						try {
							const nativeReader = codecStream.readable.getReader();
							for (;;) {
								const { value, done } = await nativeReader.read();
								if (done) {
									break;
								}
								controller.enqueue(binaryStringToBytes(await readRealBlob(new RealBlob([value]), "readAsBinaryString")));
							}
							controller.close();
						} catch (error) {
							controller.error(error);
						}
					}
				});
			}
		};
	}

	async function sandboxFetch(url, options) {
		const response = await nativeFetch(url, options);
		const text = byteDecoder.decode(await response.arrayBuffer());
		return {
			status: response.status,
			statusText: response.statusText,
			ok: response.ok,
			url: response.url,
			headers: response.headers,
			arrayBuffer: () => Promise.resolve(binaryStringToBytes(text).buffer),
			text: () => Promise.resolve(new TextDecoder().decode(binaryStringToBytes(text)))
		};
	}

	globalThis.fetch = sandboxFetch;
	globalThis.Blob = SandboxBlob;
	globalThis.FileReader = SandboxFileReader;
	globalThis.URL = SandboxURL;
	globalThis.TextEncoder = SandboxTextEncoder;
	Object.defineProperty(globalThis, "crypto", {
		value: {
			getRandomValues: array => realCrypto.getRandomValues(array),
			randomUUID: () => realCrypto.randomUUID(),
			subtle: undefined
		},
		configurable: true,
		writable: true
	});
	const streams = globalThis.WebStreamsPolyfill;
	globalThis.ReadableStream = streams.ReadableStream;
	globalThis.WritableStream = streams.WritableStream;
	globalThis.TransformStream = streams.TransformStream;
	globalThis.ByteLengthQueuingStrategy = streams.ByteLengthQueuingStrategy;
	globalThis.CountQueuingStrategy = streams.CountQueuingStrategy;
	globalThis.CompressionStream = createCodecStreamClass(RealCompressionStream);
	globalThis.DecompressionStream = createCodecStreamClass(RealDecompressionStream);
}

function setupPageDataCapture(pageContext) {
	const { context } = pageContext;
	return new Promise((resolve, reject) => {
		let pageDataResponse = "";
		listen(pageContext, "script.message", params => {
			if (params.channel === SET_PAGE_DATA_FUNCTION_NAME && params.source.context === context) {
				const payload = params.data.value;
				if (payload.length) {
					pageDataResponse += payload;
				} else {
					logData(["Setting page data"], pageContext);
					try {
						const result = JSON.parse(pageDataResponse);
						if (result.content instanceof Array) {
							result.content = new Uint8Array(result.content);
						}
						resolve(result);
					} catch (error) {
						reject(error);
					}
				}
			}
		});
	});
}

function setupFetchRequests(pageContext) {
	const { options } = pageContext;
	listen(pageContext, "script.message", ignoringErrors(async params => {
		if (params.channel === FETCH_FUNCTION_NAME) {
			await handleFetchRequest(params, pageContext);
		} else if (params.channel === BROTLI_FUNCTION_NAME) {
			await handleBrotliRequest(params);
		} else if (params.channel === CAPTURE_SCREENSHOT_FUNCTION_NAME) {
			await handleScreenshotRequest(params, pageContext);
		} else if (params.channel === PRINT_TO_PDF_FUNCTION_NAME) {
			await handlePdfRequest(params, pageContext);
		}
	}, { options, debugMessages: pageContext.debugMessages }));
	// the expansion and the restoration are sent in the order the page asked for them
	let pendingViewportChange = Promise.resolve();
	listen(pageContext, "script.message", params => {
		if (params.channel === SET_VIEWPORT_FUNCTION_NAME && params.source.context === pageContext.context) {
			pendingViewportChange = pendingViewportChange.then(ignoringErrors(() => params.data.value ?
				expandViewport(JSON.parse(params.data.value), pageContext) :
				restoreViewport(params.source.realm, pageContext), { options, debugMessages: pageContext.debugMessages }));
		}
	});
}

async function expandViewport({ height }, pageContext) {
	const { context, viewport } = pageContext;
	const viewportOptions = { context, viewport: { width: viewport.width, height: Math.min(height, MAX_VIEWPORT_HEIGHT) } };
	logData(["Expanding viewport", JSON.stringify(viewportOptions)], pageContext);
	await session.send("browsingContext.setViewport", viewportOptions);
}

async function restoreViewport(realm, pageContext) {
	const { context, viewport } = pageContext;
	logData(["Restoring viewport"], pageContext);
	try {
		await session.send("browsingContext.setViewport", { context, viewport });
	} finally {
		// the page waits for the answer before it is read
		await callBrowserFunction(realm, RESOLVE_VIEWPORT_FUNCTION_NAME, []);
	}
}

async function handleFetchRequest(params, pageContext) {
	const BLOCKED_URL_ERROR_MESSAGE = "Blocked URL";
	const LOCAL_FILE_ERROR_MESSAGE = "Local file not readable from this page";
	const { options, browserInfo, blockedURLPatterns, fetchAbortController, documentInfo, transport, httpHeaderOrigins } = pageContext;
	const { realm } = params.source;
	const { requestId, url, options: fetchOptions, documentUrl, metaReferrerPolicy } = JSON.parse(params.data.value);
	const started = new Date().toISOString();
	logData(["Fetching URL", url], pageContext);
	try {
		if (blockedURLPatterns.some(pattern => pattern.test(url))) {
			logData(["Blocking request", url], pageContext);
			throw new Error(BLOCKED_URL_ERROR_MESSAGE);
		}
		// see isLocalFileFetchAllowed: a page from the web must not make the tool read local files
		if (!isLocalFileFetchAllowed(url, { pageUrl: options.url, documentUrl, stylesheetURL: fetchOptions.stylesheetURL })) {
			logData(["Refusing to read a local file", url], pageContext);
			throw new Error(LOCAL_FILE_ERROR_MESSAGE);
		}
		const documentLocation = documentUrl || options.url;
		const referer = fetchOptions.stylesheetURL ?
			getReferer(url, fetchOptions.stylesheetURL, fetchOptions.stylesheetReferrerPolicy, { disallowCrossSiteRelaxing: true }) :
			getReferer(url, documentLocation, fetchOptions.referrerPolicy || getDocumentReferrerPolicy(documentLocation, documentInfo, metaReferrerPolicy), { disallowCrossSiteRelaxing: true });
		const getHeaders = requestUrl => {
			const headers = Object.assign({}, fetchOptions.headers, getHttpHeaders(requestUrl, options, httpHeaderOrigins));
			if (browserInfo.userAgent && !Object.keys(headers).some(name => name.toLowerCase() == USER_AGENT_HEADER_NAME)) {
				headers[USER_AGENT_HEADER_NAME] = browserInfo.userAgent;
			}
			if (referer && !Object.keys(headers).some(name => name.toLowerCase() == REFERER_HEADER_NAME)) {
				headers[REFERER_HEADER_NAME] = referer;
			}
			return headers;
		};
		const backendFetchOptions = Object.assign({}, fetchOptions, getProxyFetchOptions(options), { signal: fetchAbortController.signal });
		const response = hasHttpHeaderOrigins(options) ?
			await fetchWithHttpHeaderOrigins(url, backendFetchOptions, getHeaders) :
			await fetch(url, Object.assign(backendFetchOptions, { headers: getHeaders(url) }));
		const arrayBuffer = await response.arrayBuffer();
		if (transport) {
			await recordBackendFetch(transport, { url, method: fetchOptions.method, started, response, bytes: new Uint8Array(arrayBuffer) });
		}
		const result = {
			status: response.status,
			url: response.url,
			headers: Object.fromEntries(response.headers.entries()),
			data: arrayBufferToBase64(arrayBuffer)
		};
		await callBrowserFunction(realm, RESOLVE_FETCH_FUNCTION_NAME, [requestId, result]);
	} catch (error) {
		if (transport) {
			await recordBackendFetch(transport, { url, method: fetchOptions.method, started, error });
		}
		await callBrowserFunction(realm, REJECT_FETCH_FUNCTION_NAME, [requestId, { error: error.message, code: error.code }]);
	}
}

async function handleScreenshotRequest(params, pageContext) {
	const { options, context } = pageContext;
	const { realm } = params.source;
	logData(["Capturing screenshot"], pageContext);
	try {
		const screenshotOptions = { context, origin: "document", format: { type: "image/png" } };
		try {
			const cdpOptions = options.embedScreenshotOptions ? JSON.parse(options.embedScreenshotOptions) : {};
			if (cdpOptions.clip) {
				screenshotOptions.clip = Object.assign({ type: "box" }, cdpOptions.clip);
			}
			if (cdpOptions.captureBeyondViewport === false) {
				screenshotOptions.origin = "viewport";
			}
		} catch {
			// ignored
		}
		const { data } = await session.send("browsingContext.captureScreenshot", screenshotOptions, NO_TIMEOUT);
		await callBrowserFunction(realm, SET_SCREENSHOT_FUNCTION_NAME, [data]);
	} catch {
		await callBrowserFunction(realm, SET_SCREENSHOT_FUNCTION_NAME, [""]);
	}
}

async function handlePdfRequest(params, pageContext) {
	const { options, context } = pageContext;
	const { realm } = params.source;
	logData(["Printing to PDF", options.embedPdfOptions || ""], pageContext);
	try {
		const { data } = await session.send("browsingContext.print", getPrintOptions(context, options.embedPdfOptions), NO_TIMEOUT);
		await callBrowserFunction(realm, SET_PDF_FUNCTION_NAME, [data]);
	} catch {
		await callBrowserFunction(realm, SET_PDF_FUNCTION_NAME, [""]);
	}
}

function getPrintOptions(context, optionsString) {
	const printOptions = { context, background: true };
	let cdpOptions = {};
	if (optionsString) {
		try {
			cdpOptions = JSON.parse(optionsString);
		} catch {
			// ignored
		}
	}
	if (cdpOptions.printBackground !== undefined) {
		printOptions.background = cdpOptions.printBackground;
	}
	if (cdpOptions.landscape) {
		printOptions.orientation = "landscape";
	}
	if (cdpOptions.scale) {
		printOptions.scale = cdpOptions.scale;
	}
	if (cdpOptions.pageRanges) {
		printOptions.pageRanges = String(cdpOptions.pageRanges).split(",").map(range => range.trim());
	}
	if (cdpOptions.paperWidth || cdpOptions.paperHeight) {
		printOptions.page = {};
		if (cdpOptions.paperWidth) {
			printOptions.page.width = cdpOptions.paperWidth * INCHES_TO_CENTIMETERS;
		}
		if (cdpOptions.paperHeight) {
			printOptions.page.height = cdpOptions.paperHeight * INCHES_TO_CENTIMETERS;
		}
	}
	const margins = [["marginTop", "top"], ["marginBottom", "bottom"], ["marginLeft", "left"], ["marginRight", "right"]]
		.filter(([cdpName]) => cdpOptions[cdpName] !== undefined);
	if (margins.length) {
		printOptions.margin = Object.fromEntries(margins.map(([cdpName, name]) => [name, cdpOptions[cdpName] * INCHES_TO_CENTIMETERS]));
	}
	return printOptions;
}

async function handleBrotliRequest(params) {
	const { realm } = params.source;
	const { requestId, mode, data } = JSON.parse(params.data.value);
	let result;
	try {
		const input = base64ToBytes(data);
		const output = await new Promise((resolve, reject) => {
			const callback = (error, buffer) => error ? reject(error) : resolve(buffer);
			if (mode == "compress") {
				brotliCompress(input, { params: { [zlibConstants.BROTLI_PARAM_QUALITY]: zlibConstants.BROTLI_MAX_QUALITY } }, callback);
			} else {
				brotliDecompress(input, callback);
			}
		});
		result = { data: arrayBufferToBase64(output) };
	} catch (error) {
		result = { error: error.message };
	}
	await callBrowserFunction(realm, RESOLVE_BROTLI_FUNCTION_NAME, [requestId, result]);
}

async function callBrowserFunction(realm, functionName, args) {
	await session.send("script.callFunction", {
		functionDeclaration: "(json) => globalThis." + functionName + "(...JSON.parse(json))",
		arguments: [{ type: "string", value: JSON.stringify(args) }],
		target: { realm },
		awaitPromise: false
	});
}

async function loadPage(pageContext) {
	const LOAD_TIMEOUT_ERROR_MESSAGE = "Load timeout";
	const UNREACHABLE_URL_ERROR_MESSAGE = "Unreachable URL";
	const { options, context } = pageContext;
	const waitUntil = options.browserWaitUntil === INTERACTIVE_TIME_STATE ? NETWORK_IDLE_STATE : options.browserWaitUntil;
	const state = { reachedStateIndex: -1, navigation: undefined, navigationCommitted: false, navigationErrorText: undefined, pendingRequests: new Map(), loaded: false };
	const loadTimeoutAbortController = new AbortController();
	const loadTimeoutAbortSignal = loadTimeoutAbortController.signal;
	try {
		logData(["Loading page", options.url], pageContext);
		const readyPromise = waitForPageReadyState(state, waitUntil, pageContext);
		const navigatePromise = session.send("browsingContext.navigate", { context, url: options.url, wait: "none" }, NO_TIMEOUT).catch(error => {
			state.settle();
			throw new Error(UNREACHABLE_URL_ERROR_MESSAGE + ": " + options.url + " (" + error.message + ")");
		});
		await Promise.race([
			Promise.all([
				readyPromise,
				navigatePromise
			]),
			waitForTimeout(loadTimeoutAbortSignal, options.browserLoadMaxTime, LOAD_TIMEOUT_ERROR_MESSAGE, LOAD_TIMEOUT_ERROR).catch(async error => {
				if (options.browserWaitUntilFallback && state.reachedStateIndex >= 0) {
					const reachedState = NETWORK_STATES[state.reachedStateIndex];
					logData(["Stopping the page loading, reached state", reachedState], pageContext);
					console.warn(`Warning: ${options.url} did not reach ${options.browserWaitUntil} within ${options.browserLoadMaxTime} ms, captured as it was at ${reachedState}`); // eslint-disable-line no-console
					await session.send("script.evaluate", { expression: "window.stop()", target: { context }, awaitPromise: false });
					state.settle();
					return readyPromise;
				}
				throw error;
			})
		]);
	} finally {
		if (!loadTimeoutAbortSignal.aborted) {
			loadTimeoutAbortController.abort();
		}
	}
}

function waitForPageReadyState(state, waitUntil, pageContext) {
	const UNREACHABLE_URL_ERROR_MESSAGE = "Unreachable URL";
	const { options, context } = pageContext;
	return new Promise((resolve, reject) => {
		const timeoutState = { timeoutId: undefined, idleTimeoutId: undefined };
		const removers = [];
		const cleanup = () => {
			clearTimeout(timeoutState.idleTimeoutId);
			removers.forEach(remover => remover());
		};
		state.settle = () => {
			clearTimeout(timeoutState.timeoutId);
			cleanup();
			resolve();
		};
		removers.push(listen(pageContext, "browsingContext.navigationStarted", params => {
			if (params.context === context) {
				logData(["Detecting navigation", params.url], pageContext);
				clearTimeout(timeoutState.timeoutId);
				clearTimeout(timeoutState.idleTimeoutId);
				timeoutState.timeoutId = undefined;
				state.reachedStateIndex = -1;
				state.loaded = false;
				state.navigation = params.navigation;
				state.navigationCommitted = false;
				state.navigationErrorText = undefined;
				state.pendingRequests.clear();
			}
		}));
		removers.push(listen(pageContext, NAVIGATION_COMMITTED_EVENT, params => {
			if (params.context === context && params.navigation === state.navigation) {
				state.navigationCommitted = true;
			} else if (params.context !== context && pageContext.contexts.has(params.context)) {
				// Firefox loads the file of an <object> or an <embed> (SVG, PDF, image) as the
				// document of a nested context. It announces the request in the context of the
				// page, then sends navigationStarted, navigationCommitted and load for the nested
				// context, and never responseStarted nor responseCompleted for the request: the
				// request stayed pending and the page waited for networkIdle until the timeout
				// (Firefox 162, 2026-12-18: 62 s for a page with one such element, 2 s without).
				// The document of an <iframe> does get its response events, before this one, and
				// a file that cannot be shown gets a fetchError. The navigation is committed with
				// the URL the request ended on, after its redirects
				const url = getURLWithoutFragment(params.url);
				const pendingRequest = Array.from(state.pendingRequests).find(([, requestURL]) => requestURL === url);
				if (pendingRequest) {
					state.pendingRequests.delete(pendingRequest[0]);
					scheduleNetworkIdleCheck();
				}
			}
		}));
		removers.push(listen(pageContext, "browsingContext.navigationFailed", params => {
			if (params.context === context && params.navigation === state.navigation) {
				// Firefox also reports as failed a navigation that was interrupted after
				// its document was received: a page whose script navigates away before
				// the load event (the challenge page of reddit.com replaces itself with
				// the same URL and its answer) sends navigationCommitted, navigationFailed,
				// then navigationStarted for the next page. The URL was reached, and the
				// next navigation, if there is one, resets the state. A URL that cannot
				// be reached is never committed
				if (state.navigationCommitted) {
					logData(["Detecting interrupted navigation", params.url], pageContext);
				} else {
					logData(["Detecting unreachable URL", params.url], pageContext);
					clearTimeout(timeoutState.timeoutId);
					cleanup();
					reject(new Error(UNREACHABLE_URL_ERROR_MESSAGE + ": " + params.url +
						(state.navigationErrorText ? " (" + state.navigationErrorText + ")" : "")));
				}
			}
		}));
		removers.push(listen(pageContext, "browsingContext.domContentLoaded", params => {
			if (params.context === context && params.navigation === state.navigation) {
				onStateReached(DOM_CONTENT_LOADED_STATE);
			}
		}));
		removers.push(listen(pageContext, "browsingContext.load", params => {
			if (params.context === context && params.navigation === state.navigation) {
				state.loaded = true;
				onStateReached(LOAD_STATE);
				scheduleNetworkIdleCheck();
			}
		}));
		removers.push(listen(pageContext, "network.beforeRequestSent", params => {
			if (isOwnContext(pageContext, params)) {
				state.pendingRequests.set(params.request.request, getURLWithoutFragment(params.request.url));
				scheduleNetworkIdleCheck();
			}
		}));
		removers.push(listen(pageContext, "network.responseCompleted", params => {
			if (isOwnContext(pageContext, params)) {
				state.pendingRequests.delete(params.request.request);
				scheduleNetworkIdleCheck();
			}
		}));
		removers.push(listen(pageContext, "network.fetchError", params => {
			if (isOwnContext(pageContext, params)) {
				if (params.navigation && params.navigation === state.navigation) {
					state.navigationErrorText = params.errorText;
				}
				state.pendingRequests.delete(params.request.request);
				scheduleNetworkIdleCheck();
			}
		}));

		function scheduleNetworkIdleCheck() {
			clearTimeout(timeoutState.idleTimeoutId);
			if (state.loaded) {
				timeoutState.idleTimeoutId = setTimeout(() => {
					if (state.pendingRequests.size <= NETWORK_ALMOST_IDLE_MAX_REQUESTS) {
						onStateReached(NETWORK_ALMOST_IDLE_STATE);
					}
					if (state.pendingRequests.size == 0) {
						onStateReached(NETWORK_IDLE_STATE);
					}
				}, NETWORK_IDLE_DELAY);
			}
		}

		function onStateReached(name) {
			logData(["Detecting lifecycle event", name], pageContext);
			const stateIndex = NETWORK_STATES.indexOf(name);
			if (state.reachedStateIndex == -1 || stateIndex < state.reachedStateIndex) {
				state.reachedStateIndex = stateIndex;
			}
			const shouldResolve = name === waitUntil ||
				(timeoutState.timeoutId && stateIndex < NETWORK_STATES.indexOf(waitUntil));
			if (shouldResolve) {
				clearTimeout(timeoutState.timeoutId);
				logData([`Waiting ${options.browserWaitUntilDelay} ms`], pageContext);
				timeoutState.timeoutId = setTimeout(() => {
					logData(["Detecting page ready"], pageContext);
					cleanup();
					resolve();
				}, options.browserWaitUntilDelay);
			}
		}
	});
}

async function checkSingleFileContext(pageContext) {
	const SINGLE_FILE_DETECTION_TEST = "typeof singlefile !== 'undefined' && globalThis." + SCRIPT_READY_PROPERTY_NAME + " === true";
	const NO_VALID_CONTEXT_ERROR_MESSAGE = "No valid SingleFile execution context found";
	const { context, options } = pageContext;
	logData(["Getting execution context"], pageContext);
	const { result } = await session.send("script.evaluate", {
		expression: SINGLE_FILE_DETECTION_TEST,
		target: getSingleFileTarget(context),
		awaitPromise: false
	});
	if (!result || result.value !== true) {
		throw new Error(NO_VALID_CONTEXT_ERROR_MESSAGE + await getInjectionErrorSuffix(context));
	}
	if (options.browserMainWorldScripts && options.browserMainWorldScripts.length) {
		const { result } = await session.send("script.evaluate", {
			expression: MAIN_WORLD_SCRIPT_STATUS_EXPRESSION,
			target: { context },
			awaitPromise: false
		});
		checkMainWorldScriptStatus(result && result.value);
	}
}

async function getInjectionErrorSuffix(context) {
	const { result } = await session.send("script.evaluate", {
		expression: "globalThis." + SCRIPT_ERROR_PROPERTY_NAME,
		target: getSingleFileTarget(context),
		awaitPromise: false
	}).catch(() => ({}));
	return result && result.value ? ": " + result.value : "";
}

async function capturePageData(pageContext) {
	const CAPTURE_TIMEOUT_ERROR_MESSAGE = "Capture timeout";
	const EXCEPTION_TYPE = "exception";
	const { options, context } = pageContext;
	const captureTimeoutAbortController = new AbortController();
	const captureTimeoutAbortSignal = captureTimeoutAbortController.signal;
	if (options.browserWaitDelay) {
		logData([`Waiting ${options.browserWaitDelay} ms`], pageContext);
		await new Promise(resolve => setTimeout(resolve, options.browserWaitDelay));
	}
	try {
		logData(["Capturing page"], pageContext);
		const captureScript = `(${getPageDataScriptSource.toString()})(${JSON.stringify(getPageOptions(options))},${JSON.stringify([
			SET_SCREENSHOT_FUNCTION_NAME,
			SET_PDF_FUNCTION_NAME,
			SET_PAGE_DATA_FUNCTION_NAME,
			CAPTURE_SCREENSHOT_FUNCTION_NAME,
			PRINT_TO_PDF_FUNCTION_NAME,
			SET_VIEWPORT_FUNCTION_NAME,
			RESOLVE_VIEWPORT_FUNCTION_NAME
		])})`;
		const result = await Promise.race([
			session.send("script.evaluate", {
				expression: captureScript,
				target: getSingleFileTarget(context),
				awaitPromise: true,
				resultOwnership: "none"
			}, NO_TIMEOUT),
			waitForTimeout(captureTimeoutAbortSignal, options.browserCaptureMaxTime, CAPTURE_TIMEOUT_ERROR_MESSAGE, CAPTURE_TIMEOUT_ERROR)
		]);
		if (result.type === EXCEPTION_TYPE) {
			const { exceptionDetails } = result;
			logData(["Capture exception", JSON.stringify(exceptionDetails)], pageContext);
			throw new Error(exceptionDetails.text || (exceptionDetails.exception && exceptionDetails.exception.value) || "Capture failed");
		}
	} finally {
		if (!captureTimeoutAbortSignal.aborted) {
			captureTimeoutAbortController.abort();
		}
	}
}

async function finalizePageData(pageDataPromise, pageContext) {
	const { options, consoleMessages, debugMessages, httpInfo, transport, pendingBodies } = pageContext;
	const pageData = await pageDataPromise;
	logData(["Returning page data"], pageContext);
	if (options.consoleMessagesFile) {
		pageData.consoleMessages = consoleMessages;
	}
	if (options.debugMessagesFile) {
		pageData.debugMessages = debugMessages;
	}
	Object.assign(pageData, httpInfo);
	if (transport && pageData.manifest) {
		logData(["Assembling manifest"], pageContext);
		await Promise.all(pendingBodies);
		await collectHandshakes(transport, { ignoreCertificateErrors: options.browserIgnoreInsecureCerts });
		pageData.manifest = assembleManifest(pageData.manifest, transport, { engine: FIREFOX_ENGINE, engineVersion: browserInfo.browserVersion });
	}
	if (options.browserWaitEndDelay) {
		logData([`Waiting ${options.browserWaitEndDelay} ms after processing`], pageContext);
		await new Promise(resolve => setTimeout(resolve, options.browserWaitEndDelay));
	}
	return pageData;
}

async function cleanup(pageContext) {
	const { options, context, listeners, preloadScripts, subscriptions, intercepts, collectors } = pageContext;
	listeners.forEach(([eventName, listener]) => session.removeEventListener(eventName, listener));
	for (const intercept of intercepts) {
		await session.send("network.removeIntercept", { intercept }).catch(() => { });
	}
	for (const collector of collectors) {
		await session.send("network.removeDataCollector", { collector }).catch(() => { });
	}
	for (const script of preloadScripts) {
		await session.send("script.removePreloadScript", { script }).catch(() => { });
	}
	if (subscriptions.length) {
		await session.send("session.unsubscribe", { subscriptions }).catch(() => { });
	}
	if (context && !options.browserDebug) {
		await session.send("browsingContext.close", { context }).catch(() => { });
	}
}

function listen(pageContext, eventName, listener) {
	session.addEventListener(eventName, listener);
	pageContext.listeners.push([eventName, listener]);
	return () => session.removeEventListener(eventName, listener);
}

function attachDebugInfo(error, { options, consoleMessages, debugMessages }) {
	if (options.consoleMessagesFile) {
		error.consoleMessages = consoleMessages;
	}
	if (options.debugMessagesFile) {
		error.debugMessages = debugMessages;
	}
}

function ignoringErrors(listener, pageContext) {
	return async event => {
		try {
			await listener(event);
		} catch (error) {
			logData(["Ignoring event listener error", error.message], pageContext);
		}
	};
}

function logData(data, { options, debugMessages }) {
	if (options.debugMessagesFile) {
		debugMessages.push([Date.now(), data]);
	}
}
