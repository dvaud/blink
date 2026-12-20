import { describe, expect, it } from "vitest";
import { SettingsQueue, type QueueState } from "./settingsQueue";

type S = { a: number; b: boolean; c: string };
const start: S = { a: 1, b: false, c: "x" };

/** A save that rejects any `a` below 1, as the app rejects an interval of 0. */
function setup() {
  const calls: S[] = [];
  const states: QueueState<S>[] = [];
  const save = async (s: S) => {
    calls.push(s);
    await Promise.resolve();
    if (s.a < 1) throw { code: "invalidSettings", fields: [{ field: "a" }] };
    return s;
  };
  const queue = new SettingsQueue<S>(start, save, (state) => states.push(state));
  return { queue, calls, states };
}

describe("SettingsQueue", () => {
  it("shows a change at once and saves changes one after another", async () => {
    const { queue, calls, states } = setup();
    queue.change((s) => ({ ...s, a: 5 }));
    queue.change((s) => ({ ...s, b: true }));
    expect(states.at(-1)?.draft).toEqual({ a: 5, b: true, c: "x" });
    await queue.settled();
    expect(calls).toEqual([
      { a: 5, b: false, c: "x" },
      { a: 5, b: true, c: "x" },
    ]);
    expect(queue.state).toEqual({ saved: { a: 5, b: true, c: "x" }, draft: { a: 5, b: true, c: "x" }, error: null });
  });

  it("drops a rejected change on its own and keeps the changes made after it", async () => {
    const { queue, calls } = setup();
    queue.change((s) => ({ ...s, c: "y" }));
    queue.change((s) => ({ ...s, a: 0 })); // rejected
    queue.change((s) => ({ ...s, b: true })); // made after it, e.g. the click that left the field
    await queue.settled();
    // The change after the rejected one was saved without the rejected value.
    expect(calls.at(-1)).toEqual({ a: 1, b: true, c: "y" });
    expect(queue.state.saved).toEqual({ a: 1, b: true, c: "y" });
    expect(queue.state.draft).toEqual({ a: 1, b: true, c: "y" });
    // The later valid change succeeded, clearing the earlier rejection error.
    expect(queue.state.error).toBeNull();
  });

  it("keeps a rejection error until the user changes something else", async () => {
    const { queue } = setup();
    queue.change((s) => ({ ...s, a: 0 })); // rejected
    await queue.settled();
    expect(queue.state.error).toMatchObject({ code: "invalidSettings" });
    queue.change((s) => ({ ...s, c: "z" }));
    expect(queue.state.error).toBeNull();
    await queue.settled();
  });

  it("clears error when a queued valid patch succeeds after an earlier in-flight patch rejects", async () => {
    let rejectFirst!: (err: unknown) => void;
    let call = 0;
    const save = (s: S) => {
      call += 1;
      if (call === 1) {
        return new Promise<S>((_resolve, reject) => {
          rejectFirst = reject;
        });
      }
      return Promise.resolve(s);
    };
    const queue = new SettingsQueue<S>(start, save, () => {});

    const first = queue.change((s) => ({ ...s, a: 0 })); // in-flight
    const second = queue.change((s) => ({ ...s, a: 5 })); // queued while first is in-flight
    rejectFirst({ code: "invalidSettings", fields: [{ field: "a" }] });

    await expect(Promise.all([first, second])).resolves.toEqual([false, true]);
    expect(queue.state.saved).toEqual({ a: 5, b: false, c: "x" });
    expect(queue.state.error).toBeNull();

    // Also clears error when the queued patch matches `saved` (reverts back to saved).
    call = 0;
    const third = queue.change((s) => ({ ...s, a: 0 })); // in-flight
    const revert = queue.change((s) => ({ ...s, a: 5 })); // matches saved
    rejectFirst({ code: "invalidSettings", fields: [{ field: "a" }] });

    await expect(Promise.all([third, revert])).resolves.toEqual([false, true]);
    expect(queue.state.error).toBeNull();
  });

  it("tells each change whether it is in effect", async () => {
    const { queue } = setup();
    const results = [queue.change((s) => ({ ...s, a: 0 })), queue.change((s) => ({ ...s, b: true })), queue.change((s) => s)];
    await expect(Promise.all(results)).resolves.toEqual([false, true, true]);
  });

  it("doesn't save a change that changes nothing", async () => {
    const { queue, calls } = setup();
    queue.change((s) => ({ ...s, a: 1 }));
    await queue.settled();
    expect(calls).toEqual([]);
  });

  it("settles also when nothing is waiting", async () => {
    const { queue } = setup();
    await expect(queue.settled()).resolves.toBeUndefined();
  });
});
