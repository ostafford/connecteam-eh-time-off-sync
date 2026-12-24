import file from "../clients/self/leave-types.json";
import { readLeaveTypes } from "./leave-types.ts";

/** One pair of the Leave type mapping. The names in the file are for people only. */
export interface LeaveTypePair {
  policyTypeId: string;
  leaveCategoryId: number;
}

/**
 * This client's Leave type mapping, bundled with whatever Worker code imports
 * this. The leave sync (#8) is the first that will. An approved
 * request whose policy type isn't in it is Unmapped leave. Throws on a file the
 * deploy script would refuse, the placeholder included.
 */
export function leaveTypeMapping(): LeaveTypePair[] {
  const { pairs, problems } = readLeaveTypes(file);
  if (problems.length > 0) throw new Error(`The leave type mapping: ${problems.join(" ")}`);
  return pairs.flatMap(({ connecteam, eh }) =>
    connecteam && eh
      ? [{ policyTypeId: connecteam.policyTypeId, leaveCategoryId: eh.leaveCategoryId }]
      : [],
  );
}
