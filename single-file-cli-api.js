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

/* global URL, TextEncoder */

import { Buffer } from "node:buffer";
import { canonicalize, sha256 } from "./lib/manifest.js";
import { createProof, PROOF_FILENAME_SUFFIX } from "./lib/single-file-opentimestamps.js";
import { version } from "./lib/version.js";
import { getProxyFetchOptions } from "./lib/cdp-client-util.js";
import * as cdpBackend from "./lib/cdp-client.js";
import * as bidiBackend from "./lib/bidi-client.js";
import { getZipScriptSource } from "./lib/single-file-script.js";
import { createPagesArchive, PROCESS_OPTION_NAMES } from "./lib/single-file-archive.js";
import { getDefaultOptions } from "./options.js";
import { Deno, path } from "./lib/deno-polyfill.js";

const VALID_URL_TEST = /^(https?|file):\/\//;
const FILE_URL_TEST = /^file:\/\//;
const INVALID_STRING_LENGTH_ERROR_MESSAGE = "Invalid string length";
const PROOF_USER_AGENT_PREFIX = "single-file-cli/";
const PAGE_TOO_LARGE_ERROR_MESSAGE = "The page is too large to be written as one HTML string, save it as a self-extracting ZIP file with --compress-content, or reduce its resources with --remove-alternative-images, --max-resource-size or --block-images";

const ARCHIVE_EXCLUDED_OPTION_NAMES = ["disableCompression", "insertTextBody", "password", "url"];

// the command line is the single source of the defaults. only the two options it has no
// defaultValue for are set here, and the agreement test asserts this overlay stays exactly
// these two, so a third can only be added deliberately.
const API_ONLY_DEFAULTS = {
	backgroundSave: true,
	saveFavicon: true
};
const DEFAULT_OPTIONS = Object.assign(getDefaultOptions(), API_ONLY_DEFAULTS);
const STATE_PROCESSING = "processing";
const STATE_PROCESSED = "processed";
const MANIFEST_FILENAME_SUFFIX = ".manifest.json";

const { readTextFile, writeTextFile, readFile, writeFile, stdout, mkdir, makeTempDir, remove, stat, errors } = Deno;
let backend = cdpBackend, tasks = [], maxParallelWorkers, sessionFilename, archiveTempDirectory, pagesRewritten, errorCount = 0;

export { initialize, closeBrowser, getArchiveOptions, ARCHIVE_EXCLUDED_OPTION_NAMES, DEFAULT_OPTIONS, API_ONLY_DEFAULTS };

async function closeBrowser() {
	await backend.closeBrowser();
}

