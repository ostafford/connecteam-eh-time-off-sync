/** The EH marker: written on every EH leave record the sync makes, so it can be found again (ADR-0011). */
export function ehMarker(requestId: string, round: number): string {
  return `CT:${requestId}#${round}`;
}

/**
 * The Rounds of this request whose exact marker is in these notes. Anyone may
 * have written around it, but `CT:x#1` isn't in `CT:x#10`.
 */
export function markedRounds(notes: string | null, requestId: string): number[] {
  const markers = [...(notes ?? "").matchAll(/(?<![\w-])CT:([\w-]+)#(\d+)(?![\w-])/g)];
  return markers.filter(([, id]) => id === requestId).map(([, , round]) => Number(round));
}

/** Whether these notes hold this exact marker. */
export function hasEhMarker(notes: string | null, requestId: string, round: number): boolean {
  return markedRounds(notes, requestId).includes(round);
}
