// On Windows, Chromium tests whether the password of the user is blank by opening a session with an
// empty one, once per new profile. Windows counts it as a wrong password, and enough captures in a
// few minutes locked the account of the user. The counter of Windows is read around a capture.

import { test } from "node:test";
import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import { promisify } from "node:util";
import process from "node:process";
import { cliDirectory, fastCaptureArgs, firefox } from "../target.js";

const execFileAsync = promisify(execFile);
const TEST_TIMEOUT = 120000;
const COUNTER_SCRIPT = "([ADSI]('WinNT://./' + $env:USERNAME + ',user')).BadPasswordAttempts.Value";
const SKIP_REASON = (process.platform != "win32" && "the password is tested on Windows only") ||
	(firefox && "the password is tested by Chromium only");

test("a capture does not count as a wrong password of the user", { timeout: TEST_TIMEOUT, skip: SKIP_REASON }, async () => {
	const initialCount = await getWrongPasswordCount();
	await execFileAsync(process.execPath, [
		"single-file-node.js", ...fastCaptureArgs, "data:text/html,<p>page</p>", "--dump-content", "--browser-single-process=false"
	], { cwd: cliDirectory });
	const count = await getWrongPasswordCount();
	// Windows resets the counter after a while
	assert.ok(count <= initialCount, "wrong passwords: " + initialCount + " before the capture, " + count + " after");
});

async function getWrongPasswordCount() {
	const { stdout } = await execFileAsync("powershell", ["-NoProfile", "-Command", COUNTER_SCRIPT]);
	const count = Number.parseInt(stdout, 10);
	assert.ok(count >= 0, "unexpected counter: " + JSON.stringify(stdout));
	return count;
}
