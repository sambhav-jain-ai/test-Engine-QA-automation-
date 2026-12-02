/**
 * Unit tests for configLoader.js — AI configuration section
 *
 * Validates: Requirements 1.5, 1.6, 11.1
 * - AI config section is loaded and validated
 * - Defaults are applied for missing fields
 * - Validation failures disable AI gracefully
 * - Backwards compatibility when ai section is absent
 */

'use strict';

const { applyAiDefaults, validateAiConfig, AI_DEFAULTS, VALID_PROVIDERS } = require('./configLoader');

describe('configLoader — AI config defaults (applyAiDefaults)', () => {
  it('adds complete ai section when config has no ai property', () => {
    const config = {};
    applyAiDefaults(config);
    expect(config.ai).toBeDefined();
    expect(config.ai.enabled).toBe(false);
    expect(config.ai.provider).toBe('none');
    expect(config.ai.model).toBe('');
    expect(config.ai.timeout).toBe(30000);
    expect(config.ai.confidenceThreshold).toBe(0.6);
    expect(config.ai.maxPromptChars).toBe(4000);
    expect(config.ai.cache).toBe(true);
    expect(config.ai.cachePath).toBe('configs/tmp/ai-cache.json');
    expect(config.ai.fallbackProvider).toBe('none');
    expect(config.ai.fallbackModel).toBe('');
  });

  it('adds complete ai section when config.ai is null', () => {
    const config = { ai: null };
    applyAiDefaults(config);
    expect(config.ai.enabled).toBe(false);
    expect(config.ai.provider).toBe('none');
  });

  it('preserves user-specified values and fills in missing defaults', () => {
    const config = {
      ai: {
        enabled: true,
        provider: 'openrouter',
        model: 'test-model',
      },
    };
    applyAiDefaults(config);
    expect(config.ai.enabled).toBe(true);
    expect(config.ai.provider).toBe('openrouter');
    expect(config.ai.model).toBe('test-model');
    // Defaults applied for missing fields
    expect(config.ai.timeout).toBe(30000);
    expect(config.ai.confidenceThreshold).toBe(0.6);
    expect(config.ai.maxPromptChars).toBe(4000);
    expect(config.ai.cache).toBe(true);
    expect(config.ai.cachePath).toBe('configs/tmp/ai-cache.json');
  });

  it('applies nested circuitBreaker defaults when section is missing', () => {
    const config = { ai: { enabled: false } };
    applyAiDefaults(config);
    expect(config.ai.circuitBreaker).toEqual({ failureThreshold: 3, windowMs: 60000 });
  });

  it('applies nested circuitBreaker defaults for missing sub-fields', () => {
    const config = { ai: { circuitBreaker: { failureThreshold: 5 } } };
    applyAiDefaults(config);
    expect(config.ai.circuitBreaker.failureThreshold).toBe(5);
    expect(config.ai.circuitBreaker.windowMs).toBe(60000);
  });

  it('applies nested orchestration defaults when section is missing', () => {
    const config = { ai: { enabled: false } };
    applyAiDefaults(config);
    expect(config.ai.orchestration).toEqual({ enableGraph: true, parallelNodes: true, tracing: false });
  });

  it('applies nested orchestration defaults for missing sub-fields', () => {
    const config = { ai: { orchestration: { tracing: true } } };
    applyAiDefaults(config);
    expect(config.ai.orchestration.tracing).toBe(true);
    expect(config.ai.orchestration.enableGraph).toBe(true);
    expect(config.ai.orchestration.parallelNodes).toBe(true);
  });

  it('applies nested features defaults when section is missing', () => {
    const config = { ai: { enabled: false } };
    applyAiDefaults(config);
    expect(config.ai.features.testDataGeneration).toBe(true);
    expect(config.ai.features.assertionInference).toBe(true);
    expect(config.ai.features.negativeTestAwareness).toBe(true);
    expect(config.ai.features.dependencyResolution).toBe(true);
    expect(config.ai.features.fixtureDiscovery).toBe(true);
    expect(config.ai.features.selfHealing).toBe(true);
    expect(config.ai.features.methodInference).toBe(true);
    expect(config.ai.features.pathResolution).toBe(true);
    expect(config.ai.features.responseChainIntelligence).toBe(true);
    expect(config.ai.features.errorRecovery).toBe(true);
  });

  it('applies nested features defaults for missing sub-fields', () => {
    const config = { ai: { features: { testDataGeneration: false, selfHealing: false } } };
    applyAiDefaults(config);
    expect(config.ai.features.testDataGeneration).toBe(false);
    expect(config.ai.features.selfHealing).toBe(false);
    expect(config.ai.features.methodInference).toBe(true);
    expect(config.ai.features.errorRecovery).toBe(true);
  });

  it('does not mutate the AI_DEFAULTS object itself', () => {
    const config = { ai: {} };
    applyAiDefaults(config);
    config.ai.timeout = 99999;
    config.ai.features.selfHealing = false;
    expect(AI_DEFAULTS.timeout).toBe(30000);
    expect(AI_DEFAULTS.features.selfHealing).toBe(true);
  });
});

