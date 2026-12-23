/**
 * Compares a built deploy with what's live on the logged-in Cloudflare account.
 * Anything it can't read counts as a refusal, except a Worker that doesn't exist
 * yet: that's a first deploy.
 */

export type LiveResult = { ok: true; notes: string[] } | { ok: false; problems: string[] };

interface LiveBinding {
  type: string;
  name: string;
  text?: string;
  /** A D1 binding's database. Wrangler sends it as `database_id` and reads it back as `id`. */
  id?: string;
  database_id?: string;
}

/** `wrangler` runs one command and returns its stdout, or throws with its output. */
export function checkLive(
  deploy: { databaseId: string; vars: Record<string, string> },
  wrangler: (args: string[]) => string,
): LiveResult {
  try {
    const databases: { uuid: string }[] = JSON.parse(wrangler(["d1", "list", "--json"]));
    if (!databases.some((database) => database.uuid === deploy.databaseId)) {
      return refuse(
        `D1_DATABASE_ID ${deploy.databaseId} isn't on the Cloudflare account wrangler is logged in to. ` +
          "Check the account (`npx wrangler whoami`) and the id (`npx wrangler d1 list`).",
      );
    }

    const versionId = liveVersionId(wrangler);
    if (versionId === null) return { ok: true, notes: ["No live Worker yet: first deploy"] };

    const version = JSON.parse(wrangler(["versions", "view", versionId, "--json"]));
    const bindings: LiveBinding[] = version.resources.bindings;

    const database = bindings.find((b) => b.type === "d1" && b.name === "DB");
    const liveDatabase = database?.database_id ?? database?.id;
    if (!liveDatabase) return refuse("The live Worker's settings show no DB database.");
    if (liveDatabase !== deploy.databaseId) {
      return refuse(
        `The live Worker uses database ${liveDatabase}, but .dev.vars has ${deploy.databaseId}.`,
      );
    }

    const notes = Object.entries(deploy.vars).flatMap(([name, next]) => {
      const live = bindings.find((b) => b.type === "plain_text" && b.name === name)?.text ?? "";
      return live === next ? [] : [`${name} changes from "${live}" to "${next}"`];
    });
    return { ok: true, notes };
  } catch (error) {
    return refuse(
      `Couldn't check the live account. ${error instanceof Error ? error.message : error}`,
    );
  }
}

/** The version serving most traffic, or null when the Worker doesn't exist yet. */
function liveVersionId(wrangler: (args: string[]) => string): string | null {
  let status: { versions: { version_id: string; percentage: number }[] };
  try {
    status = JSON.parse(wrangler(["deployments", "status", "--json"]));
  } catch (error) {
    // 10007 is Cloudflare's "This Worker does not exist on your account".
    if (/\b10007\b/.test(String(error))) return null;
    throw error;
  }
  const [main] = status.versions.sort((a, b) => b.percentage - a.percentage);
  if (!main) throw new Error("The live Worker has no deployed version.");
  return main.version_id;
}

function refuse(problem: string): LiveResult {
  return { ok: false, problems: [problem] };
}
