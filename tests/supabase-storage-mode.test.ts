import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import {
  getRepository,
  getStorageMode,
  InMemoryRepository,
  PostgresRepository,
  SupabaseRepository,
} from '@/lib/db';
import { AppError } from '@/lib/http/response';

describe('STORAGE_MODE=supabase & postgres Fail-Fast & Repository Resolution', () => {
  const originalStorageMode = process.env.STORAGE_MODE;
  const originalDataStoreMode = process.env.DATA_STORE_MODE;
  const originalDatabaseUrl = process.env.DATABASE_URL;
  const originalSupabaseUrl = process.env.NEXT_PUBLIC_SUPABASE_URL;
  const originalServiceRoleKey = process.env.SUPABASE_SERVICE_ROLE_KEY;

  beforeEach(() => {
    globalThis.__bookmateSupabaseRepo = undefined;
    globalThis.__bookmatePostgresRepo = undefined;
  });

  afterEach(() => {
    globalThis.__bookmateSupabaseRepo = undefined;
    globalThis.__bookmatePostgresRepo = undefined;
    if (originalStorageMode === undefined) {
      delete process.env.STORAGE_MODE;
    } else {
      process.env.STORAGE_MODE = originalStorageMode;
    }
    if (originalDataStoreMode === undefined) {
      delete process.env.DATA_STORE_MODE;
    } else {
      process.env.DATA_STORE_MODE = originalDataStoreMode;
    }
    if (originalDatabaseUrl === undefined) {
      delete process.env.DATABASE_URL;
    } else {
      process.env.DATABASE_URL = originalDatabaseUrl;
    }
    if (originalSupabaseUrl === undefined) {
      delete process.env.NEXT_PUBLIC_SUPABASE_URL;
    } else {
      process.env.NEXT_PUBLIC_SUPABASE_URL = originalSupabaseUrl;
    }
    if (originalServiceRoleKey === undefined) {
      delete process.env.SUPABASE_SERVICE_ROLE_KEY;
    } else {
      process.env.SUPABASE_SERVICE_ROLE_KEY = originalServiceRoleKey;
    }
  });

  it('fails fast with 500 AppError when STORAGE_MODE=supabase lacks URL or service role key', () => {
    process.env.STORAGE_MODE = 'supabase';
    delete process.env.NEXT_PUBLIC_SUPABASE_URL;
    delete process.env.SUPABASE_SERVICE_ROLE_KEY;

    expect(getStorageMode()).toBe('supabase');
    expect(() => getRepository()).toThrow(AppError);

    // Only URL set, missing service role key -> still fails fast
    process.env.NEXT_PUBLIC_SUPABASE_URL = 'https://example-project.supabase.co';
    expect(() => getRepository()).toThrow(AppError);

    // Only service role key set, missing URL -> still fails fast
    delete process.env.NEXT_PUBLIC_SUPABASE_URL;
    process.env.SUPABASE_SERVICE_ROLE_KEY = 'test-service-role-key-placeholder';
    expect(() => getRepository()).toThrow(AppError);
  });

  it('returns cached SupabaseRepository singleton when credentials are configured, without affecting memory mode isolation', () => {
    process.env.STORAGE_MODE = 'supabase';
    process.env.NEXT_PUBLIC_SUPABASE_URL = 'https://example-project.supabase.co';
    process.env.SUPABASE_SERVICE_ROLE_KEY = 'test-service-role-key-placeholder';

    const repo1 = getRepository();
    const repo2 = getRepository();
    expect(repo1).toBeInstanceOf(SupabaseRepository);
    expect(repo1).toBe(repo2);

    // Switching back to memory mode cleanly returns InMemoryRepository
    process.env.STORAGE_MODE = 'memory';
    const memRepo = getRepository();
    expect(memRepo).toBeInstanceOf(InMemoryRepository);
  });

  it('fails fast when STORAGE_MODE=postgres lacks DATABASE_URL, returns cached PostgresRepository when set, and auto-detects postgres from DATABASE_URL', () => {
    // 1. Explicit postgres mode without DATABASE_URL -> Fail-Fast
    process.env.STORAGE_MODE = 'postgres';
    delete process.env.DATABASE_URL;
    expect(getStorageMode()).toBe('postgres');
    expect(() => getRepository()).toThrow(AppError);

    // 2. Explicit postgres mode with DATABASE_URL -> cached PostgresRepository singleton
    process.env.DATABASE_URL =
      'postgresql://postgres:testpass@localhost:5432/bookmate_test';
    const pgRepo1 = getRepository();
    const pgRepo2 = getRepository();
    expect(pgRepo1).toBeInstanceOf(PostgresRepository);
    expect(pgRepo1).toBe(pgRepo2);

    // 3. Unset STORAGE_MODE + DATA_STORE_MODE with DATABASE_URL present -> auto-detects 'postgres'
    delete process.env.STORAGE_MODE;
    delete process.env.DATA_STORE_MODE;
    expect(getStorageMode()).toBe('postgres');
    expect(getRepository()).toBeInstanceOf(PostgresRepository);
  });
});
