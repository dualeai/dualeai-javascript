version:
	@bash ./cicd/version.sh -g . -c

version-full:
	@bash ./cicd/version.sh -g . -c -m

version-npm:
	@bash ./cicd/version.sh -g .

install:
	npm ci --ignore-scripts

upgrade:
	npm update --ignore-scripts

build:
	node scripts/build.mjs

# The roots that the SDK trusts by default. Only this target writes them: `roots` is the folder with one *.public.pem
# file for each root. The build ships the file only when it holds PEM public key blocks and nothing else.
roots_file = resources/trusted_roots.pem
sync-roots:
	@test -n "$(roots)" || { echo 'Give the folder of the root public keys: make sync-roots roots=<folder>' >&2; exit 2; }
	cat "$(roots)"/*.public.pem > $(roots_file).tmp && mv $(roots_file).tmp $(roots_file) || { rm -f $(roots_file).tmp; exit 1; }

test: test-static test-func

test-static: build
	npx prettier --check .
	npx eslint .
	npx tsc -p tsconfig.test.json
	npx knip

# Without a limit, Node waits for ever for a test that hangs, and never names it.
test-func: build
	node --test --test-timeout=60000 "tests/**/*.test.ts"
	bun test tests

# Chrome and Safari, so it needs macOS.
func-browser: build
	node scripts/test-browser.mjs

package: build
	npm pack --pack-destination dist

# Installs the archive in an empty project, as a customer does.
test-package: package
	node scripts/test-package.mjs dist/*.tgz

lint: build
	npx eslint --fix .
	npx prettier --write .
