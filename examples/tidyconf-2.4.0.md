# tidyconf 2.4.0

Released 4 November 2026 as a minor version.

## Removed

- `tidyconf.load_file(path)` is gone. Call `tidyconf.load(path)` instead.

## Renamed

- The `strict` argument of `tidyconf.parse()` is now called `mode`. Passing `strict=True` raises `TypeError`;
  write `mode="strict"`.

## Changed

- A key that appears twice in the same section now raises `DuplicateKeyError`. In 2.3.0 the last value silently
  won.

## Added

- `tidyconf.dump(config)` writes a config back to text.
