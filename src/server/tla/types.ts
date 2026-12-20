import type { CacheOptions } from '../types.js'

/** Configures one `scanTLA` call. */
export interface TLAScanOptions {
	/**
	 * Configures the cache that skips a repeated zero-finding scan. Each defined key replaces the
	 * matching `TLA_CACHE_OPTIONS` key, except `tools` and `variables`, which extend it.
	 */
	readonly cache?: Partial<CacheOptions>
}
