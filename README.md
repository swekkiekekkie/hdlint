# HDLint

Cursor/VS Code extension and CLI for validating Markdown planning headers.

The linter enforces this header shape at the top of every Markdown file:

```md
Status: Draft
Owner: Project Manager
Reviewers: Siem, Vansh
Last updated: 2026-05-10
Milestone: M1
Depends on: Markdown links with bracketed dependency dates
Supersedes: None
```

## Rules

- Required fields must appear in order.
- `Status` must be one of `Draft`, `In Review`, `Approved`, or `Superseded`.
- `Last updated` must be a valid ISO date.
- `Depends on` and `Supersedes` must be either `None` or Markdown links.
- Header links must include the referenced document's `Last updated` date in brackets
  after the link.
- Referenced files must exist when they point at local Markdown files.
- A dependency newer than the current document is flagged as possible drift.
- A superseded document newer than the superseding document is flagged as suspicious.

The extension writes hidden graph/hash state to `.hdlint/state.json`. That file
is implementation state, not a planning artifact.

## Cursor Setup

From this directory:

```sh
npm install
npm run compile
```

Then in Cursor:

1. Open this folder.
2. Press `F5` to launch the extension development host.
3. In the launched Cursor/VS Code window, open the target Markdown project.
4. Diagnostics and Quick Fixes appear for Markdown files.

For regular use, package/install it as a VS Code-compatible extension later:

```sh
npm install -g @vscode/vsce
npm run package
```

Then install the generated `.vsix` in Cursor.

## CLI

Run without installing:

```sh
npx hdlint .
```

Lint a workspace and rebuild hidden graph state:

```sh
npx hdlint ../aicompliance --write-state
```

Autofix a workspace and rebuild hidden graph state:

```sh
npx hdlint ../aicompliance --fix
```

The CLI exits non-zero when errors are found.

## Local Development

For quick local CLI testing from this repo:

```sh
npm install
npm run build
npm exec -- hdlint samples
```

`npm link` works for local development, but publishing to npm is the intended path for
normal `npx hdlint` usage.
