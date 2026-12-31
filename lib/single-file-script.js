/*
 * Copyright 2010-2024 Gildas Lormeau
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

/* global window, atob, btoa, fetch, Headers, URL, Blob, CompressionStream, DecompressionStream, Response */
// deno-lint-ignore-file no-window

import { script, hookScript, zipScript } from "../lib/single-file-bundle.js";
import { Deno } from "./deno-polyfill.js";
import { version } from "./version.js";

const FETCH_FUNCTION_NAME = "__singleFileFetch";
const RESOLVE_FETCH_FUNCTION_NAME = "__singleFileResolveFetch";
const REJECT_FETCH_FUNCTION_NAME = "__singleFileRejectFetch";
const BROTLI_FUNCTION_NAME = "__singleFileBrotli";
const RESOLVE_BROTLI_FUNCTION_NAME = "__singleFileResolveBrotli";
const SET_VIEWPORT_FUNCTION_NAME = "__singleFileSetViewport";
const RESOLVE_VIEWPORT_FUNCTION_NAME = "__singleFileResolveViewport";
const SCRIPT_READY_PROPERTY_NAME = "__singleFileScriptReady";
const SCRIPT_ERROR_PROPERTY_NAME = "__singleFileScriptError";
// the page can read this property, unlike the ones above: a symbol that is not enumerable is not
// found by a page listing the names of its globals
const MAIN_WORLD_SCRIPT_STATUS_EXPRESSION = "globalThis[Symbol.for(\"single-file-main-world-script\")]";
const MAIN_WORLD_SCRIPT_DONE_STATUS = "done";

const { readTextFile } = Deno;

export {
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
	getZipScriptSource,
	getPageDataScriptSource,
	getPageOptions,
	isStylesheetReferrerEmpty
};

const PROCESS_OPTION_NAMES = [
	"browserCookies",
	"browserCookiesFile",
	"httpHeaders",
	"httpProxyServer",
	"httpProxyUsername",
	"httpProxyPassword"
];

const APPLICATION_NAME = "single-file-cli";

function getPageOptions(options) {
	const pageOptions = Object.assign({}, options);
	PROCESS_OPTION_NAMES.forEach(name => delete pageOptions[name]);
	// Who saves the page, for the {singlefile-name} and {singlefile-version} template variables.
	// Set after the options of the user are copied: they describe the tool and are not a setting.
	pageOptions.applicationName = APPLICATION_NAME;
	pageOptions.applicationVersion = version;
	if (pageOptions.loadDeferredContentExpandViewport && pageOptions.loadDeferredContentMinZoomFactor === undefined) {
		pageOptions.loadDeferredContentMinZoomFactor = 1;
	}
	return pageOptions;
}

