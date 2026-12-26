/** The part of `npm run deploy` that changes the Cloudflare account, once every check has passed. */
import { spawnSync } from "node:child_process";

/** `input` is what the command reads from its standard input, when it needs any. */
export interface Command {
  args: string[];
  input?: string;
}

/**
 * Migrates the database, then deploys the Worker with its API keys. Returns
 * false at the first step that fails, so new code never runs on an old database.
 * `wrangler` runs one command and says whether it worked.
 *
 * The keys go in as JSON on standard input. That keeps them out of the command
 * line, and unlike a .env file, JSON leaves a `$` or quote in a key alone.
 */
export function deploy(
  secrets: Record<string, string>,
  config: string,
  wrangler: (command: Command) => boolean,
): boolean {
  const migrate = ["d1", "migrations", "apply", "DB", "--remote", "--config", config];
  const deployWorker = ["deploy", "--config", config, "--secrets-file", "/dev/stdin"];
  return (
    wrangler({ args: migrate }) && wrangler({ args: deployWorker, input: JSON.stringify(secrets) })
  );
}

/**
 * Runs a program with its output shown, and says whether it worked. It never
 * asks anything: answering no to a migration would still count as success.
 */
export function run(program: string[], input?: string): boolean {
  // Through `cat`, because Node's own input is a socket, which /dev/stdin can't open.
  const [command = "", ...args] =
    input === undefined ? program : ["sh", "-c", 'cat | "$@"', "sh", ...program];
  const { status, error } = spawnSync(command, args, {
    input,
    stdio: [input === undefined ? "ignore" : "pipe", "inherit", "inherit"],
  });
  if (error) throw error;
  return status === 0;
}
