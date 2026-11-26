set -eu
cd "$(dirname "$0")"
admin=${DATABASE_URL:-postgres://postgres:postgres@localhost:5432/lomi}
name=lomi_test_$$
createdb --maintenance-db="$admin" "$name"
trap 'dropdb --maintenance-db="$admin" --force "$name"' EXIT
DATABASE_URL=$(node -e 'const url = new URL(process.argv[1]); url.pathname = process.argv[2]; process.stdout.write(url.href)' "$admin" "$name")
export DATABASE_URL
pnpm -w migrate
# Tests in each file share one database, so run them one at a time.
PATH="$(cd ../.. && pwd)/node_modules/.bin:$PATH"
tsx --test --test-concurrency=1 dispatch.test.ts edge-cases.test.ts extraction.test.ts history.test.ts reviews.test.ts
