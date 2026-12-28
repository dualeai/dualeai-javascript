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

test: test-static test-func

test-static: build
	npx prettier --check .
	npx eslint .
	npx tsc -p tsconfig.test.json
	npx knip

test-func: build
	node --test "tests/**/*.test.ts"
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