async function initialize(options) {
	options = Object.assign({}, DEFAULT_OPTIONS, options);
	if ((options.embedPdf || options.embeddedPdf || options.embedScreenshot || options.embeddedImage) && !options.compressContent) {
		throw new Error("--embed-pdf, --embedded-pdf, --embed-screenshot and --embedded-image require --compress-content");
	}
	if (options.httpHeaderOrigins && options.httpHeaderOrigins.length && !options.httpHeaders) {
		throw new Error("--http-header-origin requires --http-header");
	}
	if (options.dumpJson && options.outputJson) {
		throw new Error("--dump-json is not compatible with --output-json, which already writes the JSON in place of the page");
	}
	if (options.dumpJson && options.dumpContent && !options.output) {
		throw new Error("--dump-json is not compatible with --dump-content unless --output is set, because both write to stdout");
	}
	if (options.addProof) {
		if (options.dumpContent && !options.output) {
			throw new Error("--add-proof is not compatible with --dump-content unless --output is set: the proof is written next to the saved file");
		}
		if (options.crawlSaveArchive) {
			throw new Error("--add-proof is not compatible with --crawl-save-archive: the pages are not saved as files");
		}
	}
	if (options.crawlSaveArchiveDedup && !options.crawlSaveArchive) {
		throw new Error("--crawl-save-archive-dedup requires --crawl-save-archive");
	}
	if (options.crawlSaveArchiveMarkUnarchivedLinks && !options.crawlSaveArchive) {
		throw new Error("--crawl-save-archive-mark-unarchived-links requires --crawl-save-archive");
	}
	if (options.crawlSaveArchiveToc && !options.crawlSaveArchive) {
		throw new Error("--crawl-save-archive-toc requires --crawl-save-archive");
	}
	if (options.crawlSaveArchivePageList && !options.crawlSaveArchive) {
		throw new Error("--crawl-save-archive-page-list requires --crawl-save-archive");
	}
	if (options.crawlSaveArchivePageTransitions !== undefined && !["auto", "fade", "none"].includes(options.crawlSaveArchivePageTransitions)) {
		throw new Error("--crawl-save-archive-page-transitions must be \"auto\", \"fade\" or \"none\"");
	}
	if (options.crawlSaveArchivePageTransitions !== undefined && options.crawlSaveArchivePageTransitions != "auto" && !options.crawlSaveArchive) {
		throw new Error("--crawl-save-archive-page-transitions requires --crawl-save-archive");
	}
	if (options.crawlSaveArchive) {
		if (!options.compressContent) {
			throw new Error("--crawl-save-archive requires --compress-content");
		}
		if (options.embedPdf || options.embedScreenshot) {
			throw new Error("--crawl-save-archive is not compatible with --embed-pdf and --embed-screenshot: an archive has a single PDF and a single image, and they cannot be rendered from one page among many. Use --embedded-pdf and --embedded-image to provide them");
		}
		if (options.outputJson || options.insertTextBody || options.password) {
			throw new Error("--crawl-save-archive is not compatible with --output-json, --insert-text-body and --password");
		}
		if (options.manifest) {
			throw new Error("--crawl-save-archive is not compatible with --manifest, which describes one saved file");
		}
		archiveTempDirectory = await makeTempDir();
	}
	maxParallelWorkers = options.maxParallelWorkers || 8;
	pagesRewritten = Boolean(options.crawlReplaceURLs && !options.compressContent);
	backend = options.browserEngine == "firefox" ? bidiBackend : cdpBackend;
	try {
		await backend.initialize(options);
	} catch (error) {
		if (error instanceof errors.NotFound) {
			let message = (options.browserEngine == "firefox" ? "Firefox" : "Chromium") + " executable not found. ";
			if (options.browserExecutablePath) {
				message += "Make sure --browser-executable-path is correct.";
			} else {
				message += "Set the path using the --browser-executable-path option.";
			}
			throw new Error(message, { cause: error });
		} else {
			throw error;
		}
	}
	if (options.crawlSyncSession || options.crawlLoadSession) {
		try {
			tasks = JSON.parse(await readTextFile(options.crawlSyncSession || options.crawlLoadSession))
				.map(task => Object.assign({ originalUrls: [task.url] }, task));
		} catch (error) {
			if (options.crawlLoadSession) {
				throw error;
			}
		}
	}
	if (options.crawlSyncSession || options.crawlSaveSession) {
		sessionFilename = options.crawlSyncSession || options.crawlSaveSession;
	}
	return {
		capture: urls => capture(urls, options),
		finish: () => finish(options)
	};
}

async function capture(urls, options) {
	let newTasks;
	newTasks = await Promise.all(urls.map(value => {
		let url, taskOptions;
		if (Array.isArray(value)) {
			url = value[0];
			taskOptions = Object.assign({}, options, value[1]);
		} else {
			url = value;
			taskOptions = options;
		}
		return createTask(url, taskOptions);
	}));
	newTasks = newTasks.filter((task, taskIndex) => task && !mergeDuplicateTask(task, tasks.concat(newTasks.slice(0, taskIndex))));
	if (newTasks.length) {
		tasks = tasks.concat(newTasks);
		await saveTasks();
	}
	await runTasks();
}

