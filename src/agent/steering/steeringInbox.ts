import type { TurnSteerResult, TurnSteeringHandle } from "./turnSteering";

type PendingSteer = {
  text: string;
  resolve: (result: TurnSteerResult) => void;
};

/**
 * Steering for a turn that takes input only at its own step boundaries.
 *
 * `steer` parks the message; the turn calls `drain` right before its next
 * model call and receives every parked message, which then count as
 * delivered. When the turn ends, `close` answers the messages it never
 * drained with `turn_ended`, so the caller can queue them instead.
 */
export class SteeringInbox implements TurnSteeringHandle {
  private pending: PendingSteer[] = [];
  private closed = false;

  steer(text: string): Promise<TurnSteerResult> {
    if (this.closed) {
      return Promise.resolve({ status: "rejected", reason: "turn_ended" });
    }
    return new Promise((resolve) => {
      this.pending.push({ text, resolve });
    });
  }

  /**
   * Takes every parked message. `deliver` runs before any steer resolves, so
   * a message counts as delivered only once the turn has really taken it.
   */
  async drain(
    deliver: (texts: string[]) => Promise<void> | void,
  ): Promise<number> {
    if (!this.pending.length) return 0;
    const taken = this.pending;
    this.pending = [];
    try {
      await deliver(taken.map((entry) => entry.text));
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      for (const entry of taken)
        entry.resolve({ status: "rejected", reason: "failed", message });
      throw error;
    }
    for (const entry of taken) entry.resolve({ status: "delivered" });
    return taken.length;
  }

  close(): void {
    this.closed = true;
    const left = this.pending;
    this.pending = [];
    for (const entry of left)
      entry.resolve({ status: "rejected", reason: "turn_ended" });
  }
}
