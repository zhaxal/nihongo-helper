/**
 * The SDK warns that ephemeral tokens are experimental on every token it
 * mints -- once per Live connection and reconnect. It is known (the README
 * says so), and repeated it buries the log lines that matter and splits
 * doctor's output mid-row, so that one message is dropped.
 */
const warn = console.warn.bind(console);

console.warn = (...args: unknown[]) => {
  if (typeof args[0] === 'string' && args[0].includes('Ephemeral token support is experimental')) return;
  warn(...args);
};