function initSingleFile(constants, isStylesheetReferrerEmpty) {
	const nativeFetch = globalThis.fetch;
	const pendingRequests = new Map();
	const pendingBrotliRequests = new Map();
	let lastRequestId = 0;
	let lastBrotliRequestId = 0;
	const { RESOLVE_FETCH_FUNCTION_NAME, REJECT_FETCH_FUNCTION_NAME, FETCH_FUNCTION_NAME, BROTLI_FUNCTION_NAME, RESOLVE_BROTLI_FUNCTION_NAME } = constants;

	globalThis[RESOLVE_FETCH_FUNCTION_NAME] = (requestId, result) => {
		const pendingRequest = pendingRequests.get(requestId);
		if (pendingRequest) {
			pendingRequests.delete(requestId);
			const bytes = decodeBase64(result.data);
			pendingRequest.resolve({
				status: result.status,
				url: result.url,
				headers: new Headers(result.headers),
				arrayBuffer: () => Promise.resolve(bytes.buffer)
			});
		}
	};
	globalThis[REJECT_FETCH_FUNCTION_NAME] = (requestId, error) => {
		const pendingRequest = pendingRequests.get(requestId);
		if (pendingRequest) {
			pendingRequests.delete(requestId);
			const fetchError = new Error(error.error);
			fetchError.code = error.code;
			pendingRequest.reject(fetchError);
		}
	};
	globalThis[RESOLVE_BROTLI_FUNCTION_NAME] = (requestId, result) => {
		const pendingRequest = pendingBrotliRequests.get(requestId);
		if (pendingRequest) {
			pendingBrotliRequests.delete(requestId);
			if (result.error) {
				pendingRequest.reject(new Error(result.error));
			} else {
				pendingRequest.resolve(decodeBase64(result.data));
			}
		}
	};

	window.singlefile.init({
		brotli: {
			compress: data => brotli("compress", data),
			decompress: data => brotli("decompress", data)
		},
		fetch: async (url, options) => {
			try {
				return await nativeFetch(url, isStylesheetReferrerEmpty(url, options) ? { ...options, referrerPolicy: "no-referrer" } : options);
			} catch {
				const requestId = lastRequestId++;
				return new Promise((resolve, reject) => {
					pendingRequests.set(requestId, { resolve, reject });
					globalThis[FETCH_FUNCTION_NAME](JSON.stringify({
						requestId,
						url,
						options,
						documentUrl: window.location.href,
						metaReferrerPolicy: getMetaReferrerPolicy()
					}));
				});
			}
		}
	});

	async function brotli(mode, data) {
		if (globalThis[BROTLI_FUNCTION_NAME]) {
			const requestId = lastBrotliRequestId++;
			return new Promise((resolve, reject) => {
				pendingBrotliRequests.set(requestId, { resolve, reject });
				globalThis[BROTLI_FUNCTION_NAME](JSON.stringify({ requestId, mode, data: encodeBase64(data) }));
			});
		} else {
			const stream = mode == "compress" ? new CompressionStream("brotli") : new DecompressionStream("brotli");
			return new Uint8Array(await new Response(new Blob([data]).stream().pipeThrough(stream)).arrayBuffer());
		}
	}

	function encodeBase64(bytes) {
		const CHUNK_SIZE = 32768;
		let binaryString = "";
		for (let offset = 0; offset < bytes.length; offset += CHUNK_SIZE) {
			binaryString += String.fromCharCode.apply(null, bytes.subarray(offset, offset + CHUNK_SIZE));
		}
		return btoa(binaryString);
	}

	function decodeBase64(base64) {
		const binaryString = atob(base64);
		const bytes = new Uint8Array(binaryString.length);
		for (let i = 0; i < binaryString.length; i++) {
			bytes[i] = binaryString.charCodeAt(i);
		}
		return bytes;
	}

	function getMetaReferrerPolicy() {
		return Array.from(window.document.querySelectorAll("meta[name=referrer i]"))
			.map(metaElement => metaElement.getAttribute("content") || "")
			.join(",");
	}
}

function isStylesheetReferrerEmpty(url, { stylesheetURL, stylesheetReferrerPolicy } = {}) {
	const HTTP_PROTOCOLS = ["http:", "https:"];
	const DOWNGRADE_EMPTY_POLICIES = ["no-referrer-when-downgrade", "strict-origin", "strict-origin-when-cross-origin"];
	const REFERRER_POLICIES = ["no-referrer", "no-referrer-when-downgrade", "origin", "origin-when-cross-origin", "same-origin", "strict-origin", "strict-origin-when-cross-origin", "unsafe-url"];
	if (!stylesheetURL) {
		return false;
	}
	let stylesheetLocation, location;
	try {
		stylesheetLocation = new URL(stylesheetURL);
		location = new URL(url, stylesheetURL);
	} catch {
		return false;
	}
	if (!HTTP_PROTOCOLS.includes(stylesheetLocation.protocol) || !HTTP_PROTOCOLS.includes(location.protocol)) {
		return true;
	}
	let policy = "strict-origin-when-cross-origin";
	String(stylesheetReferrerPolicy || "").split(",").forEach(value => {
		value = value.trim().toLowerCase();
		if (REFERRER_POLICIES.includes(value)) {
			policy = value;
		}
	});
	const downgrade = stylesheetLocation.protocol == "https:" && location.protocol != "https:";
	return policy == "no-referrer" ||
		(policy == "same-origin" && location.origin != stylesheetLocation.origin) ||
		(downgrade && DOWNGRADE_EMPTY_POLICIES.includes(policy));
}

