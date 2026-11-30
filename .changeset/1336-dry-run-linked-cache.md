---
"create-project-calavera": patch
---

When `.calavera/cache/npm` is a symbolic link, or holds one, a dry run that rebuilds a locked package missing from `.calavera/packages` now copies the files the link points to into its temporary cache, as `doctor` and `artifacts doctor` do. Before, the temporary cache held another link to the same folder, so the dry run's offline lookup read the linked folder directly, and any write the lookup made would have landed outside the project. The lookup writes nothing to the cache today, so the dry run's result does not change, but it no longer depends on that. For a large linked cache, the copy takes longer and uses temporary disk space while the dry run runs. When the copy fails, for example because a link inside the cache leads nowhere, the dry run stops with a message that names the cache and the error code, and keeps the underlying error as its cause (#1336).
