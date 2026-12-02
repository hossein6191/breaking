# tidyconf 2.4.1

Released 11 November 2026 as a patch version.

## Fixed

- `tidyconf.parse()` crashed with an internal `IndexError` when given an empty file. It now returns an empty config,
  which is what the documentation of `parse()` has always said it does.
- Spelling mistakes in the documentation were corrected.

## Performance

- Large files parse about 20% faster. The parsed result is identical to 2.4.0 for every input in the test suite.

Every function, argument and return value of 2.4.0 is unchanged.
