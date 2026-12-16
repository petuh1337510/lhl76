#!/usr/bin/env bash
set -euo pipefail

app_path="${1:-/opt/lhl76}"
release="${app_path}/release"
compose="${app_path}/docker-compose.production.yml"
environment="${app_path}/.env"
backup_dir="${app_path}/backups"

for file in "${release}/docker-compose.production.yml" "${release}/runtime.env" \
  "${release}/secrets/postgres_owner_password" "${release}/secrets/postgres_app_password" \
  "${release}/check-vk-photos.mjs"; do
  test -s "${file}" || { echo "Missing release file: ${file}" >&2; exit 1; }
done

mkdir -p "${backup_dir}"
rollback="$(mktemp -d "${app_path}/.rollback.XXXXXX")"
previous=0
if test -s "${environment}" && test -s "${compose}"; then
  previous=1
  cp -p "${environment}" "${rollback}/runtime.env"
  cp -p "${compose}" "${rollback}/docker-compose.production.yml"
fi
if test "${previous}" -ne 1; then
  echo "Existing production release is required; refusing to initialize a database" >&2
  exit 1
fi

# Allow only the application image and the VK photo integration secret to change.
# Database, media mounts and every other runtime setting must remain identical.
cmp -s <(sed '/^      VK_API_ACCESS_TOKEN: /d' "${compose}") \
  <(sed '/^      VK_API_ACCESS_TOKEN: /d' "${release}/docker-compose.production.yml") || {
  echo "Compose configuration changed; refusing automatic deployment" >&2
  exit 1
}
cmp -s <(sed '/^LHL76_IMAGE=/d; /^VK_API_ACCESS_TOKEN=/d' "${environment}") \
  <(sed '/^LHL76_IMAGE=/d; /^VK_API_ACCESS_TOKEN=/d' "${release}/runtime.env") || {
  echo "Runtime configuration changed beyond the image and VK token; refusing automatic deployment" >&2
  exit 1
}
for secret in postgres_owner_password postgres_app_password; do
  cmp -s "${app_path}/secrets/${secret}" "${release}/secrets/${secret}" || {
    echo "Database credentials changed; refusing automatic deployment" >&2
    exit 1
  }
done
grep -Fxq 'MEDIA_ROOT=/opt/lhl76/public-files' "${environment}" || {
  echo "Unexpected media root" >&2
  exit 1
}

running_db="$(docker compose --env-file "${environment}" -f "${compose}" ps -q db)"
running_app="$(docker compose --env-file "${environment}" -f "${compose}" ps -q app)"
test -n "${running_db}" && test -n "${running_app}" || {
  echo "Production containers are not running" >&2
  exit 1
}
db_mount="$(docker inspect --format '{{range .Mounts}}{{if eq .Destination "/var/lib/postgresql/data"}}{{.Type}}|{{.Name}}{{end}}{{end}}' "${running_db}")"
db_started_at="$(docker inspect --format '{{.State.StartedAt}}' "${running_db}")"
test "${db_mount}" = 'volume|lhl76_postgres_data' || {
  echo "Unexpected PostgreSQL volume" >&2
  exit 1
}
app_mounts="$(docker inspect --format '{{range .Mounts}}{{printf "%s|%s|%s|%t\n" .Destination .Type .Source .RW}}{{end}}' "${running_app}")"
for mount in \
  '/app/public/uploads|bind|/opt/lhl76/public-files/uploads|true' \
  '/app/public/legacy-media|bind|/opt/lhl76/public-files/legacy-media|false' \
  '/app/public/documents|bind|/opt/lhl76/public-files/documents|false' \
  '/app/public/images/optimized|bind|/opt/lhl76/public-files/images-optimized|true'; do
  grep -Fxq "${mount}" <<< "${app_mounts}" || {
    echo "Missing expected persistent media mount: ${mount}" >&2
    exit 1
  }
done

media_root="${app_path}/public-files"
media_manifest() {
  (cd "${media_root}" && find uploads legacy-media documents images-optimized \
    -type f -printf '%p\t%s\t%T@\n' | LC_ALL=C sort)
}
media_manifest > "${rollback}/media-before.txt"

