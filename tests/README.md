# Plugin tests

Tests live outside `plugins/`, so they are not included in plugin archives. The repository-wide runner discovers test files recursively under this directory.

## Run tests

From the repository root:

```bash
node tests/run.cjs
```

Run one test file directly when working on a specific plugin:

```bash
node tests/booru-notes/test-booru-notes-subtle.cjs
node tests/unwind/test-unwind-debug.cjs
```

## Add a test

1. Create a directory for the plugin if needed, such as `tests/MyPlugin/`.
2. Add a standalone Node.js script named `test-my-plugin-description.cjs` or `my-plugin-description.test.cjs`.
3. Use Node's built-in `assert` module and make the script exit nonzero on failure. No package dependencies are required.
4. Run the file directly, then run `node tests/run.cjs` to check the whole repository.

The runner recursively finds both `test-*.cjs` and `*.test.cjs` files. Each file runs in a separate Node.js process, so tests do not share global state. Helpers and fixtures can be kept beside the tests in the plugin's test directory.
