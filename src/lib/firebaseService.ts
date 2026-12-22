import type { DailyWorkout, Effort, HealthSnapshot, TrainingFocusId, WatchActivity } from './types';

import {
  GoogleAuthProvider,
  createUserWithEmailAndPassword,
  onAuthStateChanged as fbOnAuthStateChanged,
  sendPasswordResetEmail,
  signInWithEmailAndPassword,
  signInWithPopup,
  signOut as fbSignOut,
  updateProfile,
  type User as FirebaseUser,
} from 'firebase/auth';
import { doc, getDoc, serverTimestamp, setDoc } from 'firebase/firestore';
import { auth, db, isFirebaseConfigured } from '../firebase';

export { isFirebaseConfigured };

export interface UserProfile {
  id: string;
  email: string;
  name: string;
  avatar_url?: string;
  is_demo: boolean;
  weekly_target_miles: number;
  longest_run_miles: number;
  garmlink_connected?: boolean;
  created_at: string;
}

const DEMO_USER_ID = 'demo-runner-local';
const DEMO_SESSION_KEY = 'racekit_demo_active';
const googleProvider = new GoogleAuthProvider();

const safeStorage = {
  getItem(key: string): string | null {
    try {
      return typeof window !== 'undefined' && window.localStorage
        ? window.localStorage.getItem(key)
        : null;
    } catch {
      return null;
    }
  },
  setItem(key: string, value: string): void {
    try {
      if (typeof window !== 'undefined' && window.localStorage) {
        window.localStorage.setItem(key, value);
      }
    } catch {}
  },
  removeItem(key: string): void {
    try {
      if (typeof window !== 'undefined' && window.localStorage) {
        window.localStorage.removeItem(key);
      }
    } catch {}
  },
};

function cleanForFirestore<T>(value: T): T {
  return JSON.parse(JSON.stringify(value));
}

function toUserProfile(fbUser: FirebaseUser): UserProfile {
  return {
    id: fbUser.uid,
    email: fbUser.email ?? '',
    name: fbUser.displayName?.trim() || fbUser.email?.split('@')[0] || 'Runner',
    avatar_url: fbUser.photoURL ?? undefined,
    is_demo: false,
    weekly_target_miles: 30,
    longest_run_miles: 10,
    created_at: fbUser.metadata.creationTime ?? new Date().toISOString(),
  };
}

export async function saveUserData(uid: string, data: Record<string, unknown>): Promise<void> {
  if (!db || !uid || uid === DEMO_USER_ID) return;
  try {
    await setDoc(
      doc(db, 'users', uid),
      {
        ...cleanForFirestore(data),
        updatedAt: serverTimestamp(),
      },
      { merge: true }
    );
  } catch (err) {
    console.warn('[Firebase] Failed to save user data:', err);
  }
}

export async function loadUserData(uid: string): Promise<Record<string, unknown> | null> {
  if (!db || !uid || uid === DEMO_USER_ID) return null;
  try {
    const snap = await getDoc(doc(db, 'users', uid));
    return snap.exists() ? (snap.data() as Record<string, unknown>) : null;
  } catch (err) {
    console.warn('[Firebase] Failed to load user data:', err);
    return null;
  }
}

async function hydrateLocalFromFirestore(uid: string): Promise<void> {
  const remote = await loadUserData(uid);
  if (!remote) return;
  if (remote.target_race !== undefined) {
    safeStorage.setItem(getUserStorageKey(uid, 'target_race'), JSON.stringify(remote.target_race));
  }
  if (Array.isArray(remote.prs)) {
    safeStorage.setItem(getUserStorageKey(uid, 'prs'), JSON.stringify(remote.prs));
  }
  if (typeof remote.garmin_sealed_key === 'string' && remote.garmin_sealed_key.trim()) {
    safeStorage.setItem(
      getUserStorageKey(uid, 'garmin_sealed_key'),
      remote.garmin_sealed_key.trim()
    );
  } else if (remote.garmin_sealed_key === null) {
    safeStorage.removeItem(getUserStorageKey(uid, 'garmin_sealed_key'));
  }
  if (remote.workouts && typeof remote.workouts === 'object') {
    for (const [focus, plan] of Object.entries(remote.workouts as Record<string, unknown>)) {
      if (plan && typeof plan === 'object') {
        safeStorage.setItem(getUserStorageKey(uid, `workouts_${focus}`), JSON.stringify(plan));
      }
    }
  }
}

