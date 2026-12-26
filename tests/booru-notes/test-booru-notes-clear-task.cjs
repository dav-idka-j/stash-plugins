const http = require('http');
const path = require('path');
const assert = require('assert');
const { spawn } = require('child_process');

const scriptPath = path.resolve(__dirname, '../../plugins/BooruNotes/booru_notes_task.py');

function runTask(port) {
  const input = JSON.stringify({
    server_connection: {
      Scheme: 'http',
      Host: '127.0.0.1',
      Port: port,
      SessionCookie: { Value: 'test-session' },
    },
    args: { mode: 'clear' },
  });
  return new Promise((resolve, reject) => {
    const child = spawn('python3', [scriptPath], { stdio: ['pipe', 'pipe', 'pipe'] });
    let stdout = '';
    let stderr = '';
    child.stdout.on('data', (d) => { stdout += d; });
    child.stderr.on('data', (d) => { stderr += d; });
    child.on('error', reject);
    child.on('close', (status) => resolve({ status, stdout, stderr }));
    child.stdin.end(input);
  });
}

(async () => {
  const requests = [];
  let mockImages = [{ id: '1' }, { id: '2' }];

  const server = http.createServer((req, res) => {
    let body = '';
    req.on('data', (chunk) => { body += chunk; });
    req.on('end', () => {
      const parsed = JSON.parse(body);
      requests.push(parsed);
      res.setHeader('Content-Type', 'application/json');
      if (parsed.query.includes('findImages')) {
        res.end(JSON.stringify({ data: { findImages: { images: mockImages } } }));
      } else if (parsed.query.includes('bulkImageUpdate')) {
        res.end(JSON.stringify({ data: { bulkImageUpdate: mockImages } }));
      } else {
        res.statusCode = 400;
        res.end(JSON.stringify({ errors: [{ message: 'Unexpected query' }] }));
      }
    });
  });

  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  const { port } = server.address();

  try {
    // Case 1: clears existing notes
    const res1 = await runTask(port);
    assert.equal(res1.status, 0, res1.stderr);
    const out1 = JSON.parse(res1.stdout.trim());
    assert.equal(out1.output, 'Cleared booru_notes from 2 image(s).');
    assert.equal(requests.length, 2);
    assert.deepEqual(requests[1].variables, { ids: ['1', '2'] });

    // Case 2: handles empty library
    mockImages = [];
    requests.length = 0;
    const res2 = await runTask(port);
    assert.equal(res2.status, 0, res2.stderr);
    const out2 = JSON.parse(res2.stdout.trim());
    assert.equal(out2.output, 'No booru_notes data found.');
    assert.equal(requests.length, 1);

    console.log('BooruNotes clear-all-data task tests passed.');
  } finally {
    server.close();
  }
})().catch((err) => {
  console.error(err);
  process.exit(1);
});
