- Status: Draft
- Owner: Siem
- Reviewers: Siem
- Last updated: 2026-05-11
- Milestone: Post-0.2
- Depends on: None
- Supersedes: None

# hdlinter Future Work Plan

This plan focuses on the parts that matter most right now:

- configurability
- granular diagnostics and autofixes
- strong test coverage

Modularity is still useful, but only as a local design constraint. It should not become
a broad refactor project before the product shape is clearer.

## Current Product Contract

The current package is an opt-in, schema-driven Markdown header linter with a CLI and
Cursor/VS Code extension. A project is linted only when `hdlinter.conf.json` exists
above the lint root. The default schema validates:

- required header field order
- list-style header rendering
- status values
- ISO `Last updated`
- dated Markdown references
- local reference existence
- dependency freshness
- supersedes freshness
- content/stable-metadata freshness against `.hdlinter/state.json`

The state file is an accepted baseline and should be committed by projects that rely
on freshness checks. The hdlinter repository itself intentionally does not include a
config marker, so opening it in Cursor does not lint it by default.

## Guiding Constraints

- Keep every user-facing error autofixable where a safe fix exists.
- Do not silently rewrite meaning. If a fix would require judgment, offer a narrow
  fix and leave a diagnostic.
- Keep the default behavior stable for the existing header shape until a schema-driven
  mode can fully replace it.
- Add abstractions only when a new config feature or test harness needs them.
- Treat `.hdlinter/state.json` like a lockfile: deterministic, portable, reviewable.

## Track 1: Configurability

### Goal

Move from one hardcoded header schema toward a project-configured schema. The endgame
is a JSON-schema-like DSL that lets a project define document metadata fields, value
rules, references, date semantics, and fixes without changing hdlinter source code.

### Near-Term Scope

The first configurable layer is small and concrete:

- `ignore`: already present.
- `allowMissingHeaders`: already present.
- `schemaVersion: 1` with `header.fields`: already present.
- `statuses`: already present for project-defined status values.
- `fieldAliases`: already present for migrations and renamed fields.
- `stripUnknownHeaderFields`: already present for review-level cleanup.
- `stateFile`: move from VS Code setting into `hdlinter.conf.json` too.
- `requireListHeader`: move from VS Code setting into `hdlinter.conf.json` too.

Example near-term config:

```json
{
  "ignore": ["docs/archive/**"],
  "allowMissingHeaders": false,
  "stateFile": ".hdlinter/state.json",
  "requireListHeader": true,
  "statuses": ["Draft", "In Review", "Approved", "Superseded"]
}
```

### Schema DSL Direction

The current schema preview describes fields explicitly:

```json
{
  "schemaVersion": 1,
  "header": {
    "format": "markdown-list",
    "fields": [
      {
        "name": "Status",
        "type": "enum",
        "required": true,
        "values": ["Draft", "In Review", "Approved", "Superseded"],
        "freshness": "stable"
      },
      {
        "name": "Last updated",
        "type": "date",
        "required": true,
        "role": "lastUpdated",
        "freshness": "volatile"
      },
      {
        "name": "Depends on",
        "type": "reference-list",
        "required": true,
        "allowNone": true,
        "mustExist": true,
        "requireTargetDate": true,
        "edgeKind": "dependsOn",
        "freshness": "stable-targets"
      }
    ]
  }
}
```

### Field Types To Support

- `string`: any non-empty string.
- `enum`: one of a configured set.
- `date`: ISO `YYYY-MM-DD`.
- `string-list`: comma-separated text values.
- `person-list`: comma-separated names or handles; initially same parser as
  `string-list`, later configurable validation.
- `reference-list`: Markdown links with optional or required target dates.
- `none-or-reference-list`: `None` or a reference list.

### Freshness Semantics

Each field should declare how it affects content freshness:

- `stable`: changes require `Last updated`.
- `volatile`: changes do not require `Last updated`.
- `stable-targets`: reference target changes require `Last updated`, but reference date
  annotation changes do not.
- `ignored`: does not participate in freshness at all.

Default current mapping:

- stable: `Status`, `Owner`, `Reviewers`, `Milestone`
- stable-targets: `Depends on`, `Supersedes`
- volatile: `Last updated`, dependency date annotations

### Config Validation

Invalid config should produce clear CLI/editor errors before document linting:

- unknown top-level keys
- invalid field names
- duplicate fields
- missing `Last updated` role
- unsupported field type
- impossible freshness settings
- malformed ignore globs

Config errors should be reported with file location where possible and should not
write graph state.

### Migration Strategy

