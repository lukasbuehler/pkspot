# Sourced by maintenance runners. They authenticate with Application Default
# Credentials instead of a downloaded service-account key:
#
#   gcloud auth application-default login
#   # or, to act as the Admin SDK service account:
#   gcloud auth application-default login \
#     --impersonate-service-account=<service-account-email>
#
# Long-lived key files are deliberately not required: they cannot be rotated
# automatically and give full project access if they leak. An explicitly set
# GOOGLE_APPLICATION_CREDENTIALS is still honoured.

export GOOGLE_CLOUD_PROJECT="${GOOGLE_CLOUD_PROJECT:-parkour-base-project}"

if [ -z "${GOOGLE_APPLICATION_CREDENTIALS:-}" ] \
  && ! gcloud auth application-default print-access-token >/dev/null 2>&1; then
  echo "❌ No Application Default Credentials found." >&2
  echo "" >&2
  echo "Sign in once with:" >&2
  echo "  gcloud auth application-default login" >&2
  echo "  gcloud auth application-default set-quota-project ${GOOGLE_CLOUD_PROJECT}" >&2
  exit 1
fi
