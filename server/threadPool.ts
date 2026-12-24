// Reading files, compressing answers and checking passwords share a small group of worker
// threads (4 by default). When a slow disk keeps all of them busy, a phone that only opens the
// page waits behind them. This has to be the first import of the server: the size is read once,
// the first time a worker is needed.
if (!process.env.UV_THREADPOOL_SIZE) process.env.UV_THREADPOOL_SIZE = '16';