- `0.1.x`: fixed schema plus small config options.
- `0.2.x`: config normalization and validation, but default fixed schema remains.
- `0.3.x`: configurable fields behind `schemaVersion: 1`.
- `0.4.x`: schema-driven parser/rule generation for default schema too.

### Acceptance Criteria

- Existing projects without config behave the same.
- A config can override statuses without code changes.
- A config can ignore files and allow missing headers in both CLI and Cursor.
- Config errors are explicit and prevent state writes.
- Schema-driven defaults produce identical diagnostics to hardcoded defaults before
  the hardcoded path is removed.

## Track 2: Granular Diagnostics And Autofixes

### Goal

Every diagnostic should be precise, stable, documented, and mapped to one or more
safe fixes. Users should understand exactly what is wrong and what each Quick Fix will
do.

### Diagnostic Registry

Create a central registry for diagnostic metadata:

```ts
{
  code: "stale-reference-date",
  severity: "error",
  messageTemplate: "...",
  fixKinds: ["update-reference-date"],
  docsAnchor: "stale-reference-date"
}
```

The registry should define:

- stable code
- default severity
- human message
- whether it blocks state writes
- whether autofix is available
- fix command ids
- README/docs anchor

### Diagnostic Categories

Use categories internally, even if the public code stays flat:

- `header.structure`: missing header, wrong order, missing separator, non-list header
- `header.value`: empty field, invalid enum, invalid date
- `reference.syntax`: raw path, malformed Markdown link, missing reference date
- `reference.graph`: missing target, stale reference date, dependency newer
- `freshness.state`: stale `Last updated`, unnecessary `Last updated`, missing state
- `config`: invalid config, invalid glob, unsupported schema version

### Range Precision

Improve diagnostic ranges so the squiggle points to the smallest useful span:

- field name for wrong field order
- field value for invalid enum/date
- exact reference token for reference problems
- exact date annotation for stale reference date
- exact `Last updated` value for freshness problems

### Autofix Matrix

Each current diagnostic should have an explicit fix policy:

- `missing-header`: insert normalized header, or add file to ignore.
- `invalid-field-order`: rewrite normalized header.
- `empty-header-field`: fill default value where safe; otherwise placeholder.
- `header-not-list`: convert header to list format.
- `missing-header-separator`: insert blank line.
- `invalid-status`: canonicalize casing or set default `Draft`.
- `invalid-last-updated`: set recommended date.
- `raw-header-reference`: convert resolvable paths to dated Markdown links.
- `missing-reference-date`: add target date when target exists.
- `invalid-reference-date`: replace with target date when target exists.
- `missing-reference-target`: remove unresolved local reference only in full-header fix,
  or offer a dedicated "set field to None" fix.
- `stale-reference-date`: update annotation to target date.
- `dependency-newer-than-document`: update current `Last updated` to at least dependency
  date.
- `superseded-document-newer`: update current `Last updated` or remove supersedes link;
  both should be explicit fixes.
- `stale-last-updated`: update `Last updated` to today or latest dependency date.
- `unnecessary-last-updated-change`: restore previous accepted date.

### Fix Safety Levels

Classify fixes:

- `safe`: no semantic judgment, can apply in `--fix`.
- `review`: changes meaning or removes information, require explicit Quick Fix.
- `placeholder`: makes syntax valid but leaves TODO-like content.

CLI `--fix` should apply only safe fixes by default. Later, add:

```sh
hdlinter --fix --fix-level review
```

### Documentation

Add a diagnostic reference document:

- one section per code
- why it exists
- example invalid input
- example fixed input
- autofix behavior
- whether it blocks state writes

### Acceptance Criteria

- Every diagnostic has a registry entry.
- Every diagnostic is documented.
- Every diagnostic has a test asserting code, severity, and range.
- Every safe diagnostic has a CLI autofix test.
- Cursor exposes at least one Quick Fix for every autofixable diagnostic.

## Track 3: Testing

### Goal

Make hdlinter boringly reliable. The package should be hard to regress because parser,
graph, rules, fixes, CLI behavior, state behavior, and extension behavior all have
targeted tests.

### Current Coverage

Current tests cover:

- valid dated references
- plain headers warning as non-list
- missing header allowance
- raw dependency normalization
- stale dependency dates
- stale `Last updated`
- unnecessary `Last updated`
- reference date changes excluded from content hash
- deterministic graph state
- status canonicalization
- full document header insertion
- unresolved local reference dropping
- ignore glob matching

### Test Layers

Add four layers.

#### 1. Unit Tests

Focused tests for pure functions:

- parser accepts list and legacy plain headers
- parser rejects malformed field syntax
- reference parser handles multiple links, commas, whitespace, anchors
- config loader normalizes defaults
- glob matcher edge cases
- content hash includes/excludes exactly the intended fields
- graph edge construction handles relative paths, anchors, external links

