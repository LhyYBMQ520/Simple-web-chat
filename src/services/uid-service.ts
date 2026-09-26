import { UID_LIFETIME } from '../config/constants.js';

export interface UIDRecord {
  createdAt: number;
  expiresAt: number;
}

export type UIDStatus = 'valid' | 'about_to_expire' | 'expired';

export interface UIDRegisterResult {
  valid: boolean;
  ttl: number;
  status: UIDStatus;
}

export interface UIDService {
  registerUID(uid: string): UIDRegisterResult;
  isUIDExpired(uid: string): boolean;
  getUIDInfo(uid: string): UIDRecord | null;
  listUIDs(): { uid: string; createdAt: number; expiresAt: number }[];
  forceExpireUID(uid: string): boolean;
  cleanupExpiredUIDs(deleteAllSessionDBsForUID?: (uid: string) => void): void;
}

export function createUIDService(): UIDService {
  const uids = new Map<string, UIDRecord>();
  // 被管理员强制过期的 UID 封锁名单：
  // 防止被踢客户端重连时将同一 UID 当作"新 UID"重新注册而获得新的 24 小时
  const blockedUIDs = new Set<string>();

  function registerUID(uid: string): UIDRegisterResult {
    const now = Date.now();

    if (blockedUIDs.has(uid)) {
      return { valid: false, ttl: 0, status: 'expired' };
    }

    if (!uids.has(uid)) {
      uids.set(uid, {
        createdAt: now,
        expiresAt: now + UID_LIFETIME
      });
    }

    const uidData = uids.get(uid)!;
    const ttl = uidData.expiresAt - now;

    if (ttl <= 0) {
      return { valid: false, ttl: 0, status: 'expired' };
    }

    if (ttl < 5 * 60 * 1000) {
      return { valid: true, ttl, status: 'about_to_expire' };
    }

    return { valid: true, ttl, status: 'valid' };
  }

  function isUIDExpired(uid: string): boolean {
    if (uid.startsWith('p_')) return false;
    if (!uids.has(uid)) return true;
    return uids.get(uid)!.expiresAt < Date.now();
  }

  function getUIDInfo(uid: string): UIDRecord | null {
    return uids.get(uid) || null;
  }

  function listUIDs(): { uid: string; createdAt: number; expiresAt: number }[] {
    return Array.from(uids.entries()).map(([uid, data]) => ({
      uid,
      createdAt: data.createdAt,
      expiresAt: data.expiresAt
    }));
  }

  function forceExpireUID(uid: string): boolean {
    if (uid.startsWith('p_')) return false;
    const removed = uids.delete(uid);
    if (removed) {
      // 加入封锁名单，防止被踢客户端自动重连时重新注册同一个 UID
      blockedUIDs.add(uid);
    }
    return removed;
  }

  function cleanupExpiredUIDs(deleteAllSessionDBsForUID?: (uid: string) => void): void {
    const now = Date.now();
    const expiredUIDs = Array.from(uids.entries())
      .filter(([, data]) => data.expiresAt < now)
      .map(([uid]) => uid);

    expiredUIDs.forEach(uid => {
      deleteAllSessionDBsForUID?.(uid);
      uids.delete(uid);
      // 自然过期后同样禁止以此 UID 重新注册获得新的 24 小时；
      // 前端检测到过期会生成新 UID，不影响正常使用
      blockedUIDs.add(uid);
    });

    if (expiredUIDs.length > 0) {
      console.log('[清理] 删除过期 UID:', expiredUIDs);
    }
  }

  return {
    registerUID,
    isUIDExpired,
    getUIDInfo,
    listUIDs,
    forceExpireUID,
    cleanupExpiredUIDs
  };
}