export async function getCurrentUser(): Promise<UserProfile | null> {
  if (auth) {
    try {
      await auth.authStateReady();
      if (auth.currentUser) {
        const profile = toUserProfile(auth.currentUser);
        await hydrateLocalFromFirestore(profile.id);
        return profile;
      }
    } catch {}
  }
  if (safeStorage.getItem(DEMO_SESSION_KEY) === '1') {
    return startDemoModeSession();
  }
  return null;
}

export function onAuthStateChanged(callback: (user: UserProfile | null) => void): () => void {
  if (!auth) return () => {};
  return fbOnAuthStateChanged(auth, async (fbUser) => {
    if (fbUser) {
      const profile = toUserProfile(fbUser);
      await hydrateLocalFromFirestore(profile.id);
      callback(profile);
    } else {
      callback(null);
    }
  });
}

export async function signInWithGoogle(): Promise<{
  user: UserProfile | null;
  error: Error | null;
}> {
  if (!auth) {
    return { user: null, error: new Error('Firebase auth is not configured in .env.') };
  }
  try {
    const result = await signInWithPopup(auth, googleProvider);
    safeStorage.removeItem(DEMO_SESSION_KEY);
    const profile = toUserProfile(result.user);
    await saveUserData(profile.id, {
      displayName: profile.name,
      email: profile.email,
      avatar_url: profile.avatar_url ?? null,
    });
    await hydrateLocalFromFirestore(profile.id);
    return { user: profile, error: null };
  } catch (err) {
    return {
      user: null,
      error: err instanceof Error ? err : new Error('Google sign-in failed'),
    };
  }
}

export async function signInWithEmailPassword(
  email: string,
  pass: string
): Promise<{ user: UserProfile | null; error: Error | null }> {
  if (!auth) {
    return { user: null, error: new Error('Firebase auth is not configured in .env.') };
  }
  try {
    const result = await signInWithEmailAndPassword(auth, email.trim(), pass);
    safeStorage.removeItem(DEMO_SESSION_KEY);
    const profile = toUserProfile(result.user);
    await hydrateLocalFromFirestore(profile.id);
    return { user: profile, error: null };
  } catch (err) {
    return {
      user: null,
      error: err instanceof Error ? err : new Error('Email sign-in failed'),
    };
  }
}

export async function signUpWithEmailPassword(
  email: string,
  pass: string,
  name?: string
): Promise<{ user: UserProfile | null; error: Error | null }> {
  if (!auth) {
    return { user: null, error: new Error('Firebase auth is not configured in .env.') };
  }
  try {
    const result = await createUserWithEmailAndPassword(auth, email.trim(), pass);
    if (name?.trim()) {
      await updateProfile(result.user, { displayName: name.trim() });
    }
    safeStorage.removeItem(DEMO_SESSION_KEY);
    const profile = toUserProfile(result.user);
    if (name?.trim()) profile.name = name.trim();
    await saveUserData(profile.id, {
      displayName: profile.name,
      email: profile.email,
    });
    return { user: profile, error: null };
  } catch (err) {
    return {
      user: null,
      error: err instanceof Error ? err : new Error('Sign-up failed'),
    };
  }
}

export async function resetUserPassword(email: string): Promise<{ error: Error | null }> {
  if (!auth) {
    return { error: new Error('Firebase auth is not configured in .env.') };
  }
  try {
    await sendPasswordResetEmail(auth, email.trim());
    return { error: null };
  } catch (err) {
    return { error: err instanceof Error ? err : new Error('Password reset failed') };
  }
}

