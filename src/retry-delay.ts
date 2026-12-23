/**
 * Seconds to wait before retrying a Balance sync that failed on its nth delivery
 * (`message.attempts`, which starts at 1): 30 s, doubling to at most 8 minutes.
 * Cloudflare's own default is no delay, which would spend every retry within
 * seconds of a blip.
 */
export function retryDelaySeconds(attempts: number): number {
  return Math.min(30 * 2 ** (attempts - 1), 480);
}