async function finish(options) {
	const promiseTasks = tasks.map(task => task.promise);
	await Promise.all(promiseTasks);
	if (options.crawlSaveArchive) {
		await savePagesArchive(options);
	}
	if (pagesRewritten) {
		for (const task of tasks) {
			let rewritten;
			try {
				const outputFilename = getOutputDirectory(options) + task.filename;
				let pageContent = await readTextFile(outputFilename);
				tasks.forEach(otherTask => {
					if (otherTask.filename) {
						otherTask.originalUrls.forEach(originalUrl => {
							pageContent = pageContent.replace(new RegExp(escapeRegExp("\"" + originalUrl + "\""), "gi"), "\"" + otherTask.filename + "\"");
							pageContent = pageContent.replace(new RegExp(escapeRegExp("'" + originalUrl + "'"), "gi"), "'" + otherTask.filename + "'");
							const filename = otherTask.filename.replace(/ /g, "%20");
							pageContent = pageContent.replace(new RegExp(escapeRegExp("=" + originalUrl + " "), "gi"), "=" + filename + " ");
							pageContent = pageContent.replace(new RegExp(escapeRegExp("=" + originalUrl + ">"), "gi"), "=" + filename + ">");
						});
					}
				});
				await writeTextFile(outputFilename, pageContent);
				rewritten = true;
			} catch {
				// ignored
			}
			// the manifest was written with the page, before the links of the other pages were
			// known: its hash and size of the saved file are the ones of a file that was just
			// replaced
			if (rewritten && task.manifestFilename) {
				await updateManifestOutput(getOutputDirectory(options) + task.filename, getOutputDirectory(options) + task.manifestFilename);
			}
		}
	}
	// the proofs that were put off until the pages were rewritten: each one covers the file as
	// it is left on disk, read back as bytes
	for (const task of tasks) {
		if (task.proofPending && task.filename) {
			const filename = getOutputDirectory(options) + task.filename;
			try {
				await writeProofFile(filename, await readFile(filename), options);
				task.proofPending = false;
			} catch (error) {
				error.message = "The page was saved without its proof of existence (" + error.message + ")";
				await reportError(error, Object.assign({}, options, { url: task.url }));
			}
		}
	}
	await saveTasks();
	if (!options.browserDebug) {
		await backend.closeBrowser();
	}
	return errorCount;
}

function getArchiveOptions(options) {
	const archiveOptions = {
		zipScript: getZipScriptSource(),
		dedupPages: options.crawlSaveArchiveDedup,
		markUnarchivedLinks: options.crawlSaveArchiveMarkUnarchivedLinks,
		tocPage: options.crawlSaveArchiveToc,
		pageList: options.crawlSaveArchivePageList,
		pageTransitions: options.crawlSaveArchivePageTransitions,
		insertSingleFileComment: options.insertSingleFileComment,
		removeSavedDate: options.removeSavedDate
	};
	PROCESS_OPTION_NAMES
		.filter(name => !ARCHIVE_EXCLUDED_OPTION_NAMES.includes(name) && !(name in archiveOptions))
		.forEach(name => archiveOptions[name] = options[name]);
	return archiveOptions;
}

async function savePagesArchive(options) {
	const archiveTasks = tasks.filter(task => task.archiveFilename);
	if (archiveTasks.length) {
		const pages = archiveTasks.map(task => ({
			url: task.url,
			originalUrls: task.originalUrls,
			title: task.title,
			getData: () => readFile(task.archiveFilename)
		}));
		const content = await createPagesArchive(pages, getArchiveOptions(options));
		if (options.dumpContent && !options.output) {
			await stdout.write(content);
		} else {
			let outputFilename = options.output || archiveTasks[0].filename || "archive.html";
			if (options.selfExtractingArchive) {
				outputFilename = outputFilename.replace(/\.zip$/, ".html");
			}
			await writeOutputFile(outputFilename, content, options);
		}
	}
	await remove(archiveTempDirectory, { recursive: true });
}