db_counts() {
  printf '%s\n' 'SELECT (SELECT count(*) FROM "User"), (SELECT count(*) FROM "Player"), (SELECT count(*) FROM "Match"), (SELECT count(*) FROM "Goal"), (SELECT count(*) FROM "Penalty"), (SELECT count(*) FROM "PlayerStatistic"), (SELECT count(*) FROM "TeamStatistic");' |
    docker compose --env-file "${environment}" -f "${compose}" exec -T db \
      sh -ec 'PGOPTIONS="-c default_transaction_read_only=on" exec psql -XAt -F, -v ON_ERROR_STOP=1 -U "$POSTGRES_USER" -d "$POSTGRES_DB"'
}
counts_before="$(db_counts)"
IFS=, read -r -a before_values <<< "${counts_before}"
test "${#before_values[@]}" -eq 7 && test "${before_values[0]}" -gt 0 || {
  echo "Production database did not return expected populated tables" >&2
  exit 1
}

switched=0

restore_previous() {
  code="$?"
  trap - ERR
  if test "${switched}" -eq 1; then
    install -m 600 "${rollback}/runtime.env" "${environment}"
    install -m 600 "${rollback}/docker-compose.production.yml" "${compose}"
    docker compose --env-file "${environment}" -f "${compose}" up -d --no-deps --wait --wait-timeout 180 app || true
  fi
  echo "Release failed; previous configuration retained or restored; database and media were not rolled back" >&2
  rm -rf -- "${rollback}" "${release}"
  exit "${code}"
}
trap restore_previous ERR

stamp="$(date -u +%Y%m%dT%H%M%SZ)"
docker compose --env-file "${environment}" -f "${compose}" exec -T db \
  sh -ec 'PGOPTIONS="-c default_transaction_read_only=on" exec pg_dump -Fc --no-owner --no-acl -U "$POSTGRES_USER" -d "$POSTGRES_DB"' \
  > "${backup_dir}/postgres-${stamp}.dump"
test -s "${backup_dir}/postgres-${stamp}.dump"
chmod 600 "${backup_dir}/postgres-${stamp}.dump"
docker compose --env-file "${environment}" -f "${compose}" exec -T db \
  pg_restore -l < "${backup_dir}/postgres-${stamp}.dump" > /dev/null

# One-time VK news release. Rehearse the same SQL on a restored, disposable database first.
release_db() {
  docker compose --env-file "$environment" -f "$compose" exec -T db "$@"
}
release_sql() {
  release_db psql -XqAt -v ON_ERROR_STOP=1 -U lhl_owner -d "$1" "${@:2}"
}
news_schema() {
  release_sql "$1" <<'SQL'
SET lock_timeout = '5s';
SET statement_timeout = '60s';
BEGIN;
ALTER TABLE "News"
  ADD COLUMN IF NOT EXISTS "coverMode" TEXT,
  ADD COLUMN IF NOT EXISTS "vkSource" TEXT,
  ADD COLUMN IF NOT EXISTS "vkPublishedAt" TIMESTAMP(3),
  ADD COLUMN IF NOT EXISTS "vkMentions" JSONB,
  ADD COLUMN IF NOT EXISTS "extraVideos" TEXT[] NOT NULL DEFAULT ARRAY[]::TEXT[];
CREATE UNIQUE INDEX IF NOT EXISTS "News_vkSource_key" ON "News" ("vkSource");
COMMIT;
SELECT "coverMode","vkSource","vkPublishedAt","vkMentions","extraVideos" FROM public."News" LIMIT 0;
DO $$
BEGIN
  IF NOT EXISTS (SELECT FROM pg_index WHERE indrelid='public."News"'::regclass
                 AND indexrelid='public."News_vkSource_key"'::regclass AND indisvalid AND indisunique) THEN
    RAISE EXCEPTION 'Missing unique news source index';
  END IF;
END $$;
SQL
}
test "$app_path" = /opt/lhl76
test "$(release_db sh -c 'echo "$POSTGRES_USER:$POSTGRES_DB"')" = lhl_owner:lhl76
test "$(release_sql lhl76 -c 'SELECT current_database()')" = lhl76
test "$(df -B1 --output=avail "$app_path" | tail -1)" -gt 536870912
(
  trial="vk_restore_${stamp,,}_$$"
  [[ "$trial" =~ ^vk_restore_[0-9]{8}t[0-9]{6}z_[0-9]+$ ]]
  release_db createdb -U lhl_owner -T template0 "$trial"
  trap 'release_db dropdb -U lhl_owner "$trial"' EXIT
  release_db pg_restore -U lhl_owner --exit-on-error --no-owner --no-acl -d "$trial" < "$backup_dir/postgres-$stamp.dump"
  news_count=$(release_sql "$trial" -c 'SELECT count(*) FROM public."News"')
  news_schema "$trial"
  test "$(release_sql "$trial" -c 'SELECT count(*) FROM public."News"')" = "$news_count"
  release_sql "$trial" <<'SQL'
BEGIN;
UPDATE public."News" SET title=title WHERE id=(SELECT id FROM public."News" LIMIT 1);
ROLLBACK;
SQL
  echo "News restore and migration rehearsal succeeded. Rows: $news_count"
)
news_schema lhl76
release_sql lhl76 <<'SQL'
SET ROLE lhl_app;
SELECT "coverMode","vkSource","vkPublishedAt","vkMentions","extraVideos" FROM public."News" LIMIT 0;
SQL
echo "VK news schema verified. Backup: postgres-$stamp.dump"
switched=1
install -m 600 "${release}/runtime.env" "${environment}"
install -m 600 "${release}/docker-compose.production.yml" "${compose}"

