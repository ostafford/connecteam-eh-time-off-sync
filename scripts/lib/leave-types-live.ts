/**
 * The checks on the Leave type mapping that need Connecteam and EH. It only
 * reads. A system that can't be read in full is a problem, never a pass.
 */
import { parseEnv } from "node:util";
import type { Allowance } from "../../src/connecteam/allowance.ts";
import { ConnecteamClient } from "../../src/connecteam/client.ts";
import type { PolicyType } from "../../src/connecteam/types.ts";
import { EhClient } from "../../src/eh/client.ts";
import type { Pace } from "../../src/eh/pace.ts";
import type { LeaveCategory } from "../../src/eh/types.ts";
import type { PairToCheck } from "../../src/leave-types.ts";
import type { Failure, Result } from "../../src/result.ts";
import { type Check, EH_BUSINESS_ID, readValue } from "./deploy-config.ts";

const API_KEY: Check = { isValid: () => true, mustBe: "the API key made for this integration" };
const COPY_ID = "Copy the ID from `npm run check:leave-types`.";

/**
 * Stand-ins for the counters the Worker's jobs share, which only exist inside a
 * Worker. One run makes a handful of calls, so there's nothing to count, only
 * EH's calls to space out. After a 429 the clients wait 1 s, then 4 s.
 */
const allowance: Allowance = {
  take: async () => ({ allowed: true }),
  report: async () => {},
  tooManyRequests: async () => null,
};
const pace: Pace = {
  takeTurn: async () => ({ given: true, waitMs: 250 }),
  tooManyRequests: async () => {},
};

/** `listing` is both systems' names and IDs, for a person to choose pairs from. */
export async function checkLeaveTypesLive(
  pairs: PairToCheck[],
  devVarsText: string,
  send: typeof fetch = fetch,
): Promise<{ problems: string[]; listing: string[] }> {
  const devVars = parseEnv(devVarsText);
  const problems: string[] = [];
  const connecteamKey = readValue(devVars, "CONNECTEAM_API_KEY", API_KEY, problems);
  const ehKey = readValue(devVars, "EH_API_KEY", API_KEY, problems);
  const businessId = readValue(devVars, "EH_BUSINESS_ID", EH_BUSINESS_ID, problems);

  const shared = { work: "leave", fetch: send } as const;
  const [policyTypes, categories] = await Promise.all([
    connecteamKey === null
      ? null
      : new ConnecteamClient({ ...shared, apiKey: connecteamKey, allowance }).listPolicyTypes(),
    ehKey === null || businessId === null
      ? null
      : new EhClient({ ...shared, apiKey: ehKey, businessId, pace }).listLeaveCategories(),
  ]);

  const types = read(policyTypes, problems, (why) => {
    return `Couldn't read Connecteam's policy types: ${why}. Check CONNECTEAM_API_KEY in .dev.vars, or try again later. No pair was checked against Connecteam.`;
  });
  const leave = read(categories, problems, (why) => {
    return `Couldn't read EH's leave categories: ${why}. Check EH_API_KEY and EH_BUSINESS_ID in .dev.vars, or try again later. No pair was checked against EH.`;
  });
  for (const pair of pairs) {
    const found = [
      ...(types && pair.connecteam ? connecteamProblems(pair.connecteam, types) : []),
      ...(leave && pair.eh ? ehProblems(pair.eh, leave) : []),
    ];
    problems.push(...found.map((one) => `${pair.label}: ${one}`));
  }
  return {
    problems,
    listing: [...(types ? listPolicyTypes(types) : []), ...(leave ? listCategories(leave) : [])],
  };
}

/** What to print when nothing is wrong. It says what the check can't see. */
export function passMessage(pairs: PairToCheck[]): string[] {
  return [
    `✓ Leave type mapping: ${pairs.length} checked against Connecteam and EH`,
    "! Connecteam's API doesn't show the accrual amount or the negative balance limit. If a mapped policy has changed since you confirmed it, check again that accrual is 0 hours per cycle and \"Limit negative balance\" is on at 0 hours.",
  ];
}

