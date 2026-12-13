#!/bin/bash
#
# Firebase Admin Script Runner
# This script helps run TypeScript admin scripts with proper Firebase authentication
#

SCRIPT_NAME="${1}"

if [ -z "$SCRIPT_NAME" ]; then
  echo "Usage: $0 <script.ts>"
  exit 1
fi

# Signs in with gcloud Application Default Credentials instead of a downloaded
# service-account key; see scripts/lib/admin-credentials.sh.
source "$(dirname "$0")/scripts/lib/admin-credentials.sh"

npx ts-node "$SCRIPT_NAME"
