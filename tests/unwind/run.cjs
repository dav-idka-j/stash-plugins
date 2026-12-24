const fs = require('fs');
const path = require('path');

const testFiles = fs.readdirSync(__dirname)
  .filter((name) => /^test-unwind-.*\.cjs$/.test(name))
  .sort();

const pending = [];
for (const testFile of testFiles) {
  console.log(`\nRunning ${testFile}`);
  const result = require(path.join(__dirname, testFile));
  if (result && typeof result.then === 'function') pending.push(result);
}

Promise.all(pending).then(() => {
  console.log(`\n${testFiles.length} Unwind test files passed.`);
}).catch((error) => {
  console.error(error);
  process.exitCode = 1;
});
