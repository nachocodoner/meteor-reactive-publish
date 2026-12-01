import { Firestore } from '@google-cloud/firestore';

// Both the Meteor server and the independent writer use the demo emulator.
process.env.FIRESTORE_EMULATOR_HOST ||= '127.0.0.1:8080';
process.env.METADATA_SERVER_DETECTION = 'none';
export const db = new Firestore({ projectId: 'demo-reactive-publish' });
