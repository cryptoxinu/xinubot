/** Loaded before a daemon that runs as a process of its own: for it the time is so much later, or earlier. */
const off = Number(process.env['XINU_TEST_OFF']);
const now = Date.now.bind(Date);
Date.now = () => now() + off;
