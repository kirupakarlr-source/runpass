import os from 'node:os';
// Load .env if present (Node >= 20.12). Real env vars win.
try {
  process.loadEnvFile('.env');
} catch {
  /* no .env file – defaults are used */
}
// Node's own thread pool (password checks, file writes, picture drawing): one thread per core instead of 4.
// Set here, before anything uses the pool.
process.env.UV_THREADPOOL_SIZE ??= String(Math.min(16, Math.max(4, os.availableParallelism())));