function connecteamProblems(
  side: NonNullable<PairToCheck["connecteam"]>,
  policyTypes: PolicyType[],
): string[] {
  const { policyTypeId: id, name, confirmedPolicyIds } = side;
  const found = policyTypes.find((one) => one.id === id);
  if (!found) return [`Connecteam has no policy type ${id}. ${COPY_ID}`];

  const problems = wrongName(`Connecteam calls policy type ${id}`, found.name, name);
  if (found.policies.length === 0)
    problems.push(
      "the Connecteam policy type has no policies. Add one in Connecteam, or remove the pair.",
    );
  for (const policy of found.policies) {
    const which = `policy ${JSON.stringify(policy.name)}`;
    if (policy.unit !== "hours")
      problems.push(
        `${which} is in ${policy.unit}. Use a policy type whose policies are all in hours.`,
      );
    if (policy.accrualType !== "fixed")
      problems.push(
        `${which} has "${policy.accrualType}" accrual. In Connecteam, give it a limit with fixed accrual of 0 hours.`,
      );
    if (!confirmedPolicyIds.includes(policy.id))
      problems.push(
        `${which} (${policy.id}) isn't confirmed. The API doesn't show these settings, so check in Connecteam that accrual is 0 hours per cycle and "Limit negative balance" is on at 0 hours. Then add its ID to confirmedPolicyIds.`,
      );
  }
  return problems;
}

function ehProblems(side: NonNullable<PairToCheck["eh"]>, categories: LeaveCategory[]): string[] {
  const { leaveCategoryId: id, name } = side;
  const found = categories.find((one) => one.id === id);
  if (!found) return [`EH has no leave category ${id}. ${COPY_ID}`];

  const problems = wrongName(`EH calls leave category ${id}`, found.name, name);
  if (found.leaveUnitType !== "Hours")
    problems.push(
      `the EH leave category is in ${found.leaveUnitType.toLowerCase()}. Only one in hours can be synced: remove the pair and key this leave by hand.`,
    );
  if (found.isBalanceUntracked)
    problems.push(
      "EH keeps no balance for this leave category, so its leave would be held forever. Remove the pair and key this leave by hand.",
    );
  return problems;
}

/** Names never choose a pair (ADR-0003). They only show up an ID copied from the wrong row. */
function wrongName(whoCallsIt: string, live: string, inFile: string | null): string[] {
  if (inFile === null || live.trim() === inFile.trim()) return [];
  return [
    `${whoCallsIt} ${JSON.stringify(live)}, but the file says ${JSON.stringify(inFile)}. Check it's the right one, then correct the name.`,
  ];
}

function read<T>(
  result: Result<T> | null,
  problems: string[],
  problem: (why: string) => string,
): T | null {
  if (result === null) return null; // Never asked: its key is missing, which is already a problem.
  if (result.outcome === "ok") return result.data;
  problems.push(problem(reason(result)));
  return null;
}

/** Leaves out `detail`, which can hold the other system's own text. */
function reason(failure: Failure): string {
  if (failure.status === 200) return "its answer couldn't be understood";
  if (failure.status !== null) return `it answered ${failure.status}`;
  return failure.outcome === "retryable" && failure.reason === "timeout"
    ? "it didn't answer in time"
    : "it couldn't be reached";
}

function listPolicyTypes(policyTypes: PolicyType[]): string[] {
  const rows = policyTypes.flatMap(({ id, name, policies }) => [
    `  ${id}  ${JSON.stringify(name)}`,
    ...(policies.length === 0 ? ["    no policies"] : []),
    ...policies.map(
      (one) =>
        `    policy ${one.id}  ${JSON.stringify(one.name)}  ${one.unit}, ${one.accrualType} accrual`,
    ),
  ]);
  return ["Connecteam policy types:", ...rows];
}

function listCategories(categories: LeaveCategory[]): string[] {
  const rows = categories.map((one) => {
    const balance = one.isBalanceUntracked ? ", no balance kept" : "";
    return `  ${one.id}  ${JSON.stringify(one.name)}  ${one.leaveUnitType.toLowerCase()}${balance}`;
  });
  return ["EH leave categories:", ...rows];
}