// The scripts run in a function: a name they declare at the top level would otherwise be shared with
// the scripts of the page, and a page declaring the same one with let or const would stop on a syntax
// error. The browser does not report the errors of a preload script, so the outcome is stored for
// checkMainWorldScriptStatus: a script that threw left a save that looked ordinary without its effect.
async function getMainWorldScriptSource(options) {
	const paths = options && options.browserMainWorldScripts ? options.browserMainWorldScripts : [];
	if (!paths.length) {
		return "";
	}
	const setStatus = "status=>Object.defineProperty(globalThis,Symbol.for(\"single-file-main-world-script\"),{value:status,configurable:true})";
	return "(setStatus=>{try{(()=>{" + await readScriptFiles(paths) + "\n})();setStatus(" + JSON.stringify(MAIN_WORLD_SCRIPT_DONE_STATUS) + ");}" +
		"catch(error){setStatus(String(error));throw error;}})(" + setStatus + ");";
}

// a script with a syntax error does not run at all, so it leaves no status
function checkMainWorldScriptStatus(status) {
	if (status !== MAIN_WORLD_SCRIPT_DONE_STATUS) {
		throw new Error("The script passed to --browser-main-world-script failed: " + (status || "it did not run, check its syntax"));
	}
}

async function getScriptSource(options, globalAssignment = "") {
	let source = "";
	source += script;
	source += "\n" + globalAssignment;
	source += "\n" + await readScriptFiles(options && options.browserScripts ? options.browserScripts : []);
	if (options.browserStylesheets && options.browserStylesheets.length) {
		source += "\naddEventListener(\"load\",()=>{const styleElement=document.createElement(\"style\");styleElement.textContent=" + JSON.stringify(await readScriptFiles(options.browserStylesheets)) + ";document.body.appendChild(styleElement);});";
	}
	source += "\n(" + initSingleFile.toString() + ")(" + JSON.stringify({
		FETCH_FUNCTION_NAME,
		RESOLVE_FETCH_FUNCTION_NAME,
		REJECT_FETCH_FUNCTION_NAME,
		BROTLI_FUNCTION_NAME,
		RESOLVE_BROTLI_FUNCTION_NAME
	}) + ", " + isStylesheetReferrerEmpty.toString() + ");";
	return "try{" + source + "\nglobalThis." + SCRIPT_READY_PROPERTY_NAME + "=true;}" +
		"catch(error){globalThis." + SCRIPT_ERROR_PROPERTY_NAME + "=String(error);throw error;}";
}

function getHookScriptSource(options = {}) {
	return options.browserPreserveDrawingBuffer ? "(" + preserveDrawingBuffer.toString() + ")();" + hookScript : hookScript;
}

// Runs in the page, before its scripts. A WebGL canvas gives its drawing to the compositor at the
// end of each frame and is left empty, unless its context was created with preserveDrawingBuffer.
// The capture reads the canvases outside of a frame, so it stored a transparent image for each of
// them: the five animated pictures of stripe.com, and the canvas of a three.js example, of the
// WebGL Aquarium, of a MapLibre map and of earth.nullschool.net, were all saved blank. With the
// attribute forced, the same canvases are read with their drawing. The cost is for a page that
// counts on the canvas being emptied and never clears it: it is drawn with trails, hence the
// option. Nothing is needed for the other canvases: one handed over with transferControlToOffscreen,
// drawn from the page or from a worker, and a WebGPU canvas in Chromium, are read with their drawing.
function preserveDrawingBuffer() {
	const WEBGL_CONTEXT_TYPES = ["webgl", "webgl2", "experimental-webgl"];
	const { getContext } = globalThis.HTMLCanvasElement.prototype;
	globalThis.HTMLCanvasElement.prototype.getContext = function (contextType, contextAttributes, ...otherArguments) {
		if (WEBGL_CONTEXT_TYPES.includes(String(contextType))) {
			contextAttributes = Object.assign({}, contextAttributes, { preserveDrawingBuffer: true });
		}
		return getContext.call(this, contextType, contextAttributes, ...otherArguments);
	};
}

function getZipScriptSource() {
	return zipScript;
}


