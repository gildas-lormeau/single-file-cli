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

// Features turned off, or on, so that the browser sends no request of its own during a capture.
// Without them, Google Chrome 158 sends five requests that the captured page never made, despite
// --disable-background-networking (measured through a logging proxy and with --log-net-log):
// - NetworkTimeServiceQuerying: GET clients2.google.com/time/1/current, the network time
// - SafeBrowsingHashPrefixRealTimeLookups: GET www.gstatic.com/ohttp_gateway/hpke_public_keys/...,
//   the key of the real-time Safe Browsing lookups
// - AimEnabled: GET www.google.com/async/folae, the eligibility for the AI Mode of the address bar
// - PreconnectToSearch: connections opened in advance to the default search engine
// - SkipListAccountsWithoutGaiaCookies (turned on): POST accounts.google.com/ListAccounts, the list
//   of the signed-in accounts, skipped when the profile holds no Google cookie; it is still sent
//   with a profile signed in to Google
// - OptimizationHints: a connection to optimizationguide-pa.googleapis.com, 10 KB received some
//   seconds after the start (a Chrome launched without any of these switches receives 41 MB from
//   this host, its on-device models)
// These are internal names: the browser ignores a name it does not know, so a browser update can
// bring a request back without any error.
const NO_BACKGROUND_REQUEST_DISABLED_FEATURES = "NetworkTimeServiceQuerying,SafeBrowsingHashPrefixRealTimeLookups,AimEnabled,PreconnectToSearch,OptimizationHints";
// Chrome 159 fails the navigation to an http:// address of a public host whose https side does not
// answer (net::ERR_BLOCKED_BY_CLIENT): a person gets a warning page with a button to go on, a
// capture has nobody to click. http://info.cern.ch could not be saved. Without this feature the
// address is loaded as it was typed, as Firefox does. test/e2e/http-only-site.test.js covers it.
const HTTP_WARNING_DISABLED_FEATURES = "HttpsFirstBalancedModeAutoEnable";
// On Windows, with this feature, Chrome 159 asks at each new tab whether the user can be identified
// again before filling Google Wallet data, and tests for that whether the Windows password is blank.
// Windows counts a wrong password (see NEW_PROFILE_WINDOWS_LOCAL_STATE in chromium.js, which covers
// the new profiles whatever asks for the test). This covers the profiles of --browser-profile too.
// test/e2e/windows-password-check.test.js covers both.
const PASSWORD_CHECK_DISABLED_FEATURES = "AutofillAiWalletPrivatePasses";
const NO_BACKGROUND_REQUEST_ENABLED_FEATURES = "SkipListAccountsWithoutGaiaCookies";
const CHROMIUM_ARGS = [
	"--disable-field-trial-config",
	"--disable-background-networking",
	"--enable-features=" + NO_BACKGROUND_REQUEST_ENABLED_FEATURES,
	"--disable-background-timer-throttling",
	"--disable-backgrounding-occluded-windows",
	"--disable-back-forward-cache",
	"--disable-breakpad",
	"--disable-client-side-phishing-detection",
	"--disable-component-extensions-with-background-pages",
	"--disable-component-update",
	"--no-default-browser-check",
	"--disable-default-apps",
	"--disable-dev-shm-usage",
	"--disable-features=ImprovedCookieControls,LazyFrameLoading,GlobalMediaControls,DestroyProfileOnBrowserClose,MediaRouter,DialMediaRouteProvider,AcceptCHFrame,AutoExpandDetailsElement,CertificateTransparencyComponentUpdater,AvoidUnnecessaryBeforeUnloadCheckSync,Translate,HttpsUpgrades,PaintHolding," + HTTP_WARNING_DISABLED_FEATURES + "," + PASSWORD_CHECK_DISABLED_FEATURES + "," + NO_BACKGROUND_REQUEST_DISABLED_FEATURES,
	"--disable-hang-monitor",
	"--disable-ipc-flooding-protection",
	"--disable-popup-blocking",
	"--disable-prompt-on-repost",
	"--disable-renderer-backgrounding",
	"--force-color-profile=srgb",
	"--no-first-run",
	"--password-store=basic",
	"--use-mock-keychain",
	"--no-service-autorun",
	"--disable-search-engine-choice-screen",
	"--enable-use-zoom-for-dsf=false",
	"--no-startup-window",
	"--bwsi",
	"--mute-audio",
	"--deny-permission-prompts"
];
const CHROMIUM_PATHS = {
	linux: [
		"/usr/bin/chromium",
		"/usr/bin/chromium-beta",
		"/usr/bin/chromium-unstable",
		"/usr/bin/chromium-dev",
		"/usr/bin/chromium-browser",
		"/usr/bin/chromium-browser-beta",
		"/usr/bin/chromium-browser-unstable",
		"/usr/bin/chromium-browser-dev",
		"/snap/bin/chromium",
		"/opt/google/chrome/google-chrome",
		"/opt/google/chrome-beta/google-chrome",
		"/opt/google/chrome-unstable/google-chrome",
		"/opt/google/chrome-dev/google-chrome",
		"/usr/bin/google-chrome",
		"/usr/bin/google-chrome-beta",
		"/usr/bin/google-chrome-unstable",
		"/usr/bin/google-chrome-dev",
		"/usr/bin/brave-browser",
		"/usr/bin/brave-browser-beta",
		"/usr/bin/brave-browser-dev",
		"/usr/bin/brave-browser-nightly",
		"/usr/bin/brave",
		"/usr/bin/brave-beta",
		"/usr/bin/brave-dev",
		"/usr/bin/brave-nightly",
		"/usr/bin/microsoft-edge",
		"/usr/bin/microsoft-edge-beta",
		"/usr/bin/microsoft-edge-dev",
		"/usr/bin/microsoft-edge-insider",
		"/usr/bin/microsoft-edge-beta",
		"/usr/bin/microsoft-edge-dev",
		"/usr/bin/microsoft-edge-canary",
		"/usr/bin/vivaldi",
		"/usr/bin/vivaldi-stable",
		"/usr/bin/vivaldi-snapshot",
		"/usr/bin/vivaldi-beta",
		"/usr/bin/opera",
		"/usr/bin/opera-beta",
		"/usr/bin/opera-developer",
		"/usr/bin/opera-snapshot",
		"/usr/bin/yandex-browser-beta",
		"/usr/bin/yandex-browser-alpha",
		"/usr/bin/yandex-browser",
		"/usr/bin/yandex",
		"/usr/bin/yandex-beta",
		"/usr/bin/yandex-alpha"
	],
	darwin: [
		"/Applications/Chromium.app/Contents/MacOS/Chromium",
		"/Applications/Google Chrome.app/Contents/MacOS/Google Chrome",
		"/Applications/Google Chrome Dev.app/Contents/MacOS/Google Chrome Dev",
		"/Applications/Google Chrome Beta.app/Contents/MacOS/Google Chrome Beta",
		"/Applications/Google Chrome Canary.app/Contents/MacOS/Google Chrome Canary",
		"/Applications/Microsoft Edge.app/Contents/MacOS/Microsoft Edge",
		"/Applications/Microsoft Edge Dev.app/Contents/MacOS/Microsoft Edge Dev",
		"/Applications/Microsoft Edge Beta.app/Contents/MacOS/Microsoft Edge Beta",
		"/Applications/Microsoft Edge Canary.app/Contents/MacOS/Microsoft Edge Canary",
		"/Applications/Brave Browser.app/Contents/MacOS/Brave Browser",
		"/Applications/Vivaldi.app/Contents/MacOS/Vivaldi",
		"/Applications/Opera.app/Contents/MacOS/Opera",
		"/Applications/Yandex.app/Contents/MacOS/Yandex"
	],
	windows: [
		"C:\\Program Files\\Chromium\\Application\\chrome.exe",
		"C:\\Program Files (x86)\\Chromium\\Application\\chrome.exe",
		"C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe",
		"C:\\Program Files (x86)\\Google\\Chrome\\Application\\chrome.exe",
		"C:\\Program Files\\Google\\Chrome Dev\\Application\\chrome.exe",
		"C:\\Program Files (x86)\\Google\\Chrome Dev\\Application\\chrome.exe",
		"C:\\Program Files\\Google\\Chrome Beta\\Application\\chrome.exe",
		"C:\\Program Files (x86)\\Google\\Chrome Beta\\Application\\chrome.exe",
		"C:\\Program Files\\Google\\Chrome SxS\\Application\\chrome.exe",
		"C:\\Program Files (x86)\\Google\\Chrome SxS\\Application\\chrome.exe",
		"C:\\Program Files\\Microsoft\\Edge\\Application\\msedge.exe",
		"C:\\Program Files (x86)\\Microsoft\\Edge\\Application\\msedge.exe",
		"C:\\Program Files\\Microsoft\\Edge Dev\\Application\\msedge.exe",
		"C:\\Program Files (x86)\\Microsoft\\Edge Dev\\Application\\msedge.exe",
		"C:\\Program Files\\Microsoft\\Edge Beta\\Application\\msedge.exe",
		"C:\\Program Files (x86)\\Microsoft\\Edge Beta\\Application\\msedge.exe",
		"C:\\Program Files\\Microsoft\\Edge SxS\\Application\\msedge.exe",
		"C:\\Program Files (x86)\\Microsoft\\Edge SxS\\Application\\msedge.exe",
		"C:\\Program Files\\BraveSoftware\\Brave-Browser\\Application\\brave.exe",
		"C:\\Program Files (x86)\\BraveSoftware\\Brave-Browser\\Application\\brave.exe",
		"C:\\Program Files\\Vivaldi\\Application\\vivaldi.exe",
		"C:\\Program Files (x86)\\Vivaldi\\Application\\vivaldi.exe",
		"C:\\Program Files\\Opera\\launcher.exe",
		"C:\\Program Files (x86)\\Opera\\launcher.exe",
		"%LOCALAPPDATA%\\Programs\\Opera\\opera.exe",
		"C:\\Program Files\\Yandex\\YandexBrowser\\Application\\browser.exe",
		"C:\\Program Files (x86)\\Yandex\\YandexBrowser\\Application\\browser.exe"
	]
};
const FIREFOX_PATHS = {
	linux: [
		"/usr/bin/firefox",
		"/usr/bin/firefox-esr",
		"/usr/bin/firefox-developer-edition",
		"/usr/bin/firefox-nightly",
		"/usr/lib/firefox/firefox",
		"/snap/bin/firefox",
		"/opt/firefox/firefox"
	],
	darwin: [
		"/Applications/Firefox.app/Contents/MacOS/firefox",
		"/Applications/Firefox Developer Edition.app/Contents/MacOS/firefox",
		"/Applications/Firefox Nightly.app/Contents/MacOS/firefox"
	],
	windows: [
		"C:\\Program Files\\Mozilla Firefox\\firefox.exe",
		"C:\\Program Files (x86)\\Mozilla Firefox\\firefox.exe",
		"C:\\Program Files\\Firefox Developer Edition\\firefox.exe",
		"C:\\Program Files\\Firefox Nightly\\firefox.exe",
		"%LOCALAPPDATA%\\Microsoft\\WindowsApps\\firefox.exe"
	]
};

export {
	CHROMIUM_ARGS,
	CHROMIUM_PATHS,
	FIREFOX_PATHS
};