function runTasks() {
	const availableTasks = tasks.filter(task => !task.status).length;
	const processingTasks = tasks.filter(task => task.status == STATE_PROCESSING).length;
	const promisesTasks = [];
	for (let workerIndex = 0; workerIndex < Math.min(availableTasks, maxParallelWorkers - processingTasks); workerIndex++) {
		promisesTasks.push(runNextTask());
	}
	return Promise.all(promisesTasks);
}

async function runNextTask() {
	const task = tasks.find(task => !task.status);
	if (task) {
		const options = task.options;
		const taskOptions = JSON.parse(JSON.stringify(options));
		taskOptions.url = task.url;
		if (taskOptions.crawlSaveArchive) {
			taskOptions.selfExtractingArchive = false;
			taskOptions.extractDataFromPage = false;
			taskOptions.createRootDirectory = false;
			// the faces belong to the archive, not to the pages it holds: leaving them here would
			// embed the same PDF and the same image in every page, and copy them once per task
			taskOptions.embeddedPdf = undefined;
			taskOptions.embeddedImage = undefined;
			taskOptions.archiveFilename = archiveTempDirectory + "/" + tasks.indexOf(task) + ".zip";
		}
		task.status = STATE_PROCESSING;
		await saveTasks();
		task.promise = capturePage(taskOptions);
		const pageData = await task.promise;
		task.status = STATE_PROCESSED;
		if (options.crawlLinks || tasks.length > 1) {
			const processedCount = tasks.filter(task => task.status == STATE_PROCESSED).length;
			const filenameInfo = pageData && pageData.filename && !options.crawlSaveArchive && !options.dumpContent ? " (" + pageData.filename + ")" : "";
			// written to stderr so that stdout stays parseable when using --dump-content
			console.error(`[${processedCount}/${tasks.length}] ${pageData ? "saved" : "failed"} ${task.url}${filenameInfo}`); // eslint-disable-line no-console
		}
		if (pageData) {
			task.filename = pageData.filename;
			task.title = pageData.title;
			task.archiveFilename = pageData.archiveFilename;
			task.manifestFilename = pageData.manifestFilename;
			task.proofPending = pageData.proofPending;
			if (options.crawlLinks && testMaxDepth(task)) {
				const urls = pageData.links;
				let newTasks = await Promise.all(urls.map(url => createTask(url, options, task, task.rootTaskURL || task.url)));
				newTasks = newTasks.filter((task, taskIndex) => task &&
					testMaxDepth(task) &&
					(!options.crawlInnerLinksOnly || task.isInnerLink) &&
					(!options.crawlNoParent || (task.isChild || !task.isInnerLink)) &&
					!mergeDuplicateTask(task, tasks.concat(newTasks.slice(0, taskIndex))));
				tasks.splice(tasks.length, 0, ...newTasks);
			}
		}
		await saveTasks();
		await runTasks();
	}
}

function mergeDuplicateTask(task, otherTasks) {
	const duplicateTask = otherTasks.find(otherTask => otherTask && otherTask.url == task.url);
	if (duplicateTask) {
		task.originalUrls.forEach(url => {
			if (!duplicateTask.originalUrls.includes(url)) {
				duplicateTask.originalUrls.push(url);
			}
		});
		return true;
	}
}

function testMaxDepth(task) {
	const options = task.options;
	return (options.crawlMaxDepth == 0 || task.depth <= options.crawlMaxDepth) &&
		(options.crawlExternalLinksMaxDepth == 0 || task.externalLinkDepth < options.crawlExternalLinksMaxDepth);
}

