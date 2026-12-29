// @ts-check
// Where Calavera keeps the records that say what it did in a project. This module imports nothing, so
// that the modules which import each other can read the paths while they load.

export const LOCK_PATH = ".calavera/artifacts.lock.json";
export const STATE_PATH = ".calavera/state.json";
export const TRANSACTION_PATH = ".calavera/artifact-transaction.json";
