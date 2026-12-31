// On Windows, Chromium tests whether the password of the user is blank by opening a session with an
// empty one, once per new profile. Windows counts it as a wrong password, and enough captures in a
// few minutes locked the account of the user. The counter of Windows is read around a capture.

import { test } from "node:test";
import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import { promisify } from "node:util";
import { mkdir, mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import process from "node:process";
import { cliDirectory, fastCaptureArgs, firefox } from "../target.js";

const execFileAsync = promisify(execFile);
const TEST_TIMEOUT = 120000;
const COUNTER_SCRIPT = "([ADSI]('WinNT://./' + $env:USERNAME + ',user')).BadPasswordAttempts.Value";
const SKIP_REASON = (process.platform != "win32" && "the password is tested on Windows only") ||
	(firefox && "the password is tested by Chromium only");

test("a capture does not count as a wrong password of the user", { timeout: TEST_TIMEOUT, skip: SKIP_REASON }, async () => {
	await checkCapture([]);
});

// the state of the profile is not written by the CLI, a disabled feature prevents the test
test("a capture with a browser profile does not count as a wrong password either", { timeout: TEST_TIMEOUT, skip: SKIP_REASON }, async () => {
	const profilePath = await mkdtemp(join(tmpdir(), "single-file-test-"));
	try {
		await mkdir(join(profilePath, "Default"));
		await checkCapture(["--browser-profile", profilePath]);
	} finally {
		await rm(profilePath, { recursive: true });
	}
});

async function checkCapture(args) {
	const initialCount = await getWrongPasswordCount();
	const { stdout } = await execFileAsync(process.execPath, [
		"single-file-node.js", ...fastCaptureArgs, "data:text/html,<p>page</p>", "--dump-content", "--browser-single-process=false", ...args
	], { cwd: cliDirectory });
	assert.match(stdout, /<p>page/);
	const count = await getWrongPasswordCount();
	// Windows resets the counter after a while
	assert.ok(count <= initialCount, "wrong passwords: " + initialCount + " before the capture, " + count + " after");
}

async function getWrongPasswordCount() {
	const { stdout } = await execFileAsync("powershell", ["-NoProfile", "-Command", COUNTER_SCRIPT]);
	const count = Number.parseInt(stdout, 10);
	assert.ok(count >= 0, "unexpected counter: " + JSON.stringify(stdout));
	return count;
}
