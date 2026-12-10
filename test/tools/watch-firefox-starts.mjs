// A watcher to run next to the Firefox test suite, on macOS, when a capture hangs at start.
//
// Now and then a Firefox started by the tool never answers session.new: the tool gives up after
// 120 s (SESSION_TIMEOUT in lib/bidi-client.js) and nothing says where the browser was stuck. It
// was seen three times in two days and could not be reproduced on demand (2,000 starts in a row
// gave nothing), and when it happens it hits every capture that starts in the same window.
//
// This script changes nothing in the tool nor in the tests and stops no process. Every 10 s it
// lists the Firefox processes started with --remote-debugging-port. A capture of the suite lasts
// a few seconds, so a browser older than 75 s is probably hung: it is sampled once with the
// "sample" command of macOS, and the list of the Firefox and tool processes, the load of the
// machine and the content of the profile directory are written next to the sample.
//
// Usage: node test/tools/watch-firefox-starts.mjs [output directory] [minutes to run, 60 by default]

/* global setTimeout */
/* eslint-disable no-console */
import { execFile } from "node:child_process";
import { promisify } from "node:util";
import { mkdir, writeFile, readdir } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import process from "node:process";

const execFileAsync = promisify(execFile);
const POLL_DELAY = 10000;
const SUSPECT_AGE = 75;
const SAMPLE_DURATION = 3;
const DEFAULT_DURATION = 60;
const outputDirectory = process.argv[2] || join(tmpdir(), "single-file-firefox-watch");
const endTime = Date.now() + (Number(process.argv[3]) || DEFAULT_DURATION) * 60000;
const sampledProcesses = new Set();

if (process.platform != "darwin") {
	console.log("this watcher uses the \"sample\" command of macOS");
	process.exit(1);
}
await mkdir(outputDirectory, { recursive: true });
console.log("watching the Firefox starts, reports in " + outputDirectory);
while (Date.now() < endTime) {
	const processes = await listProcesses();
	for (const browserProcess of processes.filter(testSuspectBrowser)) {
		sampledProcesses.add(browserProcess.pid);
		await report(browserProcess, processes);
	}
	await new Promise(resolve => setTimeout(resolve, POLL_DELAY));
}

function testSuspectBrowser({ pid, age, command }) {
	return /firefox/i.test(command) && command.includes("--remote-debugging-port") && !command.includes("-contentproc") &&
		!command.startsWith("/bin/sh") && age >= SUSPECT_AGE && !sampledProcesses.has(pid);
}

async function listProcesses() {
	const { stdout } = await execFileAsync("ps", ["-Ao", "pid=,ppid=,etime=,%cpu=,command="], { maxBuffer: 16 * 1024 * 1024 });
	return stdout.split("\n").map(line => line.trim().match(/^(\d+)\s+(\d+)\s+(\S+)\s+(\S+)\s+(.*)$/)).filter(Boolean)
		.map(([, pid, parentPid, elapsedTime, cpu, command]) => ({ pid, parentPid, age: getSeconds(elapsedTime), cpu, command }));
}

function getSeconds(elapsedTime) {
	const [time, days] = elapsedTime.split("-").reverse();
	return time.split(":").reduce((seconds, value) => seconds * 60 + Number(value), 0) + (Number(days) || 0) * 86400;
}

async function report(browserProcess, processes) {
	const name = join(outputDirectory, new Date().toISOString().replace(/[:.]/g, "-") + "-" + browserProcess.pid);
	const profilePath = (browserProcess.command.match(/--profile\s+(\S+)/) || [])[1];
	const lines = [
		"suspect: pid " + browserProcess.pid + ", " + browserProcess.age + " s old, " + browserProcess.cpu + " % cpu",
		browserProcess.command,
		"",
		"load: " + (await run("uptime")).trim(),
		"",
		"Firefox and tool processes (pid, parent, age in s, % cpu, command):",
		...processes.filter(({ command }) => /firefox|single-file-node/i.test(command))
			.map(({ pid, parentPid, age, cpu, command }) => [pid, parentPid, age, cpu, command.substring(0, 220)].join("\t")),
		"",
		"profile " + profilePath + ":",
		...(profilePath ? await readdir(profilePath).catch(error => [String(error)]) : [])
	];
	await writeFile(name + ".txt", lines.join("\n") + "\n");
	await run("sample", [browserProcess.pid, String(SAMPLE_DURATION), "-file", name + ".sample.txt"]);
	console.log(new Date().toISOString() + " sampled pid " + browserProcess.pid + " (" + browserProcess.age + " s old): " + name + ".txt");
}

async function run(command, args = []) {
	try {
		return (await execFileAsync(command, args, { maxBuffer: 64 * 1024 * 1024 })).stdout;
	} catch (error) {
		return String(error);
	}
}
