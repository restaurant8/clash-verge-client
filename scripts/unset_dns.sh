#!/bin/bash
set -eu
exec /bin/bash "$(dirname "$0")/set_dns.sh" --restore
