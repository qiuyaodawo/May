#!/bin/sh
set -eu
exec /opt/may/bin/node /opt/may/node_modules/@sortedyuan/maybecode/dist/bin.js acp --config /opt/may/config.json "$@"
