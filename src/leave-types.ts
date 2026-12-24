/**
 * Reads the Leave type mapping (ADR-0003). The Worker and the setup check both
 * read it here, so they can't disagree on what a good file is.
 */

/** Every ID in the placeholder that `npm install` copies in starts with this. */
const EXAMPLE = "example-";

export interface PairToCheck {
  /** `Pair 2 ("Annual" → "Annual Leave")`, for messages. */
  label: string;
  /** A side is null when its ID can't be used. Its other half can still be checked. */
  connecteam: { policyTypeId: string; name: string | null; confirmedPolicyIds: string[] } | null;
  eh: { leaveCategoryId: number; name: string | null } | null;
}

/**
 * Every problem in the file's contents, and what could be read of each pair.
 * With no problems, both sides of every pair are there.
 */
export function readLeaveTypes(file: unknown): { pairs: PairToCheck[]; problems: string[] } {
  if (!isObject(file) || !Array.isArray(file.pairs) || file.pairs.length === 0)
    return { pairs: [], problems: ['has no pairs. Add at least one to "pairs".'] };

  const problems = unknownFields(file, ["pairs"]);
  const pairs = file.pairs.map((value: unknown, index) => {
    const label = labelOf(value, index + 1);
    const add = (found: string[]) => problems.push(...found.map((one) => `${label}: ${one}`));
    if (!isObject(value)) {
      add(['must be an object with "connecteam" and "eh".']);
      return { label, connecteam: null, eh: null };
    }
    const connecteam = readConnecteam(value.connecteam);
    const eh = readEh(value.eh);
    add(unknownFields(value, ["connecteam", "eh"]));
    add(connecteam.problems);
    add(eh.problems);
    return { label, connecteam: connecteam.side, eh: eh.side };
  });

  pairs.forEach((pair, index) => {
    const before = pairs.slice(0, index);
    const typeId = pair.connecteam?.policyTypeId;
    const categoryId = pair.eh?.leaveCategoryId;
    const sameType = before.findIndex((one) => typeId && one.connecteam?.policyTypeId === typeId);
    const sameCategory = before.findIndex(
      (one) => categoryId && one.eh?.leaveCategoryId === categoryId,
    );
    if (sameType >= 0)
      problems.push(`${pair.label}: ${usedTwice("Connecteam policy type", sameType + 1)}`);
    if (sameCategory >= 0)
      problems.push(`${pair.label}: ${usedTwice("EH leave category", sameCategory + 1)}`);
  });
  return { pairs, problems };
}

function readConnecteam(value: unknown): { side: PairToCheck["connecteam"]; problems: string[] } {
  if (!isObject(value))
    return { side: null, problems: ["connecteam must be an object with policyTypeId and name."] };
  const problems = unknownFields(
    value,
    ["policyTypeId", "name", "confirmedPolicyIds"],
    "connecteam.",
  );

  const { policyTypeId, confirmedPolicyIds = [] } = value;
  const usable = isText(policyTypeId) && !policyTypeId.startsWith(EXAMPLE);
  if (!isText(policyTypeId))
    problems.push("connecteam.policyTypeId must be the policy type's ID, in quotes.");
  else if (!usable)
    problems.push(
      "still has the example's ID. Replace it with a real one from `npm run check:leave-types`.",
    );
  if (!isText(value.name))
    problems.push("connecteam.name must be the policy type's name in Connecteam.");
  const confirmed = Array.isArray(confirmedPolicyIds) && confirmedPolicyIds.every(isText);
  if (!confirmed)
    problems.push("connecteam.confirmedPolicyIds must be a list of policy IDs, each in quotes.");

  const side = usable && {
    policyTypeId,
    name: isText(value.name) ? value.name : null,
    confirmedPolicyIds: confirmed ? confirmedPolicyIds : [],
  };
  return { side: side || null, problems };
}

function readEh(value: unknown): { side: PairToCheck["eh"]; problems: string[] } {
  if (!isObject(value))
    return { side: null, problems: ["eh must be an object with leaveCategoryId and name."] };
  const problems = unknownFields(value, ["leaveCategoryId", "name"], "eh.");

  const { leaveCategoryId } = value;
  const usable = isWholeNumber(leaveCategoryId);
  if (!usable) problems.push("eh.leaveCategoryId must be a whole number, without quotes.");
  if (!isText(value.name)) problems.push("eh.name must be the leave category's name in EH.");
  const side = usable && { leaveCategoryId, name: isText(value.name) ? value.name : null };
  return { side: side || null, problems };
}

function labelOf(value: unknown, number: number): string {
  if (!isObject(value)) return `Pair ${number}`;
  const name = (side: unknown) =>
    isObject(side) && isText(side.name) ? JSON.stringify(side.name) : "no name";
  return `Pair ${number} (${name(value.connecteam)} → ${name(value.eh)})`;
}

/** Most likely a typing mistake, which would otherwise be ignored without a word. */
function unknownFields(from: Record<string, unknown>, known: string[], path = ""): string[] {
  return Object.keys(from)
    .filter((name) => !known.includes(name))
    .map((name) => `${path}${name} isn't a field here. Use only ${known.join(", ")}.`);
}

function usedTwice(what: string, first: number): string {
  return `uses the same ${what} as pair ${first}. Each can be used once: remove one pair.`;
}

function isObject(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function isText(value: unknown): value is string {
  return typeof value === "string" && value.trim() !== "";
}

function isWholeNumber(value: unknown): value is number {
  return Number.isSafeInteger(value) && Number(value) > 0;
}
