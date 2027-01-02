# Contributing

```console
$ make install     # install the locked development dependencies
$ make test        # static checks, then the tests
$ make lint        # ESLint --fix, then Prettier
```

You need Bun 1.4 or later, and `openssl`: each test run makes its own certificate, and stores
none. `make test-func-node` runs the tests on Node 24 or later.

`make test` and `make lint` must be green before a pull request. CI runs the static
checks once. On every supported version of Node and Bun, it runs the tests, and
`make test-package`, which installs the package in an empty project. It also runs
`make test-browser`, in Chrome and Safari.

**Branch from `develop` and open the pull request against `develop`.** `main` is the
release branch: a release is a tag on it, and gives the package its version.
Work lands on `develop` first and reaches `main` when a release is cut.

Dependabot version-update pull requests follow the same rule. GitHub always opens
Dependabot security-update pull requests against the default branch, so those target
`main`; the Test workflow also covers that branch.

**Commit subjects are [Conventional Commits](https://www.conventionalcommits.org)** —
`feat:`, `fix:`, `docs:`, `test:`, `ci:`, `refactor:` — because the release notes are
written from the log. No CLA and no DCO sign-off; the Apache-2.0 license on the
repository covers the contribution.

## Rules that are not obvious, and are not negotiable

**A test must fail if you break the code it covers.** Before adding one, remove the
implementation in your head: if the test still passes, the assertion is too weak.
Write the failing test first, reproduce the defect, and then fix it.

**No skipped test.** A missing dependency means a broken environment.

**One test file, every runtime.** Tests use `node:test` and `node:assert`, which Node and
Bun both run. They must not require a Duale AI account, live credentials, or external
network access; loopback servers owned by the test are fine.

**No import of a built-in Node module in `src/`.** The same files run in Cloudflare Workers
and in a browser. `src/runtime.ts` asks for such a module at run time.

**Use synthetic data.** Never put a real service token, Tenant or Agent identifier,
customer record, Task objective, Tool argument, signed upload URL, or captured response
in a test, issue, log, or fixture.

**Do not hand-edit `src/models/`.** Those modules are generated from the public
API contract. Open an issue that describes the contract change; maintainers update the
generated set.

**Do not hand-edit `resources/trusted_roots.pem`.** It holds the roots that the SDK
trusts by default. Maintainers write it with `make sync-roots`.

**Every lint suppression carries a reason.** Fix the issue instead of disabling a
rule for the repository. A local suppression is acceptable only when its comment says
why the rule does not apply.

## Benchmarks

`make build test-bench` runs the CodSpeed benchmarks, on Node. A correctness assertion
belongs in the normal suite; a benchmark measures a supported operation and must not
replace that assertion.

## Cutting a release

A GitHub Release publishes. `git push --tags` does not. The release workflow builds one
archive, stages it on npm, and attaches it with its SBOMs to the Release. A maintainer then
approves the staged version with a second factor.

`cicd/version.sh` reads the version from the last tag. Give each release its own commit: the
workflow stops when the script finds another tag than the one of the Release.

## Writing

No marketing copy or superlatives. State behavior that exists in the current package.
A test that enforces an invariant names it in its name. Outside `tests/`, state the
invariant in words and never name, link or mention a test; write "nothing enforces this"
when nothing does. Never count tests, cases, or items that code already lists, not even in
a test.

Prefer the shorter word, cut what can be cut, and use `Duale AI` for the company and
`dualeai` for the package and repository identifiers.

## Security

Do not open a public issue for a suspected vulnerability. See [SECURITY.md](SECURITY.md).
