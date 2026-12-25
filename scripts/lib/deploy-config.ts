/**
 * Builds the config a deploy uses: the tracked wrangler.jsonc template plus this
 * deployment's own values from the git-ignored .dev.vars. CLAUDE.md, "Keep each
 * deployment's values in a git-ignored file", says why.
 *
 * No file or network access here, so the checks can be tested without either.
 */
import { parseEnv } from "node:util";
import { type ParseError, parse } from "jsonc-parser";
import { PAYROLL_ID_SOURCE_MUST_BE, readPayrollIdSource } from "../../src/payroll-id-source.ts";
import { readSendLeave, SEND_LEAVE_MUST_BE } from "../../src/send-leave.ts";

export const BUILT_CONFIG = "wrangler.built.jsonc";

const UUID = /^[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i;
const NIL_UUID = "00000000-0000-0000-0000-000000000000";

export interface Check {
  isValid: (value: string) => boolean;
  /** Completes "<NAME> must be ...". */
  mustBe: string;
}

const DATABASE_ID: Check = {
  isValid: (value) => UUID.test(value) && value !== NIL_UUID,
  mustBe: "the database's id from `npx wrangler d1 list`",
};

export const EH_BUSINESS_ID: Check = {
  isValid: (value) => /^[1-9]\d*$/.test(value),
  mustBe: "the client's EH Payroll business ID, a whole number",
};

export const PAYROLL_ID_SOURCE: Check = {
  isValid: (value) => readPayrollIdSource(value) !== null,
  mustBe: PAYROLL_ID_SOURCE_MUST_BE,
};

const SEND_LEAVE: Check = {
  isValid: (value) => readSendLeave(value) !== null,
  mustBe: SEND_LEAVE_MUST_BE,
};

export const API_KEY: Check = {
  isValid: () => true,
  mustBe: "the API key made for this integration",
};

/** One check for each entry in the template's `vars`. Add a var there and its check here. */
const VARS: Record<string, Check> = { EH_BUSINESS_ID, PAYROLL_ID_SOURCE, SEND_LEAVE };

interface Template {
  vars?: Record<string, string>;
  secrets?: { required?: string[] };
  d1_databases?: { binding: string; database_id: string }[];
  [key: string]: unknown;
}

export type BuildResult =
  | {
      ok: true;
      config: Template;
      databaseId: string;
      vars: Record<string, string>;
      /** The API keys, which aren't in `config`: never print them or write them to a file. */
      secrets: Record<string, string>;
    }
  | { ok: false; problems: string[] };

export function buildDeployConfig(templateText: string, devVarsText: string): BuildResult {
  const errors: ParseError[] = [];
  const config: Template = parse(templateText, errors, { allowTrailingComma: true });
  if (errors.length > 0) return { ok: false, problems: ["wrangler.jsonc isn't valid JSONC"] };
  const database = config.d1_databases?.find((d) => d.binding === "DB");
  if (!database) return { ok: false, problems: ["wrangler.jsonc has no DB database"] };

  const devVars = parseEnv(devVarsText);
  const problems: string[] = [];
  const read = (name: string, check: Check | undefined): string => {
    if (check) return readValue(devVars, name, check, problems) ?? "";
    problems.push(`${name} has no check in scripts/lib/deploy-config.ts`);
    return "";
  };

  const databaseId = read("D1_DATABASE_ID", DATABASE_ID);
  const vars = Object.fromEntries(
    Object.keys(config.vars ?? {}).map((name) => [name, read(name, VARS[name])]),
  );
  const secrets = Object.fromEntries(
    (config.secrets?.required ?? []).map((name) => [name, read(name, API_KEY)]),
  );
  if (problems.length > 0) return { ok: false, problems };

  database.database_id = databaseId;
  return { ok: true, config: { ...config, vars }, databaseId, vars, secrets };
}

/** One value from .dev.vars, or null after adding why it can't be used to `problems`. */
export function readValue(
  devVars: NodeJS.Dict<string>,
  name: string,
  check: Check,
  problems: string[],
): string | null {
  const value = devVars[name]?.trim() ?? "";
  if (value && check.isValid(value)) return value;
  problems.push(`${name} ${value ? "" : "is missing. It "}must be ${check.mustBe}`);
  return null;
}
