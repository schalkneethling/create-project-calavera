---
"create-project-calavera": patch
---

Record in `.calavera/state.json` that Calavera manages the project, in a new field `managed`. In a project that Calavera manages, every command that writes the state writes it: `apply`, `artifacts install`, `artifacts update`, `--init`, `clean`, and `artifacts status` and `artifacts doctor` with `--check-updates`. The file is now replaced in one step, so a command that is stopped while it writes no longer leaves half a file. `eject` removes the temporary file that such a command can leave. A `.calavera/` folder without write permission now stops `--init` and `clean`. `--init` has then already written its other files, so make the folder writable and run it again.

`apply`, `update`, `clean`, `--init`, `artifacts install`, and `artifacts update`, with their dry runs, now stop when `.calavera/state.json` is a symbolic link that leads to no file. The error names the link. Put the file back, or delete the link, and run the command again.

`eject` no longer stops when the `.git` of another workspace folder is a symbolic link that cannot be followed. It removes the rest, and names each workspace folder that it could not read, with the reason. `--json` lists them in `keptFolders`.
