// Turn collection-wide notifications into complete snapshots for active queries.
// Each query can have one running read and one pending refresh.
export class SharedReads {
  constructor(collection, concurrency) {
    this.collection = collection;
    this.concurrency = concurrency;
    this.queries = new Set();
    this.pending = new Set();
    this.running = 0;
  }

  observe(cursor, next, error) {
    this.collection.retain();
    const query = { cursor, next, error, reading: false };
    this.queries.add(query);
    this.pending.add(query);
    this.drain();
    return () => {
      this.queries.delete(query);
      this.pending.delete(query);
      this.collection.release();
    };
  }

  invalidate() {
    for (const query of this.queries) this.pending.add(query);
    this.drain();
  }

  drain() {
    for (const query of this.pending) {
      if (this.running >= this.concurrency) break;
      if (query.reading) continue;
      this.pending.delete(query);
      query.reading = true;
      this.running++;
      void this.read(query);
    }
  }

  async read(query) {
    try {
      await this.collection.listener.ready;
      if (!this.queries.has(query)) return;
      const { selector, options } = query.cursor;
      const rows = await this.collection.source.read(selector, options);
      if (this.queries.has(query)) query.next(rows);
    } catch (error) {
      if (this.queries.has(query)) query.error(error);
    } finally {
      query.reading = false;
      this.running--;
      this.drain();
    }
  }
}
