set -eu
admin=${DATABASE_URL:-postgres://postgres:postgres@localhost:5432/lomi}
name=lomi_test_$$
createdb --maintenance-db="$admin" "$name"
trap 'dropdb --maintenance-db="$admin" --force "$name"' EXIT
DATABASE_URL=$(node -e 'const url = new URL(process.argv[1]); url.pathname = process.argv[2]; process.stdout.write(url.href)' "$admin" "$name")
export DATABASE_URL
pnpm -w migrate
pnpm --filter @lomi/worker exec tsx --test --test-concurrency=1 test/dispatch.test.ts
tsx --test --test-concurrency=1 src/app.test.ts
pnpm --filter @lomi/db exec tsx --test src/init.test.ts
