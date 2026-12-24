const fs = require('node:fs');
const path = require('node:path');
const { spawnSync } = require('node:child_process');

const repositoryRoot = path.resolve(__dirname, '..');

function isTestFile(name) {
  return name.endsWith('.cjs') &&
    (name.startsWith('test-') || name.endsWith('.test.cjs'));
}

function discoverTestFiles(directory) {
  return fs.readdirSync(directory, { withFileTypes: true }).flatMap((entry) => {
    const entryPath = path.join(directory, entry.name);
    if (entry.isDirectory()) return discoverTestFiles(entryPath);
    return entry.isFile() && isTestFile(entry.name) ? [entryPath] : [];
  });
}

const testFiles = discoverTestFiles(__dirname).sort((a, b) =>
  a.localeCompare(b)
);

if (testFiles.length === 0) {
  console.error('No test files found. Add test-*.cjs or *.test.cjs files under tests/.');
  process.exitCode = 1;
} else {
  const failures = [];

  for (const testFile of testFiles) {
    const relativePath = path.relative(repositoryRoot, testFile);
    console.log(`\nRunning ${relativePath}`);
    const result = spawnSync(process.execPath, [testFile], {
      cwd: repositoryRoot,
      stdio: 'inherit',
    });

    if (result.error) {
      failures.push(relativePath);
      console.error(`Could not run ${relativePath}: ${result.error.message}`);
    } else if (result.status !== 0) {
      failures.push(relativePath);
      const reason = result.signal ? `signal ${result.signal}` : `exit code ${result.status}`;
      console.error(`${relativePath} failed (${reason}).`);
    }
  }

  if (failures.length > 0) {
    console.error(`\n${failures.length} test file(s) failed:`);
    for (const failure of failures) console.error(`- ${failure}`);
    process.exitCode = 1;
  } else {
    console.log(`\n${testFiles.length} test files passed.`);
  }
}
