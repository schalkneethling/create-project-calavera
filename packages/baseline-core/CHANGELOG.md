# @schalkneethling/calavera-baseline-core

## 0.2.7

### Patch Changes

- ca0768c: Refresh Baseline data from web-features 3.48.0 (previously 3.47.0) and baseline-browser-mapping 2.11.41 (previously 2.11.39) at snapshot cutoff 2026-12-01 (previously 2026-11-04). Widely available floor: chrome 124 to 125, chrome_android 124 to 125, edge 124 to 125, firefox 125 to 126, firefox_android 125 to 126, safari 17.4 to 17.5, safari_ios 17.4 to 17.5.

## 0.2.6

### Patch Changes

- 6f90a80: Refresh Baseline data from web-features 3.47.0 (previously 3.45.0) and baseline-browser-mapping 2.11.39 (previously 2.11.35) at snapshot cutoff 2026-11-04. The widely available floor is unchanged.

## 0.2.5

### Patch Changes

- ce8029b: Refresh Baseline data from web-features 3.45.0 (previously 3.44.0) and baseline-browser-mapping 2.11.35 (previously 2.11.33) at snapshot cutoff 2026-11-04 (previously 2026-09-15). Widely available floor: chrome 121 to 124, chrome_android 121 to 124, edge 121 to 124, firefox 123 to 125, firefox_android 123 to 125.

## 0.2.4

### Patch Changes

- 905a863: Refresh Baseline data from web-features 3.43.0 (previously 3.42.0) and baseline-browser-mapping 2.11.29 (previously 2.11.28) at snapshot cutoff 2026-09-15. The widely available floor is unchanged.

## 0.2.3

### Patch Changes

- 905a863: Refresh Baseline data from web-features 3.42.0 (previously 3.40.0) and baseline-browser-mapping 2.11.28 (previously 2.11.26) at snapshot cutoff 2026-09-15. The widely available floor is unchanged.

## 0.2.2

### Patch Changes

- 1aaac09: Refresh Baseline data from web-features 3.40.0 (previously 3.39.0) and baseline-browser-mapping 2.11.26 (previously 2.11.25) at snapshot cutoff 2026-09-15. The widely available floor is unchanged.

## 0.2.1

### Patch Changes

- 7a176f1: Refresh Baseline data from web-features 3.39.0 (previously 3.38.0) and baseline-browser-mapping 2.11.25 (previously 2.11.23) at snapshot cutoff 2026-09-15. The widely available floor is unchanged.

## 0.2.0

### Minor Changes

- dcdade0: Add the shared Baseline recommendation engine and carry configurable Stylelint Baseline targets through recipes, generated configuration, CLI, and MCP tools.

### Patch Changes

- 76d85ef: Retry the prerelease cohort after correcting the package artifact upload destination.
- e3e46a7: Verify the complete prerelease cohort through npm trusted publishing without a token fallback.
- d525776: Parse CSS specification URLs and require the exact approved hostname during Baseline data generation.
- 32b3315: Pin Baseline generation to an explicit snapshot cutoff so identical source versions produce stable browser mappings and metadata over time.
- 71d46d1: Retry the complete prerelease cohort with npm-compatible provenance metadata.

## 0.2.0-next.3

### Patch Changes

- e3e46a7: Verify the complete prerelease cohort through npm trusted publishing without a token fallback.

## 0.2.0-next.2

### Patch Changes

- 71d46d1: Retry the complete prerelease cohort with npm-compatible provenance metadata.

## 0.2.0-next.1

### Patch Changes

- 76d85ef: Retry the prerelease cohort after correcting the package artifact upload destination.

## 0.2.0-next.0

### Minor Changes

- dcdade0: Add the shared Baseline recommendation engine and carry configurable Stylelint Baseline targets through recipes, generated configuration, CLI, and MCP tools.

### Patch Changes

- d525776: Parse CSS specification URLs and require the exact approved hostname during Baseline data generation.
- 32b3315: Pin Baseline generation to an explicit snapshot cutoff so identical source versions produce stable browser mappings and metadata over time.
