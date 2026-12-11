#!/usr/bin/env bash
set -euo pipefail

SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
SCRIPT_PATH="$SCRIPT_DIR/$(basename "${BASH_SOURCE[0]}")"
DEFAULT_APP_DIR="$(cd "$SCRIPT_DIR/../.." && pwd)"

APP_DIR="${APP_DIR:-$DEFAULT_APP_DIR}"
GIT_BRANCH="${GIT_BRANCH:-main}"
BACKEND_DIR="$APP_DIR/backend"
FRONTEND_DIR="$APP_DIR/client/OMS"
FRONTEND_BUILD_DIR="$FRONTEND_DIR/dist"
FRONTEND_DEPLOY_DIR="${FRONTEND_DEPLOY_DIR:-$FRONTEND_BUILD_DIR}"
PM2_CONFIG="$APP_DIR/deploy/pm2/ecosystem.config.cjs"
BACKEND_ENV_FILE="${BACKEND_ENV_FILE:-$BACKEND_DIR/.env.production}"
FRONTEND_ENV_FILE="${FRONTEND_ENV_FILE:-$FRONTEND_DIR/.env.production}"
BACKEND_HEALTHCHECK_URL="${BACKEND_HEALTHCHECK_URL:-http://127.0.0.1:8008/healthz}"
FRONTEND_HEALTHCHECK_URL="${FRONTEND_HEALTHCHECK_URL:-}"
VALIDATE_NGINX="${VALIDATE_NGINX:-false}"
RELOAD_NGINX="${RELOAD_NGINX:-false}"

is_truthy() {
  local value="${1:-}"
  case "${value,,}" in
    1|true|yes|on)
      return 0
      ;;
    *)
      return 1
      ;;
  esac
}

get_env_value() {
  local name="$1"
  local shell_value="${!name:-}"
  if [[ -n "$shell_value" ]]; then
    echo "$shell_value"
    return
  fi

  if [[ ! -f "$BACKEND_ENV_FILE" ]]; then
    echo ""
    return
  fi

  local line
  line="$(grep -E "^[[:space:]]*${name}[[:space:]]*=" "$BACKEND_ENV_FILE" | tail -n 1 || true)"
  line="${line#*=}"
  line="${line%$'\r'}"
  line="${line%\"}"
  line="${line#\"}"
  line="${line%\'}"
  line="${line#\'}"
  echo "$line"
}

count_online_pm2_app() {
  local app_name="$1"
  pm2 jlist | APP_NAME="$app_name" node -e '
let input = "";
process.stdin.on("data", chunk => input += chunk);
process.stdin.on("end", () => {
  const apps = JSON.parse(input || "[]");
  const appName = process.env.APP_NAME;
  const count = apps.filter(app =>
    app.name === appName &&
    app.pm2_env &&
    app.pm2_env.status === "online"
  ).length;
  console.log(count);
});
'
}

run_with_optional_sudo() {
  if [[ "$(id -u)" -eq 0 ]]; then
    "$@"
    return
  fi

  if ! command -v sudo >/dev/null 2>&1; then
    echo "sudo is required to run: $*"
    exit 1
  fi

  sudo "$@"
}

log() {
  echo
  echo "==> $1"
}

require_path() {
  local path="$1"
  local label="$2"

  if [[ ! -e "$path" ]]; then
    echo "Missing $label: $path"
    exit 1
  fi
}

sync_frontend_build() {
  if [[ "$FRONTEND_DEPLOY_DIR" == "$FRONTEND_BUILD_DIR" ]]; then
    echo "Frontend is served directly from $FRONTEND_BUILD_DIR"
    return
  fi

  mkdir -p "$FRONTEND_DEPLOY_DIR"

  if command -v rsync >/dev/null 2>&1; then
    rsync -a --delete "$FRONTEND_BUILD_DIR"/ "$FRONTEND_DEPLOY_DIR"/
    return
  fi

  cp -a "$FRONTEND_BUILD_DIR"/. "$FRONTEND_DEPLOY_DIR"/
}

