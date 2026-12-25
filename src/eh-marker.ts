/** The EH marker: written on every EH leave record the sync makes, so it can be found again (ADR-0011). */
export function ehMarker(requestId: string, round: number): string {
  return `CT:${requestId}#${round}`;
}

/**
 * Whether these notes hold this exact marker. Anyone may have written around it,
 * but `CT:x#1` isn't in `CT:x#10`.
 */
export function hasEhMarker(notes: string | null, requestId: string, round: number): boolean {
  const markers: string[] = (notes ?? "").match(/(?<![\w-])CT:[\w-]+#\d+(?![\w-])/g) ?? [];
  return markers.includes(ehMarker(requestId, round));
}
