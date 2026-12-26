/**
 * Reads SEND_LEAVE, which says what the sync may send to EH. There's no value
 * for "everything" on purpose: until #21, nothing stops leave from before go-live
 * being sent (ADR-0027). Leave it names still has to pass every check (ADR-0028).
 */

/** Completes "SEND_LEAVE must be ...". */
export const SEND_LEAVE_MUST_BE =
  "off, or only:<request IDs> with the Connecteam request IDs to send, separated by commas and no spaces";

/** The request IDs that may be sent: none when it's off. Null when it's missing or invalid. */
export function readSendLeave(setting: string): Set<string> | null {
  if (setting === "off") return new Set();
  const ids = /^only:([\w-]+(?:,[\w-]+)*)$/.exec(setting)?.[1];
  return ids === undefined ? null : new Set(ids.split(","));
}

/** For the Worker. Throws on a setting the deploy script would refuse, a blank one included. */
export function requestsToSend(setting: string): Set<string> {
  const ids = readSendLeave(setting);
  if (!ids) throw new Error(`SEND_LEAVE must be ${SEND_LEAVE_MUST_BE}`);
  return ids;
}