echo "Deploying branch '$GIT_BRANCH' from $APP_DIR"

require_path "$APP_DIR" "app directory"
require_path "$BACKEND_DIR" "backend directory"
require_path "$FRONTEND_DIR" "frontend directory"
require_path "$PM2_CONFIG" "PM2 config"
require_path "$BACKEND_ENV_FILE" "backend env file"
require_path "$FRONTEND_ENV_FILE" "frontend env file"

log "Updating repository"
cd "$APP_DIR"

git fetch --all --prune
git checkout "$GIT_BRANCH"
git reset --hard "origin/$GIT_BRANCH"

if [[ "${OMS_DEPLOY_REEXEC:-0}" != "1" ]]; then
  export OMS_DEPLOY_REEXEC=1
  exec bash "$SCRIPT_PATH" "$@"
fi

log "Installing backend dependencies"
cd "$BACKEND_DIR"
PUPPETEER_CACHE_DIR="${PUPPETEER_CACHE_DIR:-$(get_env_value PUPPETEER_CACHE_DIR)}"
PUPPETEER_CACHE_DIR="${PUPPETEER_CACHE_DIR:-$BACKEND_DIR/.cache/puppeteer}"
export PUPPETEER_CACHE_DIR
mkdir -p "$PUPPETEER_CACHE_DIR"
# npm ci removes node_modules; never run it against a serving backend.
DEPENDENCY_STAGE="$(mktemp -d "$BACKEND_DIR/.deploy-deps.XXXXXX")"
PREVIOUS_DEPENDENCIES="$DEPENDENCY_STAGE/previous-node_modules"
DEPENDENCIES_SWITCHED=false
OMS_PAUSED=false
restore_dependencies_on_exit() {
  local status=$?
  trap - EXIT
  if [[ "$status" -ne 0 && "$DEPENDENCIES_SWITCHED" == true && -d "$PREVIOUS_DEPENDENCIES" ]]; then
    mv "$BACKEND_DIR/node_modules" "$DEPENDENCY_STAGE/failed-node_modules"
    mv "$PREVIOUS_DEPENDENCIES" "$BACKEND_DIR/node_modules"
  fi
  if [[ "$status" -ne 0 && "$OMS_PAUSED" == true ]]; then
    for app in oms-backend oms-worker oms-qc-image-worker; do
      if pm2 describe "$app" >/dev/null 2>&1; then pm2 restart "$app" || true; fi
    done
  fi
  rm -rf -- "$DEPENDENCY_STAGE"
  exit "$status"
}
trap restore_dependencies_on_exit EXIT
cp package.json package-lock.json "$DEPENDENCY_STAGE/"
if [[ -f .npmrc ]]; then cp .npmrc "$DEPENDENCY_STAGE/"; fi
npm ci --omit=dev --prefix "$DEPENDENCY_STAGE"
node -e 'for (const name of ["mongoose", "express"]) require(require.resolve(name, { paths: [process.argv[1]] }));' "$DEPENDENCY_STAGE"

log "Installing frontend dependencies"
cd "$FRONTEND_DIR"
npm ci
log "Building frontend"
npm run build
cd "$BACKEND_DIR"

log "Pausing OMS before replacing backend dependencies"
OMS_PAUSED=true
for app in oms-backend oms-worker oms-qc-image-worker; do
  if pm2 describe "$app" >/dev/null 2>&1; then pm2 stop "$app"; fi
done
if [[ -d "$BACKEND_DIR/node_modules" ]]; then mv "$BACKEND_DIR/node_modules" "$PREVIOUS_DEPENDENCIES"; fi
if ! mv "$DEPENDENCY_STAGE/node_modules" "$BACKEND_DIR/node_modules"; then
  if [[ -d "$PREVIOUS_DEPENDENCIES" ]]; then mv "$PREVIOUS_DEPENDENCIES" "$BACKEND_DIR/node_modules"; fi
  exit 1
