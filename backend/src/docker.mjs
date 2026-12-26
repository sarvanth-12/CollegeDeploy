import { spawn } from 'node:child_process';
import { createWriteStream } from 'node:fs';
import { Readable, Transform } from 'node:stream';
import { pipeline } from 'node:stream/promises';

export async function docker(args, { input, timeout = 120000, outputPath, maxOutputBytes = 32768 } = {}) {
  const child = spawn('docker', args, { stdio: [input ? 'pipe' : 'ignore', 'pipe', 'ignore'] });
  const timer = setTimeout(() => child.kill(), timeout);
  const exited = new Promise((resolve, reject) => {
    child.once('error', reject);
    child.once('close', code => {
      if (code === 0) resolve();
      else reject(new Error('Docker command failed'));
    });
  });
  if (input) {
    const source = typeof input.pipe === 'function' ? input : Readable.from([input]);
    source.on('error', () => child.kill());
    child.stdin.on('error', () => child.kill());
    child.once('close', () => source.destroy());
    source.pipe(child.stdin);
  }
  let bytes = 0;
  try {
    if (outputPath) {
      const limit = new Transform({
        transform(chunk, _encoding, done) {
          bytes += chunk.length;
          if (bytes > maxOutputBytes) done(new Error('Docker output exceeded the artifact limit'));
          else done(null, chunk);
        }
      });
      const transfer = pipeline(child.stdout, limit, createWriteStream(outputPath, { flags: 'wx' }));
      await Promise.all([exited, transfer]);
      return '';
    }
    const output = [];
    child.stdout.on('data', chunk => {
      if (bytes < maxOutputBytes) output.push(chunk.subarray(0, maxOutputBytes - bytes));
      bytes += chunk.length;
    });
    await exited;
    return Buffer.concat(output).toString().trim();
  } catch (error) {
    child.kill();
    throw error;
  } finally {
    clearTimeout(timer);
  }
}
