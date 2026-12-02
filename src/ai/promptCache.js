/**
 * promptCache.js — In-Memory + Disk-Persisted LLM Response Cache
 * ────────────────────────────────────────────────────────────────
 * Caches AI/LLM responses keyed by SHA-256 hash of the prompt string.
 * Avoids redundant LLM calls within a single test run, and optionally
 * persists the cache to disk between runs.
 *
 * Requirements: 10.1, 10.2, 10.5
 */

'use strict';

const crypto = require('crypto');
const fs = require('fs');
const path = require('path');
const { warn } = require('../utils/logger');

/**
 * Compute SHA-256 hash of a prompt string for use as cache key.
 * @param {string} prompt - The full prompt string
 * @returns {string} Hex-encoded SHA-256 hash
 */
function hashPrompt(prompt) {
  return crypto.createHash('sha256').update(prompt, 'utf8').digest('hex');
}

/**
 * Create a PromptCache instance.
 * @param {object} [config] - AI config section (expects `ai.cache` and `ai.cachePath`)
 * @returns {{ get: function, set: function, persist: function, load: function, hits: number, misses: number, hashPrompt: function }}
 */
function createPromptCache(config) {
  const aiConfig = config?.ai || config || {};
  const persistEnabled = aiConfig.cache !== false;
  const defaultCachePath = aiConfig.cachePath || null;

  /** @type {Map<string, *>} */
  const store = new Map();

  let hits = 0;
  let misses = 0;

  /**
   * Retrieve a cached response by prompt hash.
   * In-memory caching always works regardless of config.ai.cache setting.
   * @param {string} promptHash - SHA-256 hash of the prompt (or raw prompt string)
   * @returns {*} Cached response or null if not found
   */
  function get(promptHash) {
    if (store.has(promptHash)) {
      hits++;
      return store.get(promptHash);
    }

    misses++;
    return null;
  }

  /**
   * Store a response in the cache keyed by prompt hash.
   * In-memory caching always works regardless of config.ai.cache setting.
   * @param {string} promptHash - SHA-256 hash of the prompt (or raw prompt string)
   * @param {*} response - The LLM response to cache
   */
  function set(promptHash, response) {
    store.set(promptHash, response);
  }

  /**
   * Persist the cache to disk as JSON.
   * No-op when `ai.cache` is false (Requirement 10.5).
   * @param {string} [filePath] - Path to write the cache file. Falls back to config's cachePath.
   */
  function persist(filePath) {
    if (!persistEnabled) return; // disk persistence disabled

    const targetPath = filePath || defaultCachePath;
    if (!targetPath) return;

    try {
      const dir = path.dirname(targetPath);
      if (!fs.existsSync(dir)) {
        fs.mkdirSync(dir, { recursive: true });
      }

      const data = {};
      for (const [key, value] of store.entries()) {
        data[key] = value;
      }

      fs.writeFileSync(targetPath, JSON.stringify(data, null, 2), 'utf8');
    } catch (err) {
      // Cache persistence errors are non-fatal — log and continue
      // (Error handling per design: "Cache read/write error → log warning, continue with in-memory cache only")
      warn(`[PromptCache] Failed to persist cache to ${targetPath}: ${err.message}`);
    }
  }

  /**
   * Load cache from disk.
   * @param {string} [filePath] - Path to read the cache file. Falls back to config's cachePath.
   */
  function load(filePath) {
    const targetPath = filePath || defaultCachePath;
    if (!targetPath) return;

    try {
      if (!fs.existsSync(targetPath)) return;

      const raw = fs.readFileSync(targetPath, 'utf8');
      const data = JSON.parse(raw);

      if (data && typeof data === 'object' && !Array.isArray(data)) {
        for (const [key, value] of Object.entries(data)) {
          store.set(key, value);
        }
      }
    } catch (err) {
      // Cache load errors are non-fatal
      warn(`[PromptCache] Failed to load cache from ${targetPath}: ${err.message}`);
    }
  }

  // Return the cache interface with hits/misses as getters for live counts
  const cache = {
    get,
    set,
    persist,
    load,
    hashPrompt
  };

  Object.defineProperty(cache, 'hits', {
    get: () => hits,
    enumerable: true
  });

  Object.defineProperty(cache, 'misses', {
    get: () => misses,
    enumerable: true
  });

  return cache;
}

module.exports = { createPromptCache, hashPrompt };
