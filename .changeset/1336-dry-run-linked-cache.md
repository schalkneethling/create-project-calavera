---
"create-project-calavera": patch
---

A dry run that rebuilds a locked package, either because the package is missing from `.calavera/packages` or to check an old folder in `.calavera/.staging`, now decides as apply does, whatever else the artifact cache holds, and never writes through a link in the cache. The dry run resolves through a temporary copy of `.calavera/cache/npm`, because npm's offline lookup rewrites the index entry it reads. When the cache was a symbolic link, or held one, the copy held another link, so that rewrite landed in the folder the link points to, outside the project. The copy now holds the files the link points to.

The copy leaves out every entry that the real lookup, which reads only the entries of the package it looks up, could not read either: a link that leads nowhere or into a loop, a FIFO or any other entry that is neither a file nor a folder, a file or folder the process cannot read, and the copy's own destination. Such an entry no longer makes the dry run stop where apply passes, or keep a `.calavera/.staging` folder that apply removes. A folder in the cache that nobody can write to no longer leaves a copy behind, or lists a `.calavera/.staging` folder twice. When the copy still fails, for example because the disk is full, the dry run stops with a message that names the cache, the error code, the path, and a remedy, and keeps the underlying error as its cause, because it cannot tell what apply would do. The temporary folder of the `.calavera/.staging` check is now removed when Ctrl+C or SIGTERM interrupts the run.

Because the copy checks each entry and follows links, it takes longer for every cache, and a linked cache is copied in full, using temporary disk space while the dry run runs (#1336).