describe('configLoader — AI config validation (validateAiConfig)', () => {
  function makeValidConfig() {
    return {
      ai: {
        enabled: true,
        provider: 'openrouter',
        model: 'test-model',
        timeout: 30000,
        confidenceThreshold: 0.6,
        maxPromptChars: 4000,
        cache: true,
        cachePath: 'configs/tmp/ai-cache.json',
        circuitBreaker: { failureThreshold: 3, windowMs: 60000 },
        fallbackProvider: 'none',
        fallbackModel: '',
        orchestration: { enableGraph: true, parallelNodes: true, tracing: false },
        features: { testDataGeneration: true },
      },
    };
  }

  it('returns true for a valid AI config', () => {
    const config = makeValidConfig();
    expect(validateAiConfig(config)).toBe(true);
    expect(config.ai.enabled).toBe(true);
  });

  it('accepts all valid providers', () => {
    for (const provider of VALID_PROVIDERS) {
      const config = makeValidConfig();
      config.ai.provider = provider;
      expect(validateAiConfig(config)).toBe(true);
    }
  });

  describe('confidenceThreshold validation', () => {
    it('fails for confidenceThreshold < 0', () => {
      const config = makeValidConfig();
      config.ai.confidenceThreshold = -0.1;
      expect(validateAiConfig(config)).toBe(false);
      expect(config.ai.enabled).toBe(false);
    });

    it('fails for confidenceThreshold > 1', () => {
      const config = makeValidConfig();
      config.ai.confidenceThreshold = 1.5;
      expect(validateAiConfig(config)).toBe(false);
      expect(config.ai.enabled).toBe(false);
    });

    it('fails for non-numeric confidenceThreshold', () => {
      const config = makeValidConfig();
      config.ai.confidenceThreshold = 'high';
      expect(validateAiConfig(config)).toBe(false);
      expect(config.ai.enabled).toBe(false);
    });

    it('accepts confidenceThreshold at boundaries (0 and 1)', () => {
      const config = makeValidConfig();
      config.ai.confidenceThreshold = 0;
      expect(validateAiConfig(config)).toBe(true);

      config.ai.confidenceThreshold = 1;
      expect(validateAiConfig(config)).toBe(true);
    });
  });

  describe('timeout validation', () => {
    it('fails for timeout <= 0', () => {
      const config = makeValidConfig();
      config.ai.timeout = 0;
      expect(validateAiConfig(config)).toBe(false);
      expect(config.ai.enabled).toBe(false);
    });

    it('fails for negative timeout', () => {
      const config = makeValidConfig();
      config.ai.timeout = -1000;
      expect(validateAiConfig(config)).toBe(false);
      expect(config.ai.enabled).toBe(false);
    });

    it('fails for non-numeric timeout', () => {
      const config = makeValidConfig();
      config.ai.timeout = '30s';
      expect(validateAiConfig(config)).toBe(false);
      expect(config.ai.enabled).toBe(false);
    });

    it('accepts positive timeout', () => {
      const config = makeValidConfig();
      config.ai.timeout = 1;
      expect(validateAiConfig(config)).toBe(true);
    });
  });

  describe('maxPromptChars validation', () => {
    it('fails for maxPromptChars <= 0', () => {
      const config = makeValidConfig();
      config.ai.maxPromptChars = 0;
      expect(validateAiConfig(config)).toBe(false);
      expect(config.ai.enabled).toBe(false);
    });

    it('fails for negative maxPromptChars', () => {
      const config = makeValidConfig();
      config.ai.maxPromptChars = -100;
      expect(validateAiConfig(config)).toBe(false);
      expect(config.ai.enabled).toBe(false);
    });

    it('fails for non-numeric maxPromptChars', () => {
      const config = makeValidConfig();
      config.ai.maxPromptChars = null;
      expect(validateAiConfig(config)).toBe(false);
      expect(config.ai.enabled).toBe(false);
    });

    it('accepts positive maxPromptChars', () => {
      const config = makeValidConfig();
      config.ai.maxPromptChars = 1;
      expect(validateAiConfig(config)).toBe(true);
    });
  });

  describe('provider validation', () => {
    it('fails for invalid provider', () => {
      const config = makeValidConfig();
      config.ai.provider = 'gpt4';
      expect(validateAiConfig(config)).toBe(false);
      expect(config.ai.enabled).toBe(false);
    });

    it('fails for empty string provider', () => {
      const config = makeValidConfig();
      config.ai.provider = '';
      expect(validateAiConfig(config)).toBe(false);
      expect(config.ai.enabled).toBe(false);
    });
  });

  describe('multiple validation failures', () => {
    it('disables AI and reports all warnings on multiple failures', () => {
      const config = makeValidConfig();
      config.ai.confidenceThreshold = 2;
      config.ai.timeout = -1;
      config.ai.provider = 'invalid';
      const consoleSpy = vi.spyOn(console, 'warn').mockImplementation(() => {});
      expect(validateAiConfig(config)).toBe(false);
      expect(config.ai.enabled).toBe(false);
      // Should have logged warnings for each issue + final disable message
      expect(consoleSpy).toHaveBeenCalledTimes(4);
      consoleSpy.mockRestore();
    });
  });

  describe('graceful degradation', () => {
    it('does not throw when validation fails — just disables AI', () => {
      const config = makeValidConfig();
      config.ai.timeout = 'bad';
      config.ai.confidenceThreshold = 'bad';
      config.ai.provider = 'bad';
      config.ai.maxPromptChars = 'bad';
      const consoleSpy = vi.spyOn(console, 'warn').mockImplementation(() => {});
      expect(() => validateAiConfig(config)).not.toThrow();
      expect(config.ai.enabled).toBe(false);
      consoleSpy.mockRestore();
    });
  });
});

