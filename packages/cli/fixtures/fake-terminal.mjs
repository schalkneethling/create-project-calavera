// Loaded with `--import` by tests that answer a prompt of the real CLI: makes the piped stdin look
// like a terminal, so the CLI asks, and the prompt reads the keys the test writes.
Object.defineProperty(process.stdin, "isTTY", { value: true });
Object.defineProperty(process.stdin, "setRawMode", { value: () => process.stdin });
