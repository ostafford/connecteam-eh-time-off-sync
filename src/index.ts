import { pollLeave } from "./leave-sync.ts";
import { retryDelaySeconds } from "./retry-delay.ts";

export { CallAllowance } from "./connecteam/call-allowance.ts";
export { EhCallPace } from "./eh/call-pace.ts";
export { Employee } from "./employee.ts";

/** One job for one employee. The queue it's on says which job. */
export interface EmployeeJob {
  connecteamUserId: number;
}

export default {
  async queue(batch, env) {
    // Employees run side by side; each one's object keeps their own jobs in line.
    switch (batch.queue) {
      case "eh-time-off-create-leave":
        await Promise.all(batch.messages.map((message) => createLeave(message, env)));
        break;
      case "eh-time-off-balance-sync":
        await Promise.all(batch.messages.map((message) => syncBalances(message, env)));
        break;
      default:
        throw new Error(`No handler for queue ${batch.queue}`);
    }
  },

  async scheduled(controller, env) {
    switch (controller.cron) {
      case "*/5 * * * *":
        await pollLeave(env);
        break;
      case "7 17 * * *":
        console.log(JSON.stringify({ message: "Daily Balance sync: nothing to do yet" })); // #10
        break;
      default:
        throw new Error(`No handler for cron ${controller.cron}`);
    }
  },
} satisfies ExportedHandler<Env, EmployeeJob>;

function employee(message: Message<EmployeeJob>, env: Env) {
  return env.EMPLOYEE.getByName(String(message.body.connecteamUserId));
}

/** Acked even when it fails: retrying a create can pay the leave twice (ADR-0011). */
async function createLeave(message: Message<EmployeeJob>, env: Env): Promise<void> {
  try {
    await employee(message, env).createLeave();
  } catch (error) {
    logFailure("Create leave failed; not retried", message, error);
  }
  message.ack();
}

/** Retried when it fails: it overwrites the Mirrored balances, so repeating it is safe. */
async function syncBalances(message: Message<EmployeeJob>, env: Env): Promise<void> {
  try {
    await employee(message, env).syncBalances();
    message.ack();
  } catch (error) {
    logFailure("Balance sync failed", message, error);
    message.retry({ delaySeconds: retryDelaySeconds(message.attempts) });
  }
}

/** Leaves out the CT User ID, which can be the employee's Payroll ID. */
function logFailure(what: string, message: Message<EmployeeJob>, error: unknown): void {
  console.error(
    JSON.stringify({
      message: what,
      messageId: message.id,
      attempts: message.attempts,
      error: error instanceof Error ? error.message : String(error),
    }),
  );
}