fi
DEPENDENCIES_SWITCHED=true
log "Installing Chromium for PDF exports"
npx puppeteer browsers install chrome
NODE_ENV=production npm run check:env
NODE_ENV=production npm run update:table-template-fields
NODE_ENV=production npm run seed:table-sub-product-type
NODE_ENV=production npm run update:product-type-pims-fields
NODE_ENV=production npm run update:remove-pims-template-group
NODE_ENV=production npm run update:table-product-spec-groups
NODE_ENV=production node scripts/backfillQcMismatchReviews.js

log "Publishing frontend build"
sync_frontend_build

log "Restarting backend via PM2 cluster mode"
cd "$APP_DIR"

DEPLOYED_COMMIT_SHA="$(git rev-parse HEAD)"
DEPLOY_COMMIT_FILE="$BACKEND_DIR/.deploy-commit-sha"
printf '%s\n' "$DEPLOYED_COMMIT_SHA" > "${DEPLOY_COMMIT_FILE}.tmp"
mv -f "${DEPLOY_COMMIT_FILE}.tmp" "$DEPLOY_COMMIT_FILE"
export APP_COMMIT_SHA="$DEPLOYED_COMMIT_SHA"

if pm2 describe oms-backend >/dev/null 2>&1; then
  pm2 reload "$PM2_CONFIG" --only oms-backend --update-env
else
  pm2 start "$PM2_CONFIG" --only oms-backend --update-env
fi

REDIS_JOBS_ENABLED_EFFECTIVE="$(get_env_value REDIS_JOBS_ENABLED)"
if pm2 describe oms-worker >/dev/null 2>&1; then
  pm2 restart "$PM2_CONFIG" --only oms-worker --update-env
else
  pm2 start "$PM2_CONFIG" --only oms-worker --update-env
fi

if is_truthy "$REDIS_JOBS_ENABLED_EFFECTIVE"; then
  if pm2 describe oms-qc-image-worker >/dev/null 2>&1; then
    pm2 restart "$PM2_CONFIG" --only oms-qc-image-worker --update-env
  else
    pm2 start "$PM2_CONFIG" --only oms-qc-image-worker --update-env
  fi
else
  pm2 delete oms-qc-image-worker >/dev/null 2>&1 || true
fi

pm2 save

log "Verifying PM2 processes"

EXPECTED_PM2_WEB_INSTANCES="${EXPECTED_PM2_WEB_INSTANCES:-$(get_env_value PM2_WEB_INSTANCES)}"
EXPECTED_PM2_WEB_INSTANCES="${EXPECTED_PM2_WEB_INSTANCES:-2}"
PM2_VERIFY_TIMEOUT_SECONDS="${PM2_VERIFY_TIMEOUT_SECONDS:-30}"
RUNNING_PM2_WEB_INSTANCES=0

for ((attempt=1; attempt<=PM2_VERIFY_TIMEOUT_SECONDS; attempt++)); do
  RUNNING_PM2_WEB_INSTANCES="$(count_online_pm2_app oms-backend)"

  if [[ "$RUNNING_PM2_WEB_INSTANCES" -eq "$EXPECTED_PM2_WEB_INSTANCES" ]]; then
    break
  fi

  echo "Waiting for oms-backend: $RUNNING_PM2_WEB_INSTANCES/$EXPECTED_PM2_WEB_INSTANCES online (attempt $attempt/$PM2_VERIFY_TIMEOUT_SECONDS)"
  sleep 1
done

if [[ "$RUNNING_PM2_WEB_INSTANCES" -ne "$EXPECTED_PM2_WEB_INSTANCES" ]]; then
  echo "Expected $EXPECTED_PM2_WEB_INSTANCES oms-backend PM2 instances, but found $RUNNING_PM2_WEB_INSTANCES after ${PM2_VERIFY_TIMEOUT_SECONDS}s"
  pm2 list
  exit 1
fi

echo "oms-backend is running with $RUNNING_PM2_WEB_INSTANCES instance(s)"

