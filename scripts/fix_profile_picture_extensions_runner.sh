#!/bin/bash

# Signs in with gcloud Application Default Credentials; see lib/admin-credentials.sh.
source "$(dirname "$0")/lib/admin-credentials.sh"

cd "$(dirname "$0")/.."
npx ts-node scripts/fix_profile_picture_extensions.ts "$@"

