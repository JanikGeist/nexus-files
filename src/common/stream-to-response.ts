import type { Response } from 'express';
import type { Readable } from 'stream';

/**
 * Pipe a storage stream to the HTTP response, guaranteeing the upstream stream
 * is destroyed on client disconnect or error — not just on clean completion.
 *
 * Without this, a canceled download (e.g. an image thumbnail the browser aborts
 * mid-flight) leaves the S3 `Body` stream open, leaking a socket from the AWS
 * SDK's connection pool. Once the pool (default maxSockets: 50) is exhausted,
 * every subsequent GetObject blocks forever and requests 504.
 *
 * Headers must already be set on `res` before calling this.
 */
export function streamToResponse(stream: Readable, res: Response): void {
  // Client went away (aborted/closed) before the stream finished — release the
  // upstream socket immediately instead of waiting for a TCP timeout.
  res.on('close', () => {
    if (!stream.destroyed) stream.destroy();
  });

  // Upstream error mid-stream: abort the response so the client sees a failed
  // request rather than a connection that hangs until it times out.
  stream.on('error', () => {
    res.destroy();
  });

  stream.pipe(res);
}
