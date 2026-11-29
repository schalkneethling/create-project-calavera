---
"@schalkneethling/calavera-artifact-core": patch
---

Artifact extraction now accepts a payload whose name starts with `..`, such as `..skill`, when it lies inside the package. Before, any payload path from the package that started with `..` was refused as outside it. A payload that is the package itself, its parent folder, or a path out of the package is still refused. The check for whether npm's global configuration file lies inside the project uses the same rule, which counts the project's parent folder as outside it. That changes no result for a real file, because a file cannot sit at the path of a folder. Both checks now follow one rule: a path is outside a folder when its path from that folder is `..`, starts with `..` and a separator, or is absolute (#1301).
