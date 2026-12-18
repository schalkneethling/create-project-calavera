---
"@schalkneethling/calavera-artifact-core": patch
"create-project-calavera": patch
---

When apply rebuilds a locked artifact package offline and the artifact cache holds other bytes than the lock's integrity requires, Calavera now stops with `EINTEGRITY` and a message that names the package, its version, and the project's cache folder, with the remedy: run `create-project-calavera artifacts install`, which downloads the locked versions again and replaces the cache entry that fails, and only if that does not recover the package, remove `.calavera/cache/npm` and run it again (#1561). Before, pacote removed the cached bytes and reported `ENOTCACHED`, which hid the cause. The cache now keeps the bytes, so you can inspect them. A cache that does not hold the package still reports `ENOTCACHED`.
