import fs from "node:fs";

/**
 * Opens `file` for reading only if it is a REGULAR file, without following a final symlink and without ever
 * blocking: O_NONBLOCK makes a named pipe without a writer (or a device) open immediately, then `fstat` on the
 * opened descriptor rejects anything that is not a regular file. Null on any failure; the caller closes `fd`.
 *
 * Synchronous checks run inside store transactions and on the event loop — a plain `openSync` of a FIFO would
 * hang the whole server until some writer appears.
 */
export function openRegularFileSync(file: string): { fd: number; stat: fs.Stats } | null {
  let fd: number;
  try {
    fd = fs.openSync(file, fs.constants.O_RDONLY | (fs.constants.O_NOFOLLOW ?? 0) | (fs.constants.O_NONBLOCK ?? 0));
  } catch {
    return null;
  }
  try {
    const stat = fs.fstatSync(fd);
    if (stat.isFile()) return { fd, stat };
  } catch {
    /* fall through: close and refuse */
  }
  fs.closeSync(fd);
  return null;
}
