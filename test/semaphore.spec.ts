import { Semaphore } from "../src/common/semaphore";

function deferred<T = void>() {
  let resolve!: (value: T) => void;
  let reject!: (err: unknown) => void;
  const promise = new Promise<T>((res, rej) => {
    resolve = res;
    reject = rej;
  });
  return { promise, resolve, reject };
}

const tick = () => new Promise((r) => setImmediate(r));

describe("Semaphore", () => {
  it("runs at most `limit` tasks at once and starts waiters in order", async () => {
    const semaphore = new Semaphore(2);
    const [g0, g1, g2, g3] = [deferred(), deferred(), deferred(), deferred()];
    const gates = [g0, g1, g2, g3];
    const started: number[] = [];
    const runs = gates.map((gate, i) =>
      semaphore.run(async () => {
        started.push(i);
        await gate.promise;
        return i;
      }),
    );

    await tick();
    expect(started).toEqual([0, 1]);
    expect(semaphore.running).toBe(2);
    expect(semaphore.queued).toBe(2);

    g1.resolve();
    await tick();
    expect(started).toEqual([0, 1, 2]);
    expect(semaphore.running).toBe(2);

    g0.resolve();
    g2.resolve();
    g3.resolve();
    await expect(Promise.all(runs)).resolves.toEqual([0, 1, 2, 3]);
    expect(semaphore.running).toBe(0);
    expect(semaphore.queued).toBe(0);
  });

  it("frees the slot when a task fails", async () => {
    const semaphore = new Semaphore(1);
    await expect(
      semaphore.run(() => Promise.reject(new Error("boom"))),
    ).rejects.toThrow("boom");
    await expect(semaphore.run(() => Promise.resolve("next"))).resolves.toBe(
      "next",
    );
    expect(semaphore.running).toBe(0);
  });

  it("refuses a limit below one", () => {
    expect(() => new Semaphore(0)).toThrow();
    expect(() => new Semaphore(1.5)).toThrow();
  });
});
