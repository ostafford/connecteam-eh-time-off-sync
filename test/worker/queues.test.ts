import { createExecutionContext, createMessageBatch, getQueueResult } from "cloudflare:test";
import { env } from "cloudflare:workers";
import { afterEach, describe, expect, it, vi } from "vitest";
import { Employee } from "../../src/employee.ts";
import worker, { type EmployeeJob } from "../../src/index.ts";

afterEach(() => {
  vi.restoreAllMocks();
});

async function deliver(queue: string, attempts: number, ...connecteamUserIds: number[]) {
  const batch = createMessageBatch<EmployeeJob>(
    queue,
    connecteamUserIds.map((connecteamUserId) => ({
      id: `message-${connecteamUserId}`,
      timestamp: new Date(),
      attempts,
      body: { connecteamUserId },
    })),
  );
  const retries = batch.messages.map((message) => vi.spyOn(message, "retry"));
  const ctx = createExecutionContext();
  await worker.queue(batch, env);
  const { explicitAcks, retryMessages } = await getQueueResult(batch, ctx);
  return {
    acked: explicitAcks,
    retried: retryMessages.map((m) => m.msgId),
    delays: retries.flatMap((retry) => retry.mock.calls.map(([options]) => options?.delaySeconds)),
  };
}

/** Replaces one of the object's jobs, and records which employee it ran for. */
function stubJob(job: "createLeave" | "syncBalances", failFor: string[] = []) {
  const ranFor: string[] = [];
  vi.spyOn(Employee.prototype, job).mockImplementation(async function (this: Employee) {
    const { ctx } = this as unknown as { ctx: DurableObjectState };
    const connecteamUserId = ctx.id.name ?? "unnamed";
    ranFor.push(connecteamUserId);
    if (failFor.includes(connecteamUserId)) throw new Error("outside API failed");
  });
  return ranFor;
}

describe("the create-leave queue", () => {
  const queue = "eh-time-off-create-leave";

  it("runs the job in that employee's object", async () => {
    const ranFor = stubJob("createLeave");
    expect(await deliver(queue, 1, 101)).toMatchObject({ acked: ["message-101"], retried: [] });
    expect(ranFor).toEqual(["101"]);
  });

  it("never retries a failed create", async () => {
    stubJob("createLeave", ["101"]);
    expect(await deliver(queue, 1, 101)).toMatchObject({ acked: ["message-101"], retried: [] });
  });
});

describe("the balance-sync queue", () => {
  const queue = "eh-time-off-balance-sync";

  it("runs the job in each employee's object", async () => {
    const ranFor = stubJob("syncBalances");
    const result = await deliver(queue, 1, 101, 102);
    expect(result).toMatchObject({ acked: ["message-101", "message-102"], retried: [] });
    expect(ranFor.sort()).toEqual(["101", "102"]);
  });

  it("retries only the employee that failed, after a delay that grows", async () => {
    stubJob("syncBalances", ["101"]);
    expect(await deliver(queue, 1, 101, 102)).toEqual({
      acked: ["message-102"],
      retried: ["message-101"],
      delays: [30],
    });
    expect((await deliver(queue, 2, 101)).delays).toEqual([60]);
  });
});

it("refuses a batch from a queue it doesn't know", async () => {
  await expect(deliver("some-other-queue", 1, 101)).rejects.toThrow("some-other-queue");
});
