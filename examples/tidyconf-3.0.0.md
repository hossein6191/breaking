# tidyconf 3.0.0

Released 25 November 2026 as a major version.

## Breaking changes

- `tidyconf.load()` returns a `Config` object instead of a plain dict. Use `config.as_dict()` for the old shape.
- Support for the `legacy` file dialect was dropped.

## Added

- `Config.get(path, default)` reads nested keys such as `"server.port"`.
