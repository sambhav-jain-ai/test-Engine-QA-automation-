/**
 * Unit tests for PromptCache module
 * Tests: in-memory caching, hits/misses tracking, disk persistence, SHA-256 hashing
 *
 * Validates: Requirements 10.1, 10.2, 10.5
 */

'use strict';

const path = require('path');
const fs = require('fs');
const { createPromptCache, hashPrompt } = require('./promptCache');

const TEST_CACHE_DIR = path.join(__dirname, '../../configs/tmp/test-cache');
const TEST_CACHE_PATH = path.join(TEST_CACHE_DIR, 'test-prompt-cache.json');

describe('promptCache', () => {
  afterEach(() => {
    // Clean up test cache files
    try {
      if (fs.existsSync(TEST_CACHE_PATH)) fs.unlinkSync(TEST_CACHE_PATH);
      if (fs.existsSync(TEST_CACHE_DIR)) fs.rmdirSync(TEST_CACHE_DIR, { recursive: true });
    } catch {}
  });

  describe('hashPrompt', () => {
    it('returns a 64-char hex SHA-256 hash', () => {
      const hash = hashPrompt('hello world');
      expect(hash).toHaveLength(64);
      expect(hash).toMatch(/^[0-9a-f]{64}$/);
    });

    it('produces deterministic hashes for the same input', () => {
      const h1 = hashPrompt('test prompt for caching');
      const h2 = hashPrompt('test prompt for caching');
      expect(h1).toBe(h2);
    });

    it('produces different hashes for different inputs', () => {
      const h1 = hashPrompt('prompt A');
      const h2 = hashPrompt('prompt B');
      expect(h1).not.toBe(h2);
    });
  });

  describe('createPromptCache - in-memory operations', () => {
    let cache;

    beforeEach(() => {
      cache = createPromptCache({ cache: true });
    });

    it('returns null for unknown keys', () => {
      const result = cache.get('nonexistent-hash');
      expect(result).toBeNull();
    });

    it('stores and retrieves values', () => {
      const hash = hashPrompt('my prompt');
      const response = { text: 'AI response', tokens: 42 };

      cache.set(hash, response);
      const retrieved = cache.get(hash);

      expect(retrieved).toEqual(response);
    });

    it('tracks hits correctly', () => {
      const hash = hashPrompt('cached prompt');
      cache.set(hash, 'response');

      expect(cache.hits).toBe(0);
      cache.get(hash);
      expect(cache.hits).toBe(1);
      cache.get(hash);
      expect(cache.hits).toBe(2);
    });

    it('tracks misses correctly', () => {
      expect(cache.misses).toBe(0);
      cache.get('unknown');
      expect(cache.misses).toBe(1);
      cache.get('also-unknown');
      expect(cache.misses).toBe(2);
    });

    it('handles various response types (strings, objects, arrays, numbers)', () => {
      cache.set('str-key', 'string response');
      cache.set('obj-key', { nested: { data: true } });
      cache.set('arr-key', [1, 2, 3]);
      cache.set('num-key', 42);

      expect(cache.get('str-key')).toBe('string response');
      expect(cache.get('obj-key')).toEqual({ nested: { data: true } });
      expect(cache.get('arr-key')).toEqual([1, 2, 3]);
      expect(cache.get('num-key')).toBe(42);
    });

    it('overwrites existing entries with set()', () => {
      const hash = hashPrompt('overwrite test');
      cache.set(hash, 'first');
      cache.set(hash, 'second');

      expect(cache.get(hash)).toBe('second');
    });
  });

  describe('createPromptCache - cache disabled (ai.cache=false)', () => {
    it('still caches in-memory when cache is disabled', () => {
      const cache = createPromptCache({ cache: false });
      const hash = hashPrompt('test');

      cache.set(hash, 'value');
      const result = cache.get(hash);

      expect(result).toBe('value');
    });

    it('tracks hits/misses in-memory when cache is disabled', () => {
      const cache = createPromptCache({ cache: false });
      cache.set('key', 'value');
      cache.get('key');
      cache.get('unknown');

      expect(cache.hits).toBe(1);
      expect(cache.misses).toBe(1);
    });

    it('persist() is a no-op when cache is disabled', () => {
      const cache = createPromptCache({ cache: false, cachePath: TEST_CACHE_PATH });
      cache.set('key', 'value');
      cache.persist(TEST_CACHE_PATH);

      expect(fs.existsSync(TEST_CACHE_PATH)).toBe(false);
    });
  });

  describe('createPromptCache - disk persistence', () => {
    it('persists cache to disk and loads it back', () => {
      const cache1 = createPromptCache({ cache: true });
      const hash = hashPrompt('persistent prompt');

      cache1.set(hash, { text: 'cached response' });
      cache1.persist(TEST_CACHE_PATH);

      expect(fs.existsSync(TEST_CACHE_PATH)).toBe(true);

      // Create a new cache and load from disk
      const cache2 = createPromptCache({ cache: true });
      cache2.load(TEST_CACHE_PATH);

      expect(cache2.get(hash)).toEqual({ text: 'cached response' });
    });

    it('persist creates parent directories if they do not exist', () => {
      const deepPath = path.join(TEST_CACHE_DIR, 'deep', 'nested', 'cache.json');
      const cache = createPromptCache({ cache: true });
      cache.set('key', 'value');
      cache.persist(deepPath);

      expect(fs.existsSync(deepPath)).toBe(true);

      // Clean up
      fs.rmSync(path.join(TEST_CACHE_DIR, 'deep'), { recursive: true });
    });

    it('uses config cachePath as default for persist/load', () => {
      const cache1 = createPromptCache({ cache: true, cachePath: TEST_CACHE_PATH });
      cache1.set('config-key', 'config-value');
      cache1.persist(); // No filePath arg — uses config default

      const cache2 = createPromptCache({ cache: true, cachePath: TEST_CACHE_PATH });
      cache2.load(); // No filePath arg — uses config default

      expect(cache2.get('config-key')).toBe('config-value');
    });

    it('handles load from non-existent file gracefully', () => {
      const cache = createPromptCache({ cache: true });
      // Should not throw
      cache.load('/nonexistent/path/cache.json');
      expect(cache.hits).toBe(0);
      expect(cache.misses).toBe(0);
    });

    it('handles persist with no path and no config path gracefully', () => {
      const cache = createPromptCache({ cache: true });
      cache.set('k', 'v');
      // Should not throw
      cache.persist();
    });

    it('handles corrupted cache file gracefully on load', () => {
      // Write invalid JSON
      if (!fs.existsSync(TEST_CACHE_DIR)) fs.mkdirSync(TEST_CACHE_DIR, { recursive: true });
      fs.writeFileSync(TEST_CACHE_PATH, 'not valid json{{{', 'utf8');

      const cache = createPromptCache({ cache: true });
      // Should not throw
      cache.load(TEST_CACHE_PATH);
      expect(cache.get('anything')).toBeNull();
    });
  });

  describe('createPromptCache - config handling', () => {
    it('accepts config with nested ai section', () => {
      const cache = createPromptCache({ ai: { cache: true, cachePath: TEST_CACHE_PATH } });
      cache.set('nested-key', 'nested-value');
      expect(cache.get('nested-key')).toBe('nested-value');
    });

    it('defaults to cache enabled when no config provided', () => {
      const cache = createPromptCache();
      const hash = hashPrompt('no config');
      cache.set(hash, 'works');
      expect(cache.get(hash)).toBe('works');
    });

    it('exposes hashPrompt as a utility on the cache instance', () => {
      const cache = createPromptCache({ cache: true });
      expect(typeof cache.hashPrompt).toBe('function');
      expect(cache.hashPrompt('test')).toBe(hashPrompt('test'));
    });
  });
});
