# The image is built from the sources next to this file, not from the package published on npm.
# It used to run `npm install single-file-cli`, so the image of a release had to wait for the
# registry to serve it (v2.2.1 shipped the previous version, v2.18.0 failed on a tarball that was
# not downloadable yet), it could not be built before the release, and `docker build .` in a clone
# ignored the clone.
#
# The first stage runs `npm pack`, so the image holds the files npm users get and nothing else:
# a file missing from the `files` list of package.json is missing here too. The lockfile is not in
# the package, it is added so that `npm ci` installs the dependencies it pins.
FROM node:24-alpine AS package

WORKDIR /src

COPY . .

RUN mkdir /out && npm pack --pack-destination /out && tar -xzf /out/*.tgz -C /out && cp package-lock.json /out/package/

FROM node:24-alpine

RUN apk add --no-cache chromium firefox ttf-freefont font-noto-emoji

COPY --from=package --chown=node:node /out/package /opt/single-file-cli

USER node

RUN cd /opt/single-file-cli && npm ci --omit=dev

WORKDIR /usr/src/app

ENTRYPOINT [ \
    "node", \
    "/opt/single-file-cli/single-file-node.js", \
    "--browser-single-process=false", \
    "--output-directory", "./out/", \
    "--dump-content" ]
