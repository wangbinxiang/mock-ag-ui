// Quiet the project logger during tests; individual tests can override LOG_LEVEL
// via process.env if they want to inspect logs.
if (!process.env.LOG_LEVEL) process.env.LOG_LEVEL = 'error';
