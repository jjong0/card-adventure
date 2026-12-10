// src/store/cloud.ts
// 클라우드 저장 (Firebase: 구글 로그인 + Firestore). 브라우저 저장(saveRepository)이 기본이고, 로그인하면 같은 세이브를 올려 둔다.
// - 문서: users/{uid}/slots/{슬롯 번호} = { data: 세이브 JSON 문자열, updatedAt }
// - 동기화: 슬롯마다 브라우저와 클라우드 중 updatedAt이 늦은 쪽을 남긴다 (syncSlots).
//   로그인하지 않은 채 브라우저에서 지운 슬롯은 지운 시각보다 오래된 클라우드 사본을 지운다 (되살아나지 않게)
// - 설정값(VITE_FIREBASE_*)이 없으면 cloudEnabled가 false이고 아무것도 하지 않는다
// Firebase 라이브러리는 처음 쓸 때 동적 import로 불러온다 (별도 파일로 나뉘어 첫 화면을 그린 뒤에 받는다).
import type { User } from 'firebase/auth';
import { parseSave, SLOT_COUNT, syncDecision } from '../core/save';
import type { SaveData } from '../core/types';
import { clearDeleted, deletedAt, deleteSlot, readSlot, writeSlot } from './saveRepository';

const config = {
  apiKey: import.meta.env.VITE_FIREBASE_API_KEY as string | undefined,
  authDomain: import.meta.env.VITE_FIREBASE_AUTH_DOMAIN as string | undefined,
  projectId: import.meta.env.VITE_FIREBASE_PROJECT_ID as string | undefined,
  appId: import.meta.env.VITE_FIREBASE_APP_ID as string | undefined,
};

/** 설정값이 있어서 클라우드 저장을 쓸 수 있는지 */
export const cloudEnabled = !!(config.apiKey && config.authDomain && config.projectId && config.appId);

export interface CloudUser {
  uid: string;
  name: string;
}

type Sdk = Awaited<ReturnType<typeof load>>;
let sdk: Promise<Sdk> | null = null;

async function load() {
  const [{ initializeApp }, auth, store] = await Promise.all([import('firebase/app'), import('firebase/auth'), import('firebase/firestore')]);
  const app = initializeApp(config);
  return { auth, store, authApi: auth.getAuth(app), db: store.getFirestore(app) };
}

function firebase(): Promise<Sdk> {
  sdk ??= load();
  return sdk;
}

const toUser = (u: User | null): CloudUser | null => (u ? { uid: u.uid, name: u.displayName ?? u.email ?? '구글 계정' } : null);

let current: CloudUser | null = null;

/** 로그인 상태가 바뀔 때마다 cb (처음 한 번은 지금 상태). 해제 함수를 돌려준다 */
export function watchUser(cb: (u: CloudUser | null) => void): () => void {
  if (!cloudEnabled) return () => {};
  let stop = () => {};
  let alive = true;
  firebase().then(({ auth, authApi }) => {
    if (!alive) return;
    stop = auth.onAuthStateChanged(authApi, (u) => {
      current = toUser(u);
      cb(current);
    });
  });
  return () => {
    alive = false;
    stop();
  };
}

/** 구글 로그인. 팝업이 막히면(일부 모바일 브라우저) 페이지 이동 방식으로 */
export async function signIn(): Promise<void> {
  const { auth, authApi } = await firebase();
  const provider = new auth.GoogleAuthProvider();
  try {
    await auth.signInWithPopup(authApi, provider);
  } catch (e) {
    const code = (e as { code?: string }).code;
    if (code === 'auth/popup-blocked' || code === 'auth/operation-not-supported-in-this-environment') await auth.signInWithRedirect(authApi, provider);
    else if (code !== 'auth/popup-closed-by-user' && code !== 'auth/cancelled-popup-request') throw e;
  }
}

export async function signOut(): Promise<void> {
  const { auth, authApi } = await firebase();
  await auth.signOut(authApi);
}

const slotDoc = (s: Sdk, uid: string, slot: number) => s.store.doc(s.db, 'users', uid, 'slots', String(slot));

/** 세이브 하나를 올린다. 로그인하지 않았으면 아무것도 하지 않는다 */
export async function pushSlot(slot: number, save: SaveData): Promise<void> {
  if (!cloudEnabled || !current) return;
  const s = await firebase();
  await s.store.setDoc(slotDoc(s, current.uid, slot), { data: JSON.stringify(save), updatedAt: save.updatedAt });
}

export async function deleteCloudSlot(slot: number): Promise<void> {
  if (!cloudEnabled || !current) return;
  const s = await firebase();
  await s.store.deleteDoc(slotDoc(s, current.uid, slot));
}

/** 클라우드에 있는 세이브 (없거나 깨졌으면 null) */
async function pullSlot(s: Sdk, uid: string, slot: number): Promise<SaveData | null> {
  const snap = await s.store.getDoc(slotDoc(s, uid, slot));
  const data = snap.exists() ? (snap.data().data as unknown) : null;
  if (typeof data !== 'string') return null;
  const save = parseSave(data);
  return typeof save === 'string' ? null : save;
}

export interface SyncResult {
  /** 클라우드 쪽이 더 최근이라 브라우저로 받아 온 슬롯 */
  downloaded: number[];
  /** 브라우저 쪽이 더 최근이라 클라우드에 올린 슬롯 */
  uploaded: number[];
}

/** 슬롯마다 브라우저와 클라우드 중 더 최근에 저장한 쪽으로 맞춘다 */
export async function syncSlots(): Promise<SyncResult> {
  const result: SyncResult = { downloaded: [], uploaded: [] };
  if (!cloudEnabled || !current) return result;
  const s = await firebase();
  const uid = current.uid;
  for (let slot = 1; slot <= SLOT_COUNT; slot++) {
    const local = readSlot(slot);
    const localSave = local.kind === 'save' ? local.save : null;
    const remote = await pullSlot(s, uid, slot);
    const decision = syncDecision(localSave, remote, deletedAt(slot));
    if (decision === 'delete-remote') {
      await deleteCloudSlot(slot);
      clearDeleted(slot);
    } else if (decision === 'download' && remote) {
      if (writeSlot(slot, remote)) result.downloaded.push(slot);
    } else if (decision === 'upload' && localSave) {
      await pushSlot(slot, localSave);
      result.uploaded.push(slot);
    }
  }
  return result;
}

/** 브라우저와 클라우드에서 모두 지운다. 클라우드를 지우지 못하면(로그아웃·오프라인) 삭제 기록이 남아 다음 동기화 때 지운다 */
export async function deleteEverywhere(slot: number): Promise<void> {
  deleteSlot(slot);
  if (!current) return;
  try {
    await deleteCloudSlot(slot);
    clearDeleted(slot);
  } catch {
    // 삭제 기록이 남아 있으니 다음 동기화 때 다시 지운다
  }
}
