/** The checks on the Leave type mapping that need only the file. */
import { type PairToCheck, readLeaveTypes } from "../../src/leave-types.ts";

export const LEAVE_TYPES_FILE = "clients/self/leave-types.json";

/** Takes the file's text, or undefined when there's no file. */
export function checkLeaveTypesFile(text: string | undefined): {
  pairs: PairToCheck[];
  problems: string[];
} {
  if (text === undefined)
    return refuse("not found. Restore your backup, or run `npm install` and fill it in.");
  let file: unknown;
  try {
    file = JSON.parse(text);
  } catch (error) {
    return refuse(`isn't valid JSON: ${error instanceof Error ? error.message : error}`);
  }
  const { pairs, problems } = readLeaveTypes(file);
  return {
    pairs,
    problems: problems.map((one) => (one.startsWith("Pair ") ? one : `${LEAVE_TYPES_FILE} ${one}`)),
  };
}

function refuse(problem: string) {
  return { pairs: [], problems: [`${LEAVE_TYPES_FILE} ${problem}`] };
}