EXPECTED_PM2_WORKER_INSTANCES="${EXPECTED_PM2_WORKER_INSTANCES:-$(get_env_value PM2_WORKER_INSTANCES)}"
EXPECTED_PM2_WORKER_INSTANCES="${EXPECTED_PM2_WORKER_INSTANCES:-1}"
RUNNING_PM2_WORKER_INSTANCES="$(count_online_pm2_app oms-worker)"

if [[ "$RUNNING_PM2_WORKER_INSTANCES" -ne "$EXPECTED_PM2_WORKER_INSTANCES" ]]; then
  echo "Expected $EXPECTED_PM2_WORKER_INSTANCES oms-worker PM2 instance(s), but found $RUNNING_PM2_WORKER_INSTANCES"
  pm2 list
  exit 1
fi

echo "oms-worker is running with $RUNNING_PM2_WORKER_INSTANCES instance(s)"

if is_truthy "$REDIS_JOBS_ENABLED_EFFECTIVE"; then
  RUNNING_PM2_QC_IMAGE_WORKER_INSTANCES="$(count_online_pm2_app oms-qc-image-worker)"
  if [[ "$RUNNING_PM2_QC_IMAGE_WORKER_INSTANCES" -ne 1 ]]; then
    echo "Expected 1 oms-qc-image-worker PM2 instance, but found $RUNNING_PM2_QC_IMAGE_WORKER_INSTANCES"
    pm2 list
    exit 1
  fi

  echo "oms-qc-image-worker is running with $RUNNING_PM2_QC_IMAGE_WORKER_INSTANCES instance(s)"
else
  echo "REDIS_JOBS_ENABLED is not true; BullMQ workers are disabled"
fi

pm2 list

if is_truthy "$VALIDATE_NGINX" && command -v nginx >/dev/null 2>&1; then
  log "Validating nginx config"
  run_with_optional_sudo nginx -t
fi

if is_truthy "$RELOAD_NGINX" && command -v systemctl >/dev/null 2>&1 && command -v nginx >/dev/null 2>&1; then
  log "Reloading nginx"
  run_with_optional_sudo systemctl reload nginx
fi

if command -v curl >/dev/null 2>&1; then
  log "Checking backend health"
  # HTTP health is required; commit reporting is diagnostic only.
  for i in {1..10}; do
    if curl --fail --silent --show-error "$BACKEND_HEALTHCHECK_URL" >/dev/null; then
      echo "Backend health check passed"
      break
    fi

    if [[ "$i" -eq 10 ]]; then
      echo "Backend health check failed after multiple attempts"
      exit 1
    fi

    echo "Backend not ready yet, retrying in 3 seconds..."
    sleep 3
  done

  PDF_STATUS_URL="${PDF_STATUS_URL:-http://127.0.0.1:8008/reports/pdf/status}"
  log "Checking PDF renderer route"
  PDF_STATUS_RESPONSE="$(curl --silent --show-error --write-out "\nHTTP_STATUS:%{http_code}" "$PDF_STATUS_URL" || true)"
  PDF_HTTP_CODE="$(printf '%s\n' "$PDF_STATUS_RESPONSE" | grep '^HTTP_STATUS:' | tail -n 1 | cut -d: -f2)"
  PDF_STATUS_BODY="$(printf '%s\n' "$PDF_STATUS_RESPONSE" | grep -v '^HTTP_STATUS:')"
  if [[ "$PDF_HTTP_CODE" != "200" ]]; then
    echo "PDF renderer route check failed with status ${PDF_HTTP_CODE:-unknown}:"
    echo "$PDF_STATUS_BODY"
    exit 1
  fi
  echo "PDF renderer route check passed"

  log "Verifying deployed backend commit"
  npm --prefix "$BACKEND_DIR" run verify:build-info

  if [[ -n "$FRONTEND_HEALTHCHECK_URL" ]]; then
    log "Checking frontend health"
    curl --fail --silent --show-error "$FRONTEND_HEALTHCHECK_URL" >/dev/null
  fi
fi

OMS_PAUSED=false
log "Deploy completed successfully"
echo "Backend:  $BACKEND_DIR"
echo "Frontend: $FRONTEND_DEPLOY_DIR"
