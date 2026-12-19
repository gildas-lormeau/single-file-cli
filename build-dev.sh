#!/usr/bin/env bash

set -e

ESBUILD_PACKAGE="npm:esbuild@0.27.7"
WEB_STREAMS_PACKAGE="npm:web-streams-polyfill@4.3.0"

project_dir=$(pwd)
build_dir=$(mktemp -d)
trap 'rm -rf "$build_dir"' EXIT

(cd "$build_dir" && deno install --vendor --quiet --minimum-dependency-age=0 "$WEB_STREAMS_PACKAGE")

echo "
import { build } from '$ESBUILD_PACKAGE';

const core = '$project_dir/../single-file-core';
const lib = '$project_dir/lib-dev';

await build({
  entryPoints: [
    core + '/single-file.js'
  ],
  bundle: true,
  globalName: 'singlefile',
  outdir: lib,
  platform: 'browser',
  sourcemap: false,
  minify: false,
  format: 'iife',
  plugins: [],
});

await build({
  entryPoints: [
    core + '/single-file-bootstrap.js'
  ],
  bundle: true,
  globalName: 'singlefileBootstrap',
  outdir: lib,
  platform: 'browser',
  sourcemap: false,
  minify: false,
  format: 'iife',
  plugins: [],
});

await build({
  entryPoints: [
    core + '/single-file-hooks-frames.js'
  ],
  bundle: true,
  outdir: lib,
  platform: 'browser',
  sourcemap: false,
  minify: false,
  format: 'iife',
  plugins: [],
});

await build({
  entryPoints: [
    core + '/vendor/zip/zip.min.js'
  ],
  bundle: true,
  globalName: 'zip',
  outdir: lib,
  platform: 'browser',
  sourcemap: false,
  minify: false,
  format: 'iife',
  plugins: [],
});

await build({
  entryPoints: [
    core + '/single-file-archive.js'
  ],
  bundle: true,
  outfile: lib + '/single-file-archive.js',
  platform: 'neutral',
  sourcemap: false,
  minify: false,
  format: 'esm',
  plugins: [],
});

await build({
  entryPoints: [
    core + '/core/filename.js'
  ],
  bundle: true,
  outfile: lib + '/single-file-filename.js',
  platform: 'neutral',
  sourcemap: false,
  minify: false,
  format: 'esm',
  plugins: [],
});

await build({
  entryPoints: [
    core + '/core/opentimestamps.js'
  ],
  bundle: true,
  outfile: lib + '/single-file-opentimestamps.js',
  platform: 'neutral',
  sourcemap: false,
  minify: false,
  format: 'esm',
  plugins: [],
});

const SCRIPTS = [
	lib + '/single-file.js',
	lib + '/single-file-bootstrap.js',
	lib + '/zip.min.js'
];

let script = '';
const scripts = SCRIPTS.map(script => Deno.readTextFile(script));
const sources = await Promise.all(scripts);
script += 'const script = ' + JSON.stringify(sources.join(';')) + ';';
const hookScript = await Deno.readTextFile(lib + '/single-file-hooks-frames.js');
script += 'const hookScript = ' + JSON.stringify(hookScript) + ';';
const zipScript = await Deno.readTextFile(lib + '/zip.min.js');
script += 'const zipScript = ' + JSON.stringify(zipScript) + ';';
const webStreamsPonyfill = await Deno.readTextFile('$build_dir/node_modules/web-streams-polyfill/dist/ponyfill.js');
script += 'const webStreamsPonyfill = ' + JSON.stringify(webStreamsPonyfill) + ';';
script += 'export { script, zipScript, hookScript, webStreamsPonyfill };';
await Deno.writeTextFile(lib + '/single-file-bundle.js', script)
await Promise.all(SCRIPTS.map(script => Deno.remove(script)));
await Deno.remove(lib + '/single-file-hooks-frames.js');
const version = JSON.parse(await Deno.readTextFile('$project_dir/deno.json')).version;
await Deno.writeTextFile(lib + '/version.js', 'export const version = ' + JSON.stringify(version) + ';');
" | (
	# run from the temporary directory, as build.sh does: from here Deno would look for esbuild in
	# this project's node_modules, which does not carry it
	cd "$build_dir" && deno run --allow-read --allow-write --allow-net --allow-run --allow-env --lock="$build_dir/build.lock" -
)

# Stage a runnable tree in .dev/, with the freshly built artifacts overlaid on the hand-written
# files from lib/. Generated code never lands in the tracked lib/ directory, so a dev build cannot
# leave an unminified bundle where the release one belongs, and using the dev build is something you
# opt into by invoking .dev/single-file rather than something you get by forgetting to rebuild.
rm -rf .dev
mkdir -p .dev
cp ./single-file ./single-file-node.js ./single-file-launcher.js ./single-file-cli-api.js ./options.js ./deno.json ./package.json .dev/
cp -R ./resources .dev/resources
cp -R ./lib .dev/lib
cp lib-dev/* .dev/lib/

core_revision=$(git -C ../single-file-core rev-parse --short HEAD 2>/dev/null || echo "unknown")
if [ -n "$(git -C ../single-file-core status --porcelain 2>/dev/null | head -1)" ]; then
	core_revision="$core_revision+uncommitted"
fi
version=$(deno eval "console.log(JSON.parse(Deno.readTextFileSync('deno.json')).version)")
echo "export const version = \"$version-dev+$core_revision\";" > .dev/lib/version.js

echo
echo "Dev build ready: $version-dev+$core_revision"
echo "  run it with:  node .dev/single-file <url> <output>"
echo "  tracked lib/ is untouched; .dev/ and lib-dev/ are git-ignored"