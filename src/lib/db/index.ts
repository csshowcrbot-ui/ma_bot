import { AppError } from '@/lib/http/response';
import {
  InMemoryRepository,
  type BookMateRepository,
} from '@/lib/db/repository';

export * from '@/lib/db/repository';

export type StorageMode = 'memory' | 'supabase';

declare global {
  // eslint-disable-next-line no-var
  var __bookmateMemoryRepo: InMemoryRepository | undefined;
}

export function getStorageMode(): StorageMode {
  const raw = (
    process.env.STORAGE_MODE ??
    process.env.DATA_STORE_MODE ??
    (process.env.NODE_ENV === 'production' ? 'supabase' : 'memory')
  )
    .trim()
    .toLowerCase();

  if (raw === 'supabase') {
    return 'supabase';
  }
  if (raw === 'memory') {
    return 'memory';
  }
  throw new AppError(
    'INTERNAL_SERVER_ERROR',
    500,
    `不支援的 STORAGE_MODE 設定：${raw}`,
  );
}

/**
 * Resolve active BookMateRepository instance (ADR-005).
 * Fail-fast in production when Supabase mode is configured without required credentials.
 */
export function getRepository(): BookMateRepository {
  const mode = getStorageMode();

  if (mode === 'supabase') {
    const url = process.env.NEXT_PUBLIC_SUPABASE_URL;
    const serviceRoleKey = process.env.SUPABASE_SERVICE_ROLE_KEY;
    if (!url || !serviceRoleKey) {
      throw new AppError(
        'INTERNAL_SERVER_ERROR',
        500,
        '缺少 Supabase 連線環境變數（NEXT_PUBLIC_SUPABASE_URL / SUPABASE_SERVICE_ROLE_KEY），啟動中止。',
      );
    }
    throw new AppError(
      'INTERNAL_SERVER_ERROR',
      500,
      'SupabaseRepository 尚未在此環境啟用，請確認資料庫連線與遷移狀態。',
    );
  }

  if (
    process.env.NODE_ENV === 'production' &&
    process.env.ALLOW_IN_MEMORY_STORE_IN_PROD !== 'true'
  ) {
    throw new AppError(
      'INTERNAL_SERVER_ERROR',
      500,
      '生產環境禁止靜默使用 In-Memory 儲存模式（須設定 Supabase 或明確啟用 ALLOW_IN_MEMORY_STORE_IN_PROD）。',
    );
  }

  if (!globalThis.__bookmateMemoryRepo) {
    globalThis.__bookmateMemoryRepo = new InMemoryRepository({
      seedDemoData: true,
    });
  }
  return globalThis.__bookmateMemoryRepo;
}

/**
 * Reset the In-Memory repository singleton (for isolated unit/integration tests).
 */
export function resetMemoryRepository(options?: {
  readonly seedDemoData?: boolean;
}): InMemoryRepository {
  globalThis.__bookmateMemoryRepo = new InMemoryRepository({
    seedDemoData: options?.seedDemoData ?? true,
  });
  return globalThis.__bookmateMemoryRepo;
}