export function startDemoModeSession(): UserProfile {
  safeStorage.setItem(DEMO_SESSION_KEY, '1');
  return {
    id: DEMO_USER_ID,
    email: '',
    name: 'Demo Runner',
    is_demo: true,
    weekly_target_miles: 30,
    longest_run_miles: 10,
    created_at: new Date().toISOString(),
  };
}

export async function signOutUser(): Promise<void> {
  safeStorage.removeItem(DEMO_SESSION_KEY);
  if (auth) {
    try {
      await fbSignOut(auth);
    } catch {}
  }
}

export function getUserStorageKey(userId: string, dataKey: string): string {
  return `racekit_user_${userId}_${dataKey}`;
}

export function loadUserWorkouts(
  userId: string,
  focus: TrainingFocusId
): Record<string, DailyWorkout> {
  try {
    const raw = safeStorage.getItem(getUserStorageKey(userId, `workouts_${focus}`));
    return raw ? (JSON.parse(raw) as Record<string, DailyWorkout>) : {};
  } catch {
    return {};
  }
}

export function saveUserWorkouts(
  userId: string,
  focus: TrainingFocusId,
  workouts: Record<string, DailyWorkout>
): void {
  try {
    safeStorage.setItem(getUserStorageKey(userId, `workouts_${focus}`), JSON.stringify(workouts));
  } catch {}
  void saveUserData(userId, { workouts: { [focus]: workouts } });
}

export function loadUserTargetRace(
  userId: string
): { name: string; dist: string; day: string } | null {
  try {
    const raw = safeStorage.getItem(getUserStorageKey(userId, 'target_race'));
    return raw ? (JSON.parse(raw) as { name: string; dist: string; day: string }) : null;
  } catch {
    return null;
  }
}

export function saveUserTargetRace(
  userId: string,
  race: { name: string; dist: string; day: string } | null
): void {
  try {
    const key = getUserStorageKey(userId, 'target_race');
    if (race) {
      safeStorage.setItem(key, JSON.stringify(race));
    } else {
      safeStorage.removeItem(key);
    }
  } catch {}
  void saveUserData(userId, { target_race: race });
}

export function loadUserPRs(userId: string): Effort[] | null {
  try {
    const raw = safeStorage.getItem(getUserStorageKey(userId, 'prs'));
    return raw ? (JSON.parse(raw) as Effort[]) : null;
  } catch {
    return null;
  }
}

export function saveUserPRs(userId: string, prs: Effort[]): void {
  try {
    safeStorage.setItem(getUserStorageKey(userId, 'prs'), JSON.stringify(prs));
  } catch {}
  void saveUserData(userId, { prs });
}

export function loadUserTelemetry(
  userId: string
): { health: HealthSnapshot | null; activities: WatchActivity[] } | null {
  try {
    const raw = safeStorage.getItem(getUserStorageKey(userId, 'telemetry'));
    return raw
      ? (JSON.parse(raw) as { health: HealthSnapshot | null; activities: WatchActivity[] })
      : null;
  } catch {
    return null;
  }
}

export function saveUserTelemetry(
  userId: string,
  telemetry: { health: HealthSnapshot | null; activities: WatchActivity[] }
): void {
  try {
    safeStorage.setItem(getUserStorageKey(userId, 'telemetry'), JSON.stringify(telemetry));
  } catch {}
}

export function loadUserGarminSealedKey(userId: string): string | null {
  try {
    const raw = safeStorage.getItem(getUserStorageKey(userId, 'garmin_sealed_key'));
    return raw && raw.trim() ? raw.trim() : null;
  } catch {
    return null;
  }
}

export async function saveUserGarminSealedKey(
  userId: string,
  sealedKey: string | null
): Promise<void> {
  try {
    const key = getUserStorageKey(userId, 'garmin_sealed_key');
    if (sealedKey) {
      safeStorage.setItem(key, sealedKey);
    } else {
      safeStorage.removeItem(key);
    }
  } catch {}
  await saveUserData(userId, { garmin_sealed_key: sealedKey });
}

// Legacy no-op stub so existing Garmin request headers stay clean without Supabase
export async function getSupabaseAccessToken(): Promise<string | null> {
  return null;
}
