declare module 'meteor/nachocodoner:reactive-publish/remote' {
  type Row = { _id: string };
  type Query = Record<string, unknown>;
  type MaybePromise<T> = T | Promise<T>;
  /** Return cleanup immediately, or a handle if registration needs time. */
  type Subscribe = (
    refresh: () => void
  ) => (() => void) | { ready: Promise<void>; stop(): void };
  type Observe<T> = (
    selector: Query,
    options: Query,
    callbacks: { next(rows: T[]): void; error(cause: unknown): void }
  ) => () => void;

  /** Provide read and either a change signal (subscribe) or live query results (observe). */
  export type RemoteAdapter<T extends Row> = {
    /** Return the complete current result. Each document needs a stable string _id. */
    read(selector: Query, options: Query): MaybePromise<T[]>;
    insert?(doc: T): unknown;
    update?(id: string, fields: Partial<Omit<T, '_id'>>): unknown;
    remove?(id: string): unknown;
  } & (
    | { subscribe: Subscribe; observe?: Observe<T> }
    | { observe: Observe<T>; subscribe?: Subscribe }
  );

  export interface RemoteCursor<T extends Row> {
    share(scope: string): RemoteCursor<T>;
    fetchAsync(): Promise<T[]>;
  }

  export class RemoteCollection<T extends Row = Row & Query> {
    constructor(
      name: string,
      adapter: RemoteAdapter<T>,
      options?: { maxConcurrentReads?: number }
    );
    find(selector?: Query, options?: Query): RemoteCursor<T>;
    insertAsync(document: T): Promise<unknown>;
    updateAsync(id: string, fields: Partial<Omit<T, '_id'>>): Promise<unknown>;
    removeAsync(id: string): Promise<unknown>;
  }

  interface PgQueryable {
    query(
      sql: string,
      params?: unknown[]
    ): Promise<{ rows: Query[]; rowCount: number | null }>;
  }

  export function postgresAdapter<T extends Row = Row & Query>(options: {
    pool: PgQueryable;
    createClient(): PgQueryable & {
      connect(): Promise<unknown>;
      end(): Promise<unknown>;
      on(event: string, listener: (...args: any[]) => void): unknown;
      once(event: string, listener: (...args: any[]) => void): unknown;
    };
    table: string;
    columns: string[];
    schema?: string;
    channel?: string;
  }): RemoteAdapter<T>;

  export function firestoreAdapter<D, T extends Row>(options: {
    query(
      selector: Query,
      options: Query
    ): {
      get(): Promise<{ docs: D[] }>;
      onSnapshot(
        next: (snapshot: { docs: D[] }) => void,
        error: (cause: Error) => void
      ): () => void;
    };
    mapDocument(document: D): T;
  }): RemoteAdapter<T>;
}