function getPageDataScriptSource(options, [SET_SCREENSHOT_FUNCTION_NAME, SET_PDF_FUNCTION_NAME, SET_PAGE_DATA_FUNCTION_NAME, CAPTURE_SCREENSHOT_FUNCTION_NAME, PRINT_TO_PDF_FUNCTION_NAME, SET_VIEWPORT_FUNCTION_NAME, RESOLVE_VIEWPORT_FUNCTION_NAME]) {
	if (options.loadDeferredContent && options.loadDeferredContentExpandViewport && globalThis[SET_VIEWPORT_FUNCTION_NAME]) {
		const LOAD_DEFERRED_CONTENT_START_EVENT_TYPES = ["single-file-load-deferred-content-start", "single-file-load-deferred-content-keep-zoom-level-start"];
		const { documentElement, body } = window.document;
		const height = Math.max(documentElement.scrollHeight, body ? body.scrollHeight : 0);
		let viewportExpanded, viewportRestored;
		const onLoadDeferredContentStart = () => {
			if (!viewportExpanded && height > window.innerHeight) {
				viewportExpanded = true;
				globalThis[SET_VIEWPORT_FUNCTION_NAME](JSON.stringify({ height }));
			}
		};
		LOAD_DEFERRED_CONTENT_START_EVENT_TYPES.forEach(type => window.document.addEventListener(type, onLoadDeferredContentStart));
		options.onprogress = async event => {
			if (event.type == event.PAGE_LOADING && viewportExpanded && !viewportRestored) {
				viewportRestored = true;
				const restored = new Promise(resolve => globalThis[RESOLVE_VIEWPORT_FUNCTION_NAME] = resolve);
				globalThis[SET_VIEWPORT_FUNCTION_NAME]("");
				await restored;
			}
		};
	}
	const onViewportProgress = options.onprogress;
	if ((options.embedScreenshot || options.embedPdf) && options.compressContent) {
		let screenshot, pdf;
		if (options.embedScreenshot) {
			screenshot = new Promise(resolve => globalThis[SET_SCREENSHOT_FUNCTION_NAME] = async data =>
				resolve(Array.from(new Uint8Array(await (await fetch("data:image/png;base64," + data)).arrayBuffer()))));
		}
		if (options.embedPdf) {
			pdf = new Promise(resolve => globalThis[SET_PDF_FUNCTION_NAME] = async data =>
				resolve(Array.from(new Uint8Array(await (await fetch("data:application/pdf;base64," + data)).arrayBuffer()))));
		}
		let pendingCapture;
		options.onprogress = async event => {
			if (onViewportProgress) {
				await onViewportProgress(event);
			}
			if (event.type == event.RESOURCES_INITIALIZING && window == window.top && !pendingCapture) {
				pendingCapture = true;
				// the options of the event are the ones the page is processed with, and they are not
				// always the object passed to getPageData(): it is copied when an option is given
				// under a deprecated name, and what is stored on the original is then never read
				const processedOptions = event.detail.options;
				if (globalThis[CAPTURE_SCREENSHOT_FUNCTION_NAME]) {
					globalThis[CAPTURE_SCREENSHOT_FUNCTION_NAME]("");
					processedOptions.embeddedImage = await screenshot;
				}
				if (globalThis[PRINT_TO_PDF_FUNCTION_NAME]) {
					globalThis[PRINT_TO_PDF_FUNCTION_NAME]("");
					processedOptions.embeddedPdf = await pdf;
				}
			}
		};
	}
	// Node.js 24.14.1 to 24.16, 25.8.2 to 25.9 and 26.0 close the connection to the browser when a
	// message is larger than 4 MiB (issue #221). A character takes up to 6 bytes in the message
	const MAX_CONTENT_SIZE = 512 * 1024;
	return window.singlefile.getPageData(options).then(data => {
		if (data.content instanceof Uint8Array) {
			data.content = Array.from(data.content);
		}
		data = JSON.stringify(data);
		let indexData = 0;
		do {
			globalThis[SET_PAGE_DATA_FUNCTION_NAME](data.slice(indexData, indexData + MAX_CONTENT_SIZE));
			indexData += MAX_CONTENT_SIZE;
		} while (indexData < data.length);
		globalThis[SET_PAGE_DATA_FUNCTION_NAME]("");
	});
}


async function readScriptFiles(paths) {
	return (await Promise.all(paths.map(path => readTextFile(path)))).join("\n");
}