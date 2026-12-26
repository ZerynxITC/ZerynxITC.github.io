#!/usr/bin/env bash
set -euo pipefail

: "${CLOUDFLARE_API_TOKEN:?missing Cloudflare token}"
: "${GITHUB_RUN_ID:?missing GitHub run id}"
command -v jq >/dev/null
command -v curl >/dev/null

api() {
  curl --fail-with-body --silent --show-error --retry 4 --retry-all-errors --retry-delay 2 \
    -H "Authorization: Bearer $CLOUDFLARE_API_TOKEN" \
    -H "Content-Type: application/json" "$1"
}

accounts="$(api "https://api.cloudflare.com/client/v4/accounts?per_page=100")"
[[ "$(jq '.result|length' <<<"$accounts")" == "1" ]] || { echo "::error::Ambiguous Cloudflare account"; exit 1; }
CF_ACCOUNT_ID="$(jq -r '.result[0].id' <<<"$accounts")"
echo "::add-mask::$CF_ACCOUNT_ID"
meta="$(api "https://api.cloudflare.com/client/v4/accounts/$CF_ACCOUNT_ID/workers/subdomain")"
CF_WORKERS_SUBDOMAIN="$(jq -r '.result.subdomain//empty' <<<"$meta")"
[[ "$CF_WORKERS_SUBDOMAIN" == "zerynx-core-i7-new" ]] || { echo "::error::Wrong workers.dev subdomain"; exit 1; }
export CF_ACCOUNT_ID CLOUDFLARE_ACCOUNT_ID="$CF_ACCOUNT_ID" CF_WORKERS_SUBDOMAIN
export CF_ALLOW_RESOURCE_CREATE=false
export ZERYNX_DEPENDENCY_SUFFIX="-live"
export ZERYNX_OPTIMIZER_SUFFIX="$ZERYNX_DEPENDENCY_SUFFIX"

