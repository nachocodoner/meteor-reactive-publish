// Server only. Applications supply their own database or API clients.
export { RemoteCollection } from './lib/ExternalSources/RemoteCollection';
export { firestoreAdapter } from './lib/ExternalSources/firestore';
export { postgresAdapter } from './lib/ExternalSources/postgres';
