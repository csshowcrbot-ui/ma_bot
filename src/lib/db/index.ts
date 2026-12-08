import { AppError } from '@/lib/http/response';
import {
  InMemoryRepository,
  type BookMateRepository,
} from '@/lib/db/repository';
import { PostgresRepository } from '@/lib/db/postgres-repository';
import { SupabaseRepository } from '@/lib/db/supabase-repository';

export * from '@/lib/db/repository';
export {
  PostgresRepository,
  type PostgresAuthUserRecord,
} from '@/lib/db/postgres-repository';
export { SupabaseRepository } from '@/lib/db/supabase-repository';

export type StorageMode = 'memory' | 'postgres' | 'supabase';

declare global {
  // eslint-disable-next-line no-var
  var __bookmateMemoryRepo: InMemoryRepository | undefined;
  // eslint-disable-next-line no-var
  var __bookmatePostgresRepo: PostgresRepository | undefined;
  // eslint-disable-next-line no-var
  var __bookmateSupabaseRepo: SupabaseRepository | undefined;
}

export function getStorageMode(): StorageMode {
  const configured = (
    process.env.STORAGE_MODE ??
    process.env.DATA_STORE_MODE ??
    ''
  )
    .trim()
    .toLowerCase();

  if (configured.length > 0) {
    if (
      configured === 'memory' ||
      configured === 'postgres' ||
      configured === 'supabase'
    ) {
      return configured;
    }
    throw new AppError(
      'INTERNAL_SERVER_ERROR',
      500,
      `不支援的 STORAGE_MODE 設定：${configured}`,
    );
  }

  // Auto-detect Railway / standalone PostgreSQL when DATABASE_URL is provided
  if (process.env.DATABASE_URL && process.env.DATABASE_URL.trim().length > 0) {
    return 'postgres';
  }

  return process.env.NODE_ENV === 'production' ? 'supabase' : 'memory';
}

/**
 * Retrieve the singleton PostgresRepository (used by standalone PostgreSQL auth routes).
 * Fail-fast if DATABASE_URL is missing.
 */
export function getPostgresRepository(): PostgresRepository {
  const databaseUrl = process.env.DATABASE_URL?.trim();
  if (!databaseUrl) {
    throw new AppError(
      'INTERNAL_SERVER_ERROR',
      500,
      '缺少 PostgreSQL 連線環境變數（DATABASE_URL），啟動中止。',
    );
  }
  if (!globalThis.__bookmatePostgresRepo) {
    globalThis.__bookmatePostgresRepo = new PostgresRepository(databaseUrl);
  }
  return globalThis.__bookmatePostgresRepo;
}

/**
 * Resolve active BookMateRepository instance (ADR-005).
 * Fail-fast when Postgres or Supabase mode is configured without required credentials.
 */
export function getRepository(): BookMateRepository {
  const mode = getStorageMode();

  if (mode === 'postgres') {
    return getPostgresRepository();
  }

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
    if (!globalThis.__bookmateSupabaseRepo) {
      globalThis.__bookmateSupabaseRepo = new SupabaseRepository(
        url,
        serviceRoleKey,
      );
    }
    return globalThis.__bookmateSupabaseRepo;
  }

  if (
    process.env.NODE_ENV === 'production' &&
    process.env.ALLOW_IN_MEMORY_STORE_IN_PROD !== 'true'
  ) {
    throw new AppError(
      'INTERNAL_SERVER_ERROR',
      500,
      '生產環境禁止靜默使用 In-Memory 儲存模式（須設定 PostgreSQL/Supabase 或明確啟用 ALLOW_IN_MEMORY_STORE_IN_PROD）。',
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