docker compose --env-file "${environment}" -f "${compose}" config --quiet
docker compose --env-file "${environment}" -f "${compose}" pull app
docker compose --env-file "${environment}" -f "${compose}" up -d --no-deps --wait --wait-timeout 180 app

test "$(docker compose --env-file "${environment}" -f "${compose}" ps -q db)" = "${running_db}" &&
  test "$(docker inspect --format '{{.State.StartedAt}}' "${running_db}")" = "${db_started_at}" || {
  echo "PostgreSQL container changed or restarted during deployment" >&2
  false
}

counts_after="$(db_counts)"
IFS=, read -r -a after_values <<< "${counts_after}"
test "${#after_values[@]}" -eq 7 || { echo "Database count check failed" >&2; false; }
for index in "${!before_values[@]}"; do
  test "${after_values[index]}" -ge "${before_values[index]}" || {
    echo "Critical database row count decreased after deployment" >&2
    false
  }
done
media_manifest > "${rollback}/media-after.txt"
test -z "$(comm -23 "${rollback}/media-before.txt" "${rollback}/media-after.txt")" || {
  echo "Previously present media files are missing or changed after deployment" >&2
  false
}

# Verify the key from inside the runtime container before accepting the release.
docker compose --env-file "${environment}" -f "${compose}" exec -T app \
  node --input-type=module < "${release}/check-vk-photos.mjs"

# Readiness checks database connectivity; exercise real pages twice to catch
# failures that appear only after Next has serialized the first cached response.
docker compose --env-file "${environment}" -f "${compose}" exec -T app \
  node --input-type=module <<'NODE'
for (let pass = 1; pass <= 2; pass++) {
  for (const path of ["/", "/api/public/home-summary", "/broadcasts", "/media", "/news"]) {
    const response = await fetch(`http://127.0.0.1:3000${path}`, { signal: AbortSignal.timeout(60000) });
    const body = await response.text();
    if (!response.ok || body.includes("Не удалось загрузить страницу")) {
      console.error(`Public page check failed: ${path}, pass ${pass}, HTTP ${response.status}`);
      process.exit(1);
    }
    if (path === "/api/public/home-summary") {
      const summary = JSON.parse(body);
      if (!summary || !Array.isArray(summary.broadcasts)) {
        console.error("Homepage summary is missing broadcast data");
        process.exit(1);
      }
    }
    console.log(`Public page verified: ${path}, pass ${pass}`);
  }
}
NODE

trap - ERR
rm -rf -- "${rollback}" "${release}"
echo "Release healthy"
