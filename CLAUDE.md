# Working in this repository

`dualeai-javascript` is the public JavaScript and TypeScript SDK for submitting Tasks to
Duale AI and hosting Customer Tools. The npm package is `dualeai`.

## Commands

```console
$ make install     # install the locked development dependencies
$ make test        # static checks, then the tests
$ make lint        # fix lint findings, then format
```

Everything runs on Bun, except `make upgrade`, where npm writes the lock, and
`make test-func-node`, `make test-package-node` and `make test-bench`, which run on Node.

Run `make lint` and `make test-static` before a commit. CI runs the static checks once,
and the tests on every supported version of Node and Bun; `make lint` rewrites files and
therefore does not run in CI.

## Searching the code

Use `seek`, not `grep` or `rg`. It ranks by relevance, groups by file, labels symbol
definitions, and prints context. It searches this repository by default; paths after
the query narrow the search.

```console
$ seek [flags] '<query>' [path...]
```

Filters stay inside one quoted query: `sym:Name` finds a definition, `file:x` and
`-file:x` filter paths, `lang:typescript` filters language, and `content:<regex>`
searches file contents. Flags precede the query. Use `-n` and `-m` to bound large
results.

When delegating, repeat this rule: use `seek 'pattern' [path...]` and never use
`grep`, `rg`, `find`, or `git grep`.

If `seek` is missing:

```console
$ curl -sSfL https://raw.githubusercontent.com/dualeai/seek/main/install.sh | sh
```

## Keep the public repository self-contained

Do not add names, paths, commit identifiers, branches, tools, or architecture from a
non-public repository. This rule applies to source, tests, comments, documentation,
workflow text, commit messages, release notes, and generated artifacts.

Files under `src/models/` are generated. Do not edit them by hand. A public change
that needs a model update must identify the contract change; maintainers update the
generated set.

Never commit credentials, customer data, captured production responses, or real Tenant or
Agent identifiers, Task objectives, Tool arguments, or signed upload URLs. Tests and issue
reproductions use synthetic values.

## One source for every runtime

The same files run in Node, Bun, Cloudflare Workers, AWS Lambda, and a browser. Use web
standards. Ask for a built-in module of Node at run time, through `src/runtime.ts`, and
never import it. Importing the package and calling `createSdk()` open no connection, start
no timer, and draw no random value.

What Duale AI sends is read by the generated schema of its type: an unknown field or event
is skipped, so that an installed version keeps working. What the developer sends is
refused when it is unknown.

## Tests

A test must fail when the implementation it covers is broken. Reproduce a defect with
a failing test before fixing it. Use the smallest assertion that proves the public
contract.

Tests use `node:test` and `node:assert`, which Node and Bun both run, and import the built
package. They must not require a Duale AI account, live credentials, or external network
access. They may use loopback services owned by the test process.

Do not skip a test to hide a missing dependency or a broken environment.

Every lint suppression needs a nearby reason. Fix static-analysis findings instead of
disabling a rule for the repository.

## Writing

Use plain, specific language. Do not add marketing claims or superlatives. A statement
about package behavior must be true in the current release. A test that enforces an
invariant names it in its name. Outside `tests/`, state the invariant in words and never
name, link or mention a test; write "nothing enforces this" when nothing does. Never count
tests, cases, or items that code already lists, not even in a test.

Use `Duale AI` in text, `dualeai` in URLs and package identifiers, and `DUALEAI_*`
for this SDK's environment variables.

## GitHub Actions must be SHA-pinned

Never reference an action by tag. Resolve the release tag to a commit SHA and keep the
tag in a trailing comment:

```yaml
- uses: actions/checkout@3d3c42e5aac5ba805825da76410c181273ba90b1 # v7.0.1
```

Use the GitHub `commits/<tag>` API when resolving a pin. It handles lightweight and
annotated tags; an annotated tag object's SHA is not the commit to execute.

## Package caches follow the branch

`setup-bun` and `setup-node`, under `.github/actions/`, each keep the package cache of their
runtime. Each workflow gives them the scope, `CACHE_SCOPE`: `main` for `main` and its
releases, `develop` for every other branch. Never turn a cache off, in a release either.

## Releases

A published GitHub Release triggers publication. Pushing a tag alone does not publish.
The release workflow builds one archive, creates SBOMs and provenance, and stages the
archive on npm through Trusted Publishing. A maintainer then approves the
staged version on npm with a second factor.

Do not add an npm token or another publication path.

## Security

Do not open a public issue for a suspected vulnerability. Follow
[SECURITY.md](SECURITY.md).
