// Temporary diagnosis: which URLs does Chrome ask for by itself on a Linux runner?
import { spawn, execFileSync } from "node:child_process";
import { mkdtempSync, readFileSync, mkdirSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { getDefaultArgs } from "../../lib/chromium.js";

const CHROME = "google-chrome";
const SECONDS = 40;
const VARIANTS = {
	base: [],
	"switch-disable-spell-checking": ["--disable-spell-checking"],
	"feature-Spellcheck": ["--disable-features=Spellcheck"],
	"preferences-file": [],
	"local-state-and-preferences": []
};
console.log(execFileSync(CHROME, ["--version"]).toString().trim());
for (const [name, extra] of Object.entries(VARIANTS)) {
	const directory = mkdtempSync(join(tmpdir(), "diag-"));
	const netLog = join(directory, "netlog.json");
	let args = getDefaultArgs();
	if (name == "feature-Spellcheck") {
		args = args.map(arg => arg.startsWith("--disable-features=") ? arg + ",Spellcheck" : arg);
		extra.length = 0;
	}
	if (name == "preferences-file" || name == "local-state-and-preferences") {
		mkdirSync(join(directory, "profile", "Default"), { recursive: true });
		writeFileSync(join(directory, "profile", "Default", "Preferences"), JSON.stringify({ browser: { enable_spellchecking: false }, spellcheck: { dictionaries: [], use_spelling_service: false } }));
	}
	if (name == "local-state-and-preferences") {
		writeFileSync(join(directory, "profile", "Local State"), JSON.stringify({ browser: { enable_spellchecking: false } }));
	}
	args.push("--remote-debugging-port=0", "--headless", "--user-data-dir=" + join(directory, "profile"), "--log-net-log=" + netLog, "--net-log-capture-mode=Everything", ...extra, "about:blank");
	const child = spawn(CHROME, args, { stdio: "ignore" });
	await new Promise(resolve => setTimeout(resolve, SECONDS * 1000));
	child.kill("SIGTERM");
	await new Promise(resolve => child.on("exit", resolve));
	let content = "";
	try {
		content = readFileSync(netLog, "utf8");
	} catch (error) {
		console.log(name, "no net log:", error.message);
	}
	const urls = new Map();
	for (const [, url] of content.matchAll(/"url":"((?:https?|wss?):\/\/[^"]*)"/g)) {
		urls.set(url, (urls.get(url) || 0) + 1);
	}
	const hosts = new Set([...content.matchAll(/"host":"([^"]*)"/g)].map(match => match[1]));
	console.log("== " + name + ": net log " + content.length + " bytes, " + urls.size + " URLs");
	for (const [url, count] of urls) {
		console.log("   " + count + " " + url.slice(0, 400));
	}
	console.log("   hosts resolved: " + [...hosts].join(" "));
	const index = content.indexOf("gvt1.com");
	if (index != -1) {
		console.log("   first gvt1 context: " + content.slice(Math.max(0, index - 1500), index + 500).replace(/\n/g, " "));
	}
}
