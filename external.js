// Optional server-only entry point. Drivers are supplied by the application.
export { ExternalCollection } from './lib/ExternalSources/ExternalCollection';
export { firestoreSource } from './lib/ExternalSources/firestore';
export { postgresSource } from './lib/ExternalSources/postgres';
