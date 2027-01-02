version:
	@bash ./cicd/version.sh -g . -c

version-full:
	@bash ./cicd/version.sh -g . -c -m

version-npm:
	@bash ./cicd/version.sh -g .

install:
	bun ci --ignore-scripts

# npm writes the only lock, package-lock.json. Dependabot updates it too, and `bun ci` reads it.
upgrade:
	npm update --ignore-scripts

build:
	bun scripts/build.mjs

# The roots that the SDK trusts by default. Only this target writes them: `roots` is the folder with one *.public.pem
# file for each root. The build ships the file only when it holds PEM public key blocks and nothing else.
roots_file = resources/trusted_roots.pem
sync-roots:
	@test -n "$(roots)" || { echo 'Give the folder of the root public keys: make sync-roots roots=<folder>' >&2; exit 2; }
	cat "$(roots)"/*.public.pem > $(roots_file).tmp && mv $(roots_file).tmp $(roots_file) || { rm -f $(roots_file).tmp; exit 1; }

test: test-static test-func

# Without --bun, bunx starts these tools on Node.
test-static: build
	bunx --bun prettier --check .
	bunx --bun eslint .
	bunx --bun tsc -p tsconfig.test.json
	bunx --bun knip

test-func: test-func-bun

test-func-bun: build
	bun test tests

# Without a limit, Node waits for ever for a test that hangs, and never names it.
test-func-node: build
	node --test --test-timeout=60000 "tests/**/*.test.ts"

# Not `test-bench: build`: CodSpeed simulates all that this target starts.
test-bench:
	node tests/benchmarks/sdk.bench.ts

# Chrome and Safari, so it needs macOS.
test-browser: build
	bun scripts/test-browser.mjs

package: build
	bun pm pack --destination dist

# Each one installs the archive in an empty project, as a customer of that runtime does.
test-package: test-package-bun

test-package-bun: package
	bun scripts/test-package.mjs dist/*.tgz

test-package-node: package
	node scripts/test-package.mjs dist/*.tgz

lint: build
	bunx --bun eslint --fix .
	bunx --bun prettier --write .