echo "Target account and new workers.dev subdomain verified."
npm install --no-audit --no-fund
npm run typecheck
npm test
node scripts/provision-cloudflare.mjs
node --experimental-strip-types cluster/generate-configs.mjs
npm run validate:fleet
for config in cluster/generated/*.toml recovery/generated/*.toml; do
  worker="$(basename "$config" .toml)"
  npx wrangler deploy --dry-run --outdir "/tmp/$worker" --config "$config"
done

npx wrangler d1 migrations apply DB --remote --config cluster/generated/wrangler.zerynx-core-01-v2.toml
npx wrangler d1 migrations apply RADAR_DB --remote --config cluster/generated/wrangler.zerynx-radar-pool-01.toml
npx wrangler d1 migrations apply DB --remote --config recovery/generated/wrangler.zerynx-recovery-repair.toml

derive_token() { printf '%s' "$1" | openssl dgst -sha256 -hmac "$CLOUDFLARE_API_TOKEN" -binary | xxd -p -c 64; }
tester_token="$(derive_token "zerynx:$CF_ACCOUNT_ID:tester")"
radar_token="$(derive_token "zerynx:$CF_ACCOUNT_ID:radar")"
cluster_token="$(derive_token "zerynx:$CF_ACCOUNT_ID:cluster")"
admin_token="$(derive_token "zerynx:$CF_ACCOUNT_ID:admin")"
usage_token="$(derive_token "zerynx:$CF_ACCOUNT_ID:usage")"
internal_json="$(jq -cn --arg admin "$admin_token" --arg usage "$usage_token" '{admin:$admin,usage:$usage}')"
for secret in "$tester_token" "$radar_token" "$cluster_token" "$admin_token" "$usage_token" "$internal_json"; do echo "::add-mask::$secret"; done
export TESTER_TOKEN="$tester_token" RADAR_TOKEN="$radar_token" CLUSTER_INTERNAL_TOKEN="$cluster_token"
mkdir -p "$RUNNER_TEMP/zerynx-live-secrets"
jq -n --arg token "$tester_token" '{PROBE_TOKEN:$token}' > "$RUNNER_TEMP/zerynx-live-secrets/tester.json"
jq -n --arg tester "$tester_token" --arg internal "$internal_json" '{TESTER_TOKEN:$tester,INTERNAL_TOKENS_JSON:$internal}' > "$RUNNER_TEMP/zerynx-live-secrets/core.json"
jq -n --arg token "$radar_token" '{INTERNAL_TOKEN:$token}' > "$RUNNER_TEMP/zerynx-live-secrets/radar.json"
jq -n --arg token "$cluster_token" '{INTERNAL_TOKEN:$token}' > "$RUNNER_TEMP/zerynx-live-secrets/optimizer.json"
jq -n --arg cluster "$cluster_token" --arg radar "$radar_token" --arg tester "$tester_token" '{CLUSTER_INTERNAL_TOKEN:$cluster,RADAR_TOKEN:$radar,TESTER_TOKEN:$tester}' > "$RUNNER_TEMP/zerynx-live-secrets/coordinator.json"
chmod 600 "$RUNNER_TEMP/zerynx-live-secrets/"*.json

for index in 01 02 03; do
  worker="zerynx-config-tester-$index$ZERYNX_DEPENDENCY_SUFFIX"
  scripts="$(api "https://api.cloudflare.com/client/v4/accounts/$CF_ACCOUNT_ID/workers/scripts")"
  exists="$(jq -r --arg name "$worker" '[.result[]? | select(.id==$name)] | length' <<<"$scripts")"
  if [[ "$exists" != "1" ]]; then
    npx wrangler deploy --config "cluster/generated/wrangler.zerynx-config-tester-$index.toml" --secrets-file "$RUNNER_TEMP/zerynx-live-secrets/tester.json"
  else
    echo "$worker exists; reusing without overwrite."
  fi
  response="$(mktemp)"
  passed=0
  for attempt in 1 2 3 4 5 6; do
    status="$(curl -sS --max-time 15 -o "$response" -w '%{http_code}' "https://$worker.$CF_WORKERS_SUBDOMAIN.workers.dev/health?probe=$GITHUB_RUN_ID-$attempt" || true)"
    if [[ "$status" == "200" ]] && jq -e '.ok==true and .role=="tester"' "$response" >/dev/null 2>&1; then passed=1; break; fi
    if grep -Eqi 'error code:? 1101|worker threw exception|exception while executing' "$response"; then
      echo "::error::RUNTIME_1101 $worker; isolated Tester candidate."
      cat "$response"; rm -f "$response"; exit 11
    fi
    sleep 4
  done
  [[ "$passed" == "1" ]] || { cat "$response"; rm -f "$response"; echo "::error::Tester $index readiness failed."; exit 1; }
  rm -f "$response"
  echo "TESTER_${index}_HEALTHY=$worker"
done

probe_with_propagation() {
  local base="$1" path="$2" response="$3" attempt_no status
  for attempt_no in $(seq 1 12); do
    status="$(curl -sS --max-time 20 -o "$response" -w '%{http_code}' "$base$path?probe=$GITHUB_RUN_ID-$attempt_no" || true)"
    if grep -Eqi 'error code:? 1042' "$response"; then
      echo "Worker route propagation 1042; retry $attempt_no/12." >&2
      sleep 10
      continue
    fi
    printf '%s' "$status"
    return 0
  done
  printf '1042'
}

declare -A core_names=()
healthy_count=0
for index in 01 02 05 06 07; do
  source_config="cluster/generated/wrangler.zerynx-core-$index-v2.toml"
  core_ok=0
  for attempt in 01 02 03; do
    candidate="zerynx-core-$index-live-candidate-$attempt"
    config="cluster/generated/core-live-candidate.toml"
    sed "s/name = \"zerynx-core-$index-v2\"/name = \"$candidate\"/" "$source_config" > "$config"
    scripts="$(api "https://api.cloudflare.com/client/v4/accounts/$CF_ACCOUNT_ID/workers/scripts")"
    exists="$(jq -r --arg name "$candidate" '[.result[]? | select(.id==$name)] | length' <<<"$scripts")"
    if [[ "$exists" != "1" ]]; then
      npx wrangler deploy --config "$config" --secrets-file "$RUNNER_TEMP/zerynx-live-secrets/core.json"
    else
      echo "$candidate exists; reusing without overwrite."
    fi
    base="https://$candidate.$CF_WORKERS_SUBDOMAIN.workers.dev"
    response="$(mktemp)"
    runtime_status="$(probe_with_propagation "$base" "/__runtime" "$response")"
    if grep -Eqi 'error code:? 1101|worker threw exception|exception while executing' "$response"; then
      echo "::error::RUNTIME_1101 $candidate; quarantined and preserved."
      rm -f "$response"; continue
    fi
    if [[ "$runtime_status" != "200" ]] || ! jq -e --arg id "$index" '.ok==true and .role=="core" and .core_id==$id' "$response" >/dev/null 2>&1; then
      echo "::warning::Core $index runtime candidate $attempt not ready; trying another."
      rm -f "$response"; continue
    fi
    config_status="$(probe_with_propagation "$base" "/__config" "$response")"
    if grep -Eqi 'error code:? 1101|worker threw exception|exception while executing' "$response"; then
      echo "::error::RUNTIME_1101 $candidate config probe; quarantined."
      rm -f "$response"; continue
    fi
    if [[ "$config_status" != "200" ]] || ! jq -e '.ok==true' "$response" >/dev/null 2>&1; then
      echo "::warning::Core $index configuration candidate $attempt not ready; trying another."
      rm -f "$response"; continue
    fi
    health_status="$(probe_with_propagation "$base" "/health" "$response")"
    if grep -Eqi 'error code:? 1101|worker threw exception|exception while executing' "$response"; then
      echo "::error::RUNTIME_1101 $candidate dependency probe; quarantined."
      rm -f "$response"; continue
    fi
    if [[ "$health_status" == "200" ]] && jq -e --arg id "$index" '.ok==true and .role=="core" and .core_id==$id and .databases.main==true and .databases.radar==true and .databases.telemetry==true and .kv.rate_limit==true and .kv.bot_state==true' "$response" >/dev/null 2>&1; then
      core_names["$index"]="$candidate"
      healthy_count=$((healthy_count+1))
      echo "CORE_${index}_HEALTHY=$candidate"
      core_ok=1
      rm -f "$response"
      break
    fi
    echo "::warning::Core $index dependency candidate $attempt not ready; trying another."
    rm -f "$response"
  done
  if [[ "$core_ok" != "1" ]]; then echo "::warning::Core $index has no healthy candidate after three attempts."; fi
done

pool_json="$(jq -cn \
  --arg c01 "${core_names[01]:-}" --arg c02 "${core_names[02]:-}" \
  --arg c05 "${core_names[05]:-}" --arg c06 "${core_names[06]:-}" --arg c07 "${core_names[07]:-}" \
  '{ "01":(if $c01=="" then null else $c01 end),
     "02":(if $c02=="" then null else $c02 end),
     "03":null,"04":null,
     "05":(if $c05=="" then null else $c05 end),
     "06":(if $c06=="" then null else $c06 end),
     "07":(if $c07=="" then null else $c07 end) }')"
[[ "$healthy_count" -ge 3 ]] || { echo "::error::Fewer than three synchronized healthy Cores; no production cutover."; exit 1; }
export ZERYNX_CORE_POOL_JSON="$pool_json"
echo "ZERYNX_CORE_POOL_JSON=$pool_json" >> "$GITHUB_ENV"
node --experimental-strip-types cluster/generate-configs.mjs
npm run validate:fleet

for index in 01 02 03 04; do
  worker="zerynx-radar-pool-$index$ZERYNX_DEPENDENCY_SUFFIX"
  scripts="$(api "https://api.cloudflare.com/client/v4/accounts/$CF_ACCOUNT_ID/workers/scripts")"
  exists="$(jq -r --arg name "$worker" '[.result[]? | select(.id==$name)] | length' <<<"$scripts")"
  if [[ "$exists" != "1" ]]; then
    npx wrangler deploy --config "cluster/generated/wrangler.zerynx-radar-pool-$index.toml" --secrets-file "$RUNNER_TEMP/zerynx-live-secrets/radar.json"
  else
    echo "$worker exists; reusing without overwrite."
  fi
  response="$(mktemp)"
  status="$(probe_with_propagation "https://$worker.$CF_WORKERS_SUBDOMAIN.workers.dev" "/health" "$response")"
  if [[ "$status" != "200" ]] || ! jq -e '.ok==true and .role=="radar"' "$response" >/dev/null 2>&1; then
    cat "$response"; rm -f "$response"; echo "::error::Radar $index readiness failed."; exit 1
  fi
  rm -f "$response"
done

optimizer="zerynx-optimizer-01$ZERYNX_DEPENDENCY_SUFFIX"
scripts="$(api "https://api.cloudflare.com/client/v4/accounts/$CF_ACCOUNT_ID/workers/scripts")"
exists="$(jq -r --arg name "$optimizer" '[.result[]? | select(.id==$name)] | length' <<<"$scripts")"
if [[ "$exists" != "1" ]]; then npx wrangler deploy --config "cluster/generated/wrangler.zerynx-optimizer-01.toml" --secrets-file "$RUNNER_TEMP/zerynx-live-secrets/optimizer.json"; else echo "$optimizer exists; reusing without overwrite."; fi
response="$(mktemp)"
status="$(probe_with_propagation "https://$optimizer.$CF_WORKERS_SUBDOMAIN.workers.dev" "/health" "$response")"
if [[ "$status" != "200" ]] || ! jq -e '.ok==true and .role=="optimizer"' "$response" >/dev/null 2>&1; then
  cat "$response"; rm -f "$response"; echo "::error::Optimizer readiness failed."; exit 1
fi
rm -f "$response"

for index in 01 02 03 04; do
  worker="zerynx-gateway-$index"
  scripts="$(api "https://api.cloudflare.com/client/v4/accounts/$CF_ACCOUNT_ID/workers/scripts")"
  exists="$(jq -r --arg name "$worker" '[.result[]? | select(.id==$name)] | length' <<<"$scripts")"
  if [[ "$exists" != "1" ]]; then npx wrangler deploy --config "cluster/generated/wrangler.zerynx-gateway-$index.toml"; else echo "$worker exists; not overwriting."; fi
  response="$(mktemp)"
  status="$(probe_with_propagation "https://$worker.$CF_WORKERS_SUBDOMAIN.workers.dev" "/health" "$response")"
  if [[ "$status" != "200" ]] || ! jq -e '.ok==true and .role=="gateway" and .configured_cores>=3 and .healthy_cores>=3 and .total_cores==7' "$response" >/dev/null 2>&1; then
    cat "$response"; rm -f "$response"; echo "::error::Gateway $index readiness failed."; exit 1
  fi
  rm -f "$response"
done

worker="zerynx-coordinator-01"
scripts="$(api "https://api.cloudflare.com/client/v4/accounts/$CF_ACCOUNT_ID/workers/scripts")"
exists="$(jq -r --arg name "$worker" '[.result[]? | select(.id==$name)] | length' <<<"$scripts")"
if [[ "$exists" != "1" ]]; then npx wrangler deploy --config "cluster/generated/wrangler.zerynx-coordinator-01.toml" --secrets-file "$RUNNER_TEMP/zerynx-live-secrets/coordinator.json"; else echo "$worker exists; not overwriting."; fi
base="https://$worker.$CF_WORKERS_SUBDOMAIN.workers.dev"
response="$(mktemp)"
runtime_status="$(probe_with_propagation "$base" "/health" "$response")"
if [[ "$runtime_status" != "200" ]] || ! jq -e '.ok==true and .role=="coordinator"' "$response" >/dev/null 2>&1; then
  cat "$response"; rm -f "$response"; echo "::error::Coordinator runtime readiness failed."; exit 1
fi
full_status="$(probe_with_propagation "$base" "/api/v1/health" "$response")"
if [[ "$full_status" != "200" ]] || ! jq -e '.ok==true and .role=="coordinator" and .configured_core_count>=3 and (.cores|length)==.configured_core_count and (.radars|length)==4 and (.testers|length)==3 and (.optimizer|length)==1' "$response" >/dev/null 2>&1; then
  cat "$response"; rm -f "$response"; echo "::error::Coordinator dependency health failed."; exit 1
fi
rm -f "$response"

for index in 01 02; do
  worker="zerynx-subscription-$index"
  scripts="$(api "https://api.cloudflare.com/client/v4/accounts/$CF_ACCOUNT_ID/workers/scripts")"
  exists="$(jq -r --arg name "$worker" '[.result[]? | select(.id==$name)] | length' <<<"$scripts")"
  if [[ "$exists" != "1" ]]; then npx wrangler deploy --config "cluster/generated/wrangler.zerynx-subscription-$index.toml"; else echo "$worker exists; not overwriting."; fi
  response="$(mktemp)"
  status="$(probe_with_propagation "https://$worker.$CF_WORKERS_SUBDOMAIN.workers.dev" "/health" "$response")"
  if [[ "$status" != "200" ]] || ! jq -e '.ok==true and .role=="subscription-delivery" and .status=="ready"' "$response" >/dev/null 2>&1; then
    cat "$response"; rm -f "$response"; echo "::error::Subscription delivery $index readiness failed."; exit 1
  fi
  rm -f "$response"
done

{
  echo "## New Cloudflare account deployment"
  echo
  echo "- Target: zerynx-core-i7-new.workers.dev"
  echo "- Synchronized Tester/Core/Coordinator tokens generated and applied in one run."
  echo "- Confirmed 1101 Core candidates remain isolated and preserved."
  echo "- Active logical Core IDs: $(jq -r 'to_entries|map(select(.value!=null)|.key)|join(", ")' <<<"$pool_json")"
  echo "- Four D1/KV-backed route services and subscription delivery health-checked."
  echo "- No throughput or geographic egress claims are made by health probes."
} >> "$GITHUB_STEP_SUMMARY"

echo "LIVE_SERVICE_PLANE_HEALTHY"