describe('configLoader — backwards compatibility', () => {
  it('loadConfig-style flow works when config has no ai section at all', () => {
    const config = {
      projectName: 'Test',
      baseUrl: 'http://example.com',
    };
    applyAiDefaults(config);
    const result = validateAiConfig(config);
    expect(result).toBe(true);
    expect(config.ai.enabled).toBe(false);
    expect(config.ai.provider).toBe('none');
  });

  it('existing partial ai config is enhanced without data loss', () => {
    const config = {
      ai: {
        enabled: true,
        provider: 'ollama',
        model: 'llama3',
        timeout: 60000,
        confidenceThreshold: 0.8,
        maxPromptChars: 8000,
        features: {
          testDataGeneration: false,
        },
      },
    };
    applyAiDefaults(config);
    // User values preserved
    expect(config.ai.enabled).toBe(true);
    expect(config.ai.provider).toBe('ollama');
    expect(config.ai.model).toBe('llama3');
    expect(config.ai.timeout).toBe(60000);
    expect(config.ai.confidenceThreshold).toBe(0.8);
    expect(config.ai.maxPromptChars).toBe(8000);
    expect(config.ai.features.testDataGeneration).toBe(false);
    // Defaults filled in
    expect(config.ai.cache).toBe(true);
    expect(config.ai.cachePath).toBe('configs/tmp/ai-cache.json');
    expect(config.ai.circuitBreaker.failureThreshold).toBe(3);
    expect(config.ai.features.methodInference).toBe(true);
    expect(config.ai.features.errorRecovery).toBe(true);
    expect(config.ai.orchestration.enableGraph).toBe(true);
    // And it passes validation
    expect(validateAiConfig(config)).toBe(true);
  });
});