#### 2. Rule Tests

One fixture per diagnostic:

```text
fixtures/rules/stale-reference-date/
  input/a.md
  input/b.md
  expected.json
  fixed/a.md
```

Each expected file should assert:

- diagnostic code
- severity
- line and character range
- message snapshot
- whether fix is available

#### 3. CLI Integration Tests

Run the compiled CLI against temporary directories:

- clean lint exits `0`
- errors exit `1`
- unknown flags exit `2`
- `--write-state` writes deterministic state only when clean
- `--fix` writes documents and state only when clean after fixing
- ignored files are skipped
- missing headers are skipped when allowed
- state remains unchanged when blocking errors remain

#### 4. Editor Adapter Tests

Use VS Code extension test tooling later, not immediately. Start with thin tests around
the code-action construction functions if they are made exportable.

Eventually verify:

- diagnostics appear for open Markdown files
- ignored files clear diagnostics
- config changes rebuild diagnostics
- Quick Fix inserts header
- Quick Fix adds file to ignore
- Quick Fix restores unnecessary `Last updated`

### Golden Test Harness

Introduce a fixture runner so adding a new rule test is mostly data, not code. The
runner should:

- copy fixture input to a temp workspace
- run graph build and linter
- compare diagnostics to `expected.json`
- optionally run fix and compare files to `fixed/`
- optionally compare `.hdlinter/state.json`

### State Migration Tests

State will evolve. Add tests for:

- missing state file
- older state without `contentHashSha256`
- older state with absolute `workspaceRoot`
- corrupt JSON
- state containing deleted files

Rules:

- missing or unreadable state should not crash linting
- old state should be tolerated where possible
- state should only be rewritten after clean lint

### CI Requirements

Add GitHub Actions:

```sh
npm ci
npm test
npm run publish:dry-run
npm run package:vsix
```

Later add an npm provenance/publish workflow, but manual publish is fine until the
package stabilizes.

### Test Quality Targets

Before `0.3.0`:

- at least one fixture per diagnostic code
- CLI integration coverage for state write behavior
- config loader and glob matcher edge cases
- no untested diagnostic code

Before `0.4.0`:

- schema config fixture suite
- compatibility tests proving default schema output matches legacy hardcoded output
- state migration tests

Before `1.0.0`:

- extension Quick Fix tests
- documented compatibility policy
- fixture coverage for every field type
- fixture coverage for every fix safety level

## Proposed Milestones

### 0.1.2: State And Date Integrity

Done locally:

- date-only `Last updated` changes are rejected
- autofix restores previous accepted date
- state is deterministic and suitable for git
- state writes are blocked while errors remain
- README documents state and git behavior

### 0.1.3: Diagnostic Reference And Registry

Done locally:

- diagnostic registry
- `docs/diagnostics.md`
- tests asserting registry coverage for every emitted code
- initial range precision cleanup

### 0.1.4: Better Config Foundation

Done locally:

- config validation diagnostics
- move `statuses` into `hdlinter.conf.json`
- CLI and Cursor use the same normalized config object
- tests for invalid config and default config

### 0.2.0: Config Schema And Opt-In Activation

Done locally:

- `schemaVersion: 1` field declarations
- alias-aware parsing and schema-driven hashing
- safe vs review-level fixes for unknown fields
- CLI bootstrap of an empty `hdlinter.conf.json`
- Cursor/VS Code diagnostics disabled when no config marker exists
- docs bundled in the npm package

### 0.2.1: Fixture-Based Test Harness

Deliver:

- fixture runner
- one fixture per current diagnostic
- CLI integration tests for state write behavior
- CI workflow

### 0.3.0: Schema DSL Preview

Deliver:

- move `stateFile` and `requireListHeader` into config
- compatibility tests against the default schema
- migration docs for common field aliases

### 0.4.0: Schema-Driven Header Rules

Deliver:

- default schema implemented through schema engine
- field type system
- freshness participation config
- reference rule config
- migration notes

### 1.0.0: Stable Contract

Deliver:

- documented config schema
- documented diagnostic catalog
- documented state file semantics
- complete fixture suite
- stable CLI behavior
- stable editor Quick Fix behavior

## Immediate Next Actions

1. Publish `0.2.0` after reviewing the opt-in config marker behavior.
2. Add fixture test harness.
3. Add CLI integration coverage for config bootstrap and state writes.
4. Move `stateFile` and `requireListHeader` into `hdlinter.conf.json`.
5. Add GitHub Actions once the repository remote is aligned with the renamed package.
