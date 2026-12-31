## 1.0.1

Maintenance release that addresses the Obsidian Community automated review. No features changed.

- Removed all `!important` declarations from styles.css; the same overrides now use more specific selectors.
- Removed all `:has()` selectors; the plugin now adds marker classes to the elements involved.
- Replaced the `text-decoration-*` longhands and `column-gap` flagged as partially supported.
- Removed an unnecessary type assertion and used Obsidian's `createEl` for the crop canvas.
- Added a GitHub Actions release workflow that builds the plugin and adds build provenance attestations to the release files.
- README: added a "Privacy and permissions" section explaining vault file list and clipboard use.