async function createTask(url, options, parentTask, rootTaskURL) {
	const originalUrl = url;
	url = parentTask ? rewriteURL(url, options.crawlRemoveURLFragment, options.crawlRewriteRules) : url;
	if (url) {
		if (!VALID_URL_TEST.test(url)) {
			if (parentTask) {
				return;
			}
			try {
				url = url.replace(/\\/g, "/");
				url = url.replace(/#/g, "%23");
				const baseURL = await path.toFileUrl((await Deno.cwd()) + path.SEPARATOR);
				url = new URL(url, baseURL).href;
			} catch (error) {
				throw new Error("Invalid URL or file path: " + url, { cause: error });
			}
		}
		// a link found in a page from the web is not followed into the files of the machine: with
		// --crawl-inner-links-only=false, a page linking to a local HTML file had that file saved
		// next to it. A local page still leads to the local pages it links to.
		if (parentTask && FILE_URL_TEST.test(url) && !FILE_URL_TEST.test(parentTask.url)) {
			return;
		}
		const isInnerLink = rootTaskURL && url.startsWith(getHostURL(rootTaskURL));
		const rootBaseURIMatch = rootTaskURL && rootTaskURL.match(/(.*?)[^/]*$/);
		const isChild = isInnerLink && rootBaseURIMatch && rootBaseURIMatch[1] && url.startsWith(rootBaseURIMatch[1]);
		return {
			url,
			isInnerLink,
			isChild,
			originalUrls: [originalUrl],
			rootTaskURL,
			depth: parentTask ? parentTask.depth + 1 : 0,
			externalLinkDepth: isInnerLink ? -1 : parentTask ? parentTask.externalLinkDepth + 1 : -1,
			options
		};
	}
}

async function saveTasks() {
	if (sessionFilename) {
		await writeTextFile(sessionFilename, JSON.stringify(
			tasks.map(task => Object.assign({}, task, {
				status: task.status == STATE_PROCESSING ? undefined : task.status,
				promise: undefined,
				options: task.status && task.status == STATE_PROCESSED ? undefined : task.options
			}))
		));
	}
}

function rewriteURL(url, crawlRemoveURLFragment, crawlRewriteRules = []) {
	url = url.trim();
	if (crawlRemoveURLFragment) {
		url = url.replace(/^(.*?)#.*$/, "$1");
	}
	crawlRewriteRules.forEach(rewriteRule => {
		const parts = rewriteRule.trim().split(/ +/);
		if (parts.length) {
			url = url.replace(new RegExp(parts[0]), parts[1] || "").trim();
		}
	});
	return url;
}

function getHostURL(url) {
	url = new URL(url);
	return url.protocol + "//" + (url.username ? url.username + (url.password ? ":" + url.password : "") + "@" : "") + url.host + "/";
}

async function capturePage(options) {
	try {
		let filename, content;
		options.zipScript = getZipScriptSource();
		const pageData = await backend.getPageData(options);
		content = pageData.content;
		// the compressed path emits the BOM inside the archive prologue, where only the writer
		// can place it; for plain HTML it belongs to whoever saves the file, which is the
		// extension's download layer there and this function here. The string test keeps the
		// two apart: compressed content arrives as bytes
		if (options.includeBOM && typeof content == "string") {
			content = "\ufeff" + content;
		}
		if (options.manifest && pageData.manifest) {
			await setManifestOutput(pageData, content);
		}
		if (options.consoleMessagesFile && pageData.consoleMessages) {
			await writeTextFile(options.consoleMessagesFile, JSON.stringify(pageData.consoleMessages, null, 2));
		}
		if (options.debugMessagesFile && pageData.debugMessages) {
			await writeTextFile(options.debugMessagesFile, pageData.debugMessages.map(([timestamp, message]) =>
				`[${new Date(timestamp).toISOString()}] ${message.join(" ")}`).join("\n"));
		}
		if (options.archiveFilename) {
			await writeFile(options.archiveFilename, content);
			pageData.archiveFilename = options.archiveFilename;
			dumpJsonMetadata(pageData, options);
			return pageData;
		}
		if (options.outputJson) {
			if (content instanceof Uint8Array) {
				pageData.content = undefined;
				pageData.binaryContent = Buffer.from(content).toString("base64");
			}
			pageData.doctype = undefined;
			pageData.viewport = undefined;
			pageData.comment = undefined;
			content = JSON.stringify(pageData, null, 2);
		}
		if (options.dumpContent && !options.output) {
			if (options.compressContent) {
				await stdout.write(content);
			} else {
				console.log(content || ""); // eslint-disable-line no-console
			}
		} else {
			let outputFilename = options.output || pageData.filename;
			if (options.outputJson && !outputFilename.endsWith(".json")) {
				outputFilename += ".json";
			}
			filename = await writeOutputFile(outputFilename, content, options);
		}
		if (filename) {
			const outputDirectory = getOutputDirectory(options);
			pageData.filename = filename.startsWith(outputDirectory) ? filename.substring(outputDirectory.length) : filename;
			// the JSON written by --output-json already holds the manifest, so no sidecar beside it
			if (options.manifest && pageData.manifest && !options.outputJson) {
				pageData.manifest.output.filename = pageData.filename;
				await writeTextFile(filename + MANIFEST_FILENAME_SUFFIX, canonicalize(pageData.manifest));
				pageData.manifestFilename = pageData.filename + MANIFEST_FILENAME_SUFFIX;
			}
			// a page that --crawl-replace-urls rewrites once all the pages are saved gets its proof
			// after that, in finish(): a proof made now would be the proof of a file that is replaced
			if (options.addProof && pagesRewritten) {
				pageData.proofPending = true;
			} else if (options.addProof) {
				// the page is saved at this point: a proof that cannot be made is counted and
				// reported as an error, and the capture is not thrown away with it
				try {
					await writeProofFile(filename, content, options);
					pageData.proofFilename = pageData.filename + PROOF_FILENAME_SUFFIX;
				} catch (error) {
					error.message = "The page was saved without its proof of existence (" + error.message + ")";
					await reportError(error, options);
				}
			}
		}
		dumpJsonMetadata(pageData, options);
		return pageData;
	} catch (error) {
		if (error && typeof error.message == "string" && error.message.includes(INVALID_STRING_LENGTH_ERROR_MESSAGE)) {
			error.message = PAGE_TOO_LARGE_ERROR_MESSAGE + " (" + error.message + ")";
		}
		await reportError(error, options);
		if (options.consoleMessagesFile && error.consoleMessages) {
			await writeTextFile(options.consoleMessagesFile, JSON.stringify(error.consoleMessages, null, 2));
		}
		if (options.debugMessagesFile && error.debugMessages) {
			await writeTextFile(options.debugMessagesFile, error.debugMessages.map(([timestamp, message]) =>
				`[${new Date(timestamp).toISOString()}] ${message.join(" ")}`).join("\n"));
		}
	}
}

async function reportError(error, options) {
	errorCount++;
	const date = new Date();
	let message = `[${date.toISOString()}] URL: ${options.url} Error: ${error.message || error}`;
	if (!options.errorsTracesDisabled) {
		message += "\nStack: " + error.stack;
	}
	message += "\n";
	if (options.errorsFile) {
		await writeTextFile(options.errorsFile, message, { append: true });
	} else {
		console.error(error.message || error, message); // eslint-disable-line no-console
	}
}

// the proof covers the bytes of the file as they are on disk, so that the official clients
// verify it against the file with no other input. A proof cannot be made again for the same
// date: an existing one is only replaced when the user asked for files to be overwritten
async function writeProofFile(filename, content, options) {
	const bytes = typeof content == "string" ? new TextEncoder().encode(content) : content;
	const calendarUrls = options.proofCalendarUrls && options.proofCalendarUrls.length ? options.proofCalendarUrls : undefined;
	// the module is built from single-file-core, which the extensions share: it knows nothing of this
	// tool, so the name the servers see in their logs is given here
	const { proof, failures } = await createProof(bytes, { calendarUrls, fetchOptions: getProxyFetchOptions(options), userAgent: PROOF_USER_AGENT_PREFIX + version });
	failures.forEach(({ url, message }) =>
		console.error(`Warning: no timestamp from ${url} (${message}), the proof of ${filename} was made with the other servers`)); // eslint-disable-line no-console
	await writeFile(filename + PROOF_FILENAME_SUFFIX, proof, { createNew: options.filenameConflictAction != "overwrite" });
}

// core hashed the page it produced; the file on disk can differ from it by the BOM
// added above, so the hash of the saved bytes is taken here
async function setManifestOutput(pageData, content) {
	const bytes = typeof content == "string" ? new TextEncoder().encode(content) : content;
	pageData.manifest.output = {
		mimeType: pageData.mimeType,
		size: bytes.length,
		sha256: await sha256(bytes)
	};
}

// the file is read back as bytes instead of hashing the text that was written: the manifest
// states what is on disk, whatever the read and the write did to it (a byte order mark for
// instance)
async function updateManifestOutput(filename, manifestFilename) {
	const manifest = JSON.parse(await readTextFile(manifestFilename));
	const bytes = await readFile(filename);
	manifest.output.size = bytes.length;
	manifest.output.sha256 = await sha256(bytes);
	await writeTextFile(manifestFilename, canonicalize(manifest));
}

function dumpJsonMetadata(pageData, options) {
	if (options.dumpJson) {
		const metadata = Object.assign({}, pageData);
		delete metadata.content;
		delete metadata.binaryContent;
		delete metadata.doctype;
		delete metadata.viewport;
		delete metadata.comment;
		console.log(JSON.stringify(metadata, null, 2)); // eslint-disable-line no-console
	}
}

function getOutputDirectory(options) {
	if (Array.isArray(options.outputDirectory)) {
		const outputDirectory = options.outputDirectory.pop();
		if (outputDirectory.startsWith("/")) {
			options.outputDirectory = outputDirectory;
		} else {
			options.outputDirectory = options.outputDirectory[0] + outputDirectory;
		}
	}
	let outputDirectory = options.outputDirectory || "";
	if (outputDirectory && !outputDirectory.endsWith("/")) {
		outputDirectory += "/";
	}
	return outputDirectory;
}

async function writeOutputFile(outputFilename, content, options) {
	while (true) {
		const filename = await getFilename(outputFilename, options);
		if (!filename) {
			return;
		}
		const directoryName = path.dirname(filename);
		if (directoryName !== ".") {
			await mkdir(directoryName, { recursive: true });
		}
		// exclusive creation prevents parallel tasks writing the same filename
		// from silently overwriting each other
		const writeOptions = { createNew: options.filenameConflictAction != "overwrite" };
		try {
			if (content instanceof Uint8Array) {
				await writeFile(filename, content, writeOptions);
			} else {
				await writeTextFile(filename, content, writeOptions);
			}
			return filename;
		} catch (error) {
			if (!(error instanceof errors.AlreadyExists)) {
				throw error;
			}
			if (options.filenameConflictAction == "skip") {
				return;
			}
		}
	}
}

async function getFilename(filename, options, index = 1) {
	let newFilename = getOutputDirectory(options) + filename;
	if (options.filenameConflictAction == "overwrite") {
		return newFilename;
	} else if (options.filenameConflictAction == "uniquify" && index > 1) {
		const regExpMatchExtension = /(\.[^.]+)$/;
		const matchExtension = newFilename.match(regExpMatchExtension);
		if (matchExtension && matchExtension[1]) {
			newFilename = newFilename.replace(regExpMatchExtension, " (" + index + ")" + matchExtension[1]);
		} else {
			newFilename += " (" + index + ")";
		}
	}
	try {
		await stat(newFilename);
		if (options.filenameConflictAction != "skip") {
			return getFilename(filename, options, index + 1);
		}
	} catch {
		return newFilename;
	}
}

function escapeRegExp(string) {
	return string.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}