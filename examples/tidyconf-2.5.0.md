# tidyconf 2.5.0

Released 18 November 2026 as a minor version.

## Changed

- The engine that expands `${NAME}` references to environment variables was rewritten from scratch.
- We have not compared its results with the old engine's. Some configurations may expand differently and some may
  not; we do not know which, if any.

## Added

- `${NAME:-fallback}` gives a fallback value when the variable is not set.
