// A normal state request can return a recent backend frame. Joining it does
// not satisfy a user refresh. Share one explicit read per selected vehicle.
export class VehicleRefresh<T extends { isSuccess: boolean }> {
  private work?: Promise<T | undefined>;
  private started = false;
  private busy = false;
  private listeners = new Set<() => void>();

  subscribe = (listener: () => void) => {
    this.listeners.add(listener);
    return () => { this.listeners.delete(listener); };
  };
  isBusy = () => this.busy;
  private progress(busy: boolean) {
    if (this.busy === busy) return;
    this.busy = busy;
    for (const listener of this.listeners) listener();
  }

  // Called at the beginning of a query, including its retries.
  beginRead() {
    if (!this.work) return false;
    this.started = true;
    return true;
  }

  request(read: () => Promise<T>, current: () => boolean, notify = false) {
    if (!current()) return Promise.resolve(undefined);
    if (!this.work) {
      this.started = false;
      this.work = Promise.resolve().then(async () => {
        if (!current()) return;
        let result = await read();
        // A request already in flight never saw beginRead(). Follow it once,
        // provided it succeeded and the vehicle and session are still current.
        if (!this.started && result.isSuccess && current()) result = await read();
        return current() ? result : undefined;
      }).finally(() => {
        this.work = undefined;
        this.progress(false);
      });
    }
    if (notify) this.progress(true);
    return this.work;
  }
}
