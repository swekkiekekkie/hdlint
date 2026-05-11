# hdlinter diagnostics

Stable diagnostic codes emitted by the linter CLI and the VS Code/Cursor extension.
Fix kinds describe intent; CLI `--fix` applies safe and placeholder-level reconciliation,
while `--fix-aggressive` also strips unknown consecutive header fields when needed.

| Code | Severity | Summary | Fix kinds |
|------|----------|---------|-----------|
| `missing-header` | error | File does not start with the configured first metadata field. | insert-normalized-header, add-file-to-ignore |
| `header-unknown-field` | error | Header declares a field name absent from the schema. | strip-unknown-header-fields, reconcile-header-review |
| `header-missing-field` | error | Required schema field missing from the consecutive header block. | reconcile-header-placeholder |
| `invalid-field-order` | error | Fields out of schema order or duplicated. | reconcile-header-safe |
| `empty-header-field` | error | Required field value is empty. | reconcile-header-placeholder |
| `header-not-list` | warning | Line should use unordered list marker `- `. | reconcile-header-safe |
| `missing-header-separator` | warning | Blank line missing between header and body. | reconcile-header-safe |
| `invalid-status` | error | Enum-style header value not allowed. | reconcile-header-placeholder |
| `invalid-last-updated` | error | Date field is not valid ISO `YYYY-MM-DD`. | reconcile-header-placeholder |
| `empty-reference-field` | error | Reference field empty or invalid placeholder. | reconcile-header-placeholder |
| `raw-header-reference` | error | Reference field contains non-link fragments. | normalize-references |
| `raw-markdown-path` | error | Body text contains a bare local Markdown path instead of a clickable link. | link-markdown-path |
| `missing-reference-date` | error | Local-style reference lacks bracketed target date. | add-reference-date |
| `invalid-reference-date` | error | Reference bracket date malformed. | fix-reference-date |
| `missing-reference-target` | error | Linked Markdown path not present in workspace graph. | drop-missing-reference |
| `stale-reference-date` | error | Bracket date differs from target document Last updated. | update-reference-date |
| `dependency-newer-than-document` | warning | Dependency Last updated is newer than this file. | bump-last-updated |
| `superseded-document-newer` | warning | Superseded doc Last updated is newer than this file. | bump-last-updated |
| `unnecessary-last-updated-change` | error | Last updated bumped without stable metadata or body change. | restore-last-updated |
| `stale-last-updated` | error | Body or stable metadata changed but Last updated is behind. | bump-last-updated |

Registry source: [`src/diagnostics.ts`](../src/diagnostics.ts).
