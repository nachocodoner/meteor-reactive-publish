declare module 'meteor/nachocodoner:reactive-publish/external' {
  type Row = { _id: string };
  type Query = Record<string, unknown>;
  type MaybePromise<T> = T | Promise<T>;
  type Watch = (invalidate: () => void) => {
    ready: Promise<void>;
    stop(): void;
  };
  type Observe<T> = (
    selector: Query,
    options: Query,
    callbacks: { next(rows: T[]): void; error(cause: unknown): void }
  ) => () => void;

  export type ExternalSource<T extends Row> = {
    read(selector: Query, options: Query): MaybePromise<T[]>;
    insert?(doc: T): unknown;
    update?(id: string, fields: Partial<Omit<T, '_id'>>): unknown;
    remove?(id: string): unknown;
  } & (
    | { watch: Watch; observe?: Observe<T> }
    | { observe: Observe<T>; watch?: Watch }
  );

  export interface ExternalCursor<T extends Row> {
    share(scope: string): ExternalCursor<T>;
    fetchAsync(): Promise<T[]>;
  }

  export class ExternalCollection<T extends Row = Row & Query> {
    constructor(
      name: string,
      source: ExternalSource<T>,
      options?: { maxConcurrentReads?: number }
    );
    find(selector?: Query, options?: Query): ExternalCursor<T>;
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

  export function postgresSource<T extends Row = Row & Query>(options: {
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
  }): ExternalSource<T>;

  export function firestoreSource<D, T extends Row>(options: {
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
  }): ExternalSource<T>;
}
