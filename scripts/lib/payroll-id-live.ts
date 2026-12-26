/**
 * The check on PAYROLL_ID_SOURCE that needs Connecteam: a chosen field exists
 * and holds text. It only reads. A failed read is a problem, never a pass.
 */
import { parseEnv } from "node:util";
import { ConnecteamClient } from "../../src/connecteam/client.ts";
import type { CustomFieldDefinition } from "../../src/connecteam/types.ts";
import { type PayrollIdSource, readPayrollIdSource } from "../../src/payroll-id-source.ts";
import { failureReason } from "../../src/result.ts";
import { API_KEY, PAYROLL_ID_SOURCE, readValue } from "./deploy-config.ts";
import { allowance } from "./setup-clients.ts";

/** `listing` is the text fields to choose from. `pass` is what to print when nothing is wrong. */
export async function checkPayrollIdLive(
  devVarsText: string,
  send: typeof fetch = fetch,
): Promise<{ problems: string[]; listing: string[]; pass: string[] }> {
  const devVars = parseEnv(devVarsText);
  const problems: string[] = [];
  const apiKey = readValue(devVars, "CONNECTEAM_API_KEY", API_KEY, problems);
  const setting = readValue(devVars, "PAYROLL_ID_SOURCE", PAYROLL_ID_SOURCE, problems);
  const source = setting === null ? null : readPayrollIdSource(setting);
  if (apiKey === null) return { problems, listing: [], pass: [] };

  const client = new ConnecteamClient({ work: "leave", fetch: send, apiKey, allowance });
  const fields = await client.listCustomFields();
  if (fields.outcome !== "ok") {
    problems.push(
      `Couldn't read Connecteam's custom fields: ${failureReason(fields)}. Check CONNECTEAM_API_KEY in .dev.vars, or try again later. PAYROLL_ID_SOURCE wasn't checked against Connecteam.`,
    );
    return { problems, listing: [], pass: [] };
  }
  const checked = source ? checkSource(source, fields.data) : { problems: [], pass: [] };
  return {
    problems: [...problems, ...checked.problems],
    listing: listTextFields(fields.data),
    pass: checked.pass,
  };
}

function checkSource(
  source: PayrollIdSource,
  fields: CustomFieldDefinition[],
): { problems: string[]; pass: string[] } {
  if (source.from === "ct-user-id")
    return { problems: [], pass: ["✓ Payroll ID: each person's CT User ID"] };

  const id = source.customFieldId;
  const field = fields.find((one) => one.id === id);
  if (!field)
    return refuse(
      `Connecteam has no custom field ${id}. Copy the ID from \`npm run check:payroll-id\`.`,
    );
  const name = JSON.stringify(field.name);
  if (field.type !== "str")
    return refuse(
      `Connecteam field ${id} (${name}) is a ${field.type} field. Only a text field can hold a Payroll ID.`,
    );
  return {
    problems: [],
    pass: [
      `✓ Payroll ID: Connecteam field ${id} (${name}). Check that's the field that holds the External IDs in EH.`,
      "! Anyone whose field is blank is an Unmatched employee. Their CT User ID isn't used instead.",
    ],
  };
}

function refuse(problem: string) {
  return { problems: [`PAYROLL_ID_SOURCE: ${problem}`], pass: [] };
}

function listTextFields(fields: CustomFieldDefinition[]): string[] {
  const rows = fields
    .filter((one) => one.type === "str")
    .map((one) => `  ${one.id}  ${JSON.stringify(one.name)}`);
  return ["Connecteam text fields:", ...(rows.length > 0 ? rows : ["  none"])];
}
