import { initializeApp, type FirebaseApp } from 'firebase/app';
import { getAuth, type Auth } from 'firebase/auth';
import { getFirestore, type Firestore } from 'firebase/firestore';

const env = (import.meta as { env?: Record<string, string | undefined> }).env ?? {};

const firebaseConfig = {
  apiKey: env.VITE_FIREBASE_API_KEY?.trim() ?? '',
  authDomain: env.VITE_FIREBASE_AUTH_DOMAIN?.trim() ?? '',
  projectId: env.VITE_FIREBASE_PROJECT_ID?.trim() ?? '',
  storageBucket: env.VITE_FIREBASE_STORAGE_BUCKET?.trim() ?? '',
  messagingSenderId: env.VITE_FIREBASE_MESSAGING_SENDER_ID?.trim() ?? '',
  appId: env.VITE_FIREBASE_APP_ID?.trim() ?? '',
  measurementId: env.VITE_FIREBASE_MEASUREMENT_ID?.trim() ?? '',
};

export const isFirebaseConfigured = Boolean(
  firebaseConfig.apiKey && firebaseConfig.authDomain && firebaseConfig.projectId
);

export const app: FirebaseApp | null = isFirebaseConfigured
  ? initializeApp(firebaseConfig)
  : null;
export const auth: Auth | null = app ? getAuth(app) : null;
export const db: Firestore | null = app ? getFirestore(app) : null;
