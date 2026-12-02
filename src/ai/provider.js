/**
 * provider.js — LLM Provider Adapter
 * ────────────────────────────────────
 * Supports: Gemini (Google), Ollama (local), with fallback structure for others.
 * Exposes a unified `complete(prompt, options)` method.
 */

'use strict';

const { info } = require('../utils/logger');

const DEFAULT_OLLAMA_URL = 'http://localhost:11434';
const DEFAULT_MODEL = 'qwen3.5:4b';
const DEFAULT_TIMEOUT = 60000;

/**
 * Create a provider adapter based on config.
 * @param {object} aiConfig - the `ai` section from suite-config.json
 * @returns {object} { complete, provider, model }
 */
function createProvider(aiConfig) {
  const provider = aiConfig?.provider || 'gemini';
  const model = aiConfig?.model || DEFAULT_MODEL;
  const baseUrl = (aiConfig?.baseUrl || DEFAULT_OLLAMA_URL).replace(/\/$/, '');
  const timeout = aiConfig?.timeout || DEFAULT_TIMEOUT;

  // ─── Provider "none" — explicit no-op (graceful degradation) ────────────
  if (provider === 'none') {
    info('[AI] Provider set to "none" — AI disabled');
    return createNoopProvider('none');
  }

  // ─── Gemini (Google AI) ─────────────────────────────────────────────────
  if (provider === 'gemini') {
    const apiKey = process.env.GEMINI_API_KEY || aiConfig?.apiKey || '';
    const geminiModel = model || 'gemini-2.5-flash';

    if (!apiKey) {
      info('[AI] ⚠ GEMINI_API_KEY not set — falling back to algorithmic');
      return createNoopProvider(provider);
    }

    return {
      provider: 'gemini',
      model: geminiModel,
      baseUrl: 'https://generativelanguage.googleapis.com',

      async complete(prompt, options = {}) {
        const controller = new AbortController();
        const timer = setTimeout(() => controller.abort(), timeout);

        try {
          const url = `https://generativelanguage.googleapis.com/v1beta/models/${geminiModel}:generateContent?key=${apiKey}`;

          const body = {
            contents: [{ parts: [{ text: prompt }] }],
            generationConfig: {
              temperature: options.temperature ?? 0.2,
              maxOutputTokens: options.maxTokens || 2048,
              responseMimeType: options.format === 'json' ? 'application/json' : undefined
            }
          };

          const resp = await fetch(url, {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify(body),
            signal: controller.signal
          });

          clearTimeout(timer);

          if (!resp.ok) {
            const errText = await resp.text().catch(() => '');
            return { text: '', provider: 'gemini', success: false, error: `HTTP ${resp.status}: ${errText.substring(0, 200)}` };
          }

          const data = await resp.json();
          const text = data.candidates?.[0]?.content?.parts?.[0]?.text?.trim() || '';

          return { text, provider: 'gemini', success: !!text, model: geminiModel };
        } catch (err) {
          clearTimeout(timer);
          if (err.name === 'AbortError') {
            return { text: '', provider: 'gemini', success: false, error: 'Timeout exceeded' };
          }
          return { text: '', provider: 'gemini', success: false, error: err.message };
        }
      }
    };
  }

  // ─── OpenRouter (cloud — access to GPT-4o, Claude, Gemini, Llama) ──────
  if (provider === 'openrouter') {
    const apiKey = process.env.OPENROUTER_API_KEY || aiConfig?.apiKey || '';
    const openrouterModel = model || process.env.OPENROUTER_MODEL || 'google/gemini-2.0-flash-001';

    if (!apiKey) {
      info('[AI] ⚠ OPENROUTER_API_KEY not set — falling back to algorithmic');
      return createNoopProvider(provider);
    }

    return {
      provider: 'openrouter',
      model: openrouterModel,
      baseUrl: 'https://openrouter.ai/api/v1',

      async complete(prompt, options = {}) {
        const controller = new AbortController();
        const timer = setTimeout(() => controller.abort(), timeout);

        try {
          const resp = await fetch('https://openrouter.ai/api/v1/chat/completions', {
            method: 'POST',
            headers: {
              'Content-Type': 'application/json',
              'Authorization': `Bearer ${apiKey}`,
              'HTTP-Referer': `http://127.0.0.1:${process.env.SERVER_PORT || 8000}`,
              'X-Title': 'TestEngine QA Framework'
            },
            body: JSON.stringify({
              model: openrouterModel,
              messages: [{ role: 'user', content: prompt }],
              temperature: options.temperature ?? 0.2,
              max_tokens: options.maxTokens || 4096,
              response_format: options.format === 'json' ? { type: 'json_object' } : undefined
            }),
            signal: controller.signal
          });

          clearTimeout(timer);

          if (!resp.ok) {
            const errText = await resp.text().catch(() => '');
            return { text: '', provider: 'openrouter', success: false, error: `HTTP ${resp.status}: ${errText.substring(0, 200)}` };
          }

          const data = await resp.json();
          const text = data.choices?.[0]?.message?.content?.trim() || '';

          return { text, provider: 'openrouter', success: !!text, model: openrouterModel };
        } catch (err) {
          clearTimeout(timer);
          if (err.name === 'AbortError') {
            return { text: '', provider: 'openrouter', success: false, error: 'Timeout exceeded' };
          }
          return { text: '', provider: 'openrouter', success: false, error: err.message };
        }
      }
    };
  }

  // ─── NVIDIA NIM (OpenAI-compatible — Qwen, Llama, etc.) ─────────────────
  if (provider === 'nvidia') {
    const apiKey = process.env.NVIDIA_API_KEY || aiConfig?.apiKey || '';
    const nvidiaModel = model || process.env.NVIDIA_MODEL || 'qwen/qwen3.5-122b-a10b';

    if (!apiKey) {
      info('[AI] ⚠ NVIDIA_API_KEY not set — falling back to algorithmic');
      return createNoopProvider(provider);
    }

    return {
      provider: 'nvidia',
      model: nvidiaModel,
      baseUrl: 'https://integrate.api.nvidia.com/v1',

      async complete(prompt, options = {}) {
        const controller = new AbortController();
        const timer = setTimeout(() => controller.abort(), timeout);

        try {
          const resp = await fetch('https://integrate.api.nvidia.com/v1/chat/completions', {
            method: 'POST',
            headers: {
              'Content-Type': 'application/json',
              'Authorization': `Bearer ${apiKey}`
            },
            body: JSON.stringify({
              model: nvidiaModel,
              messages: [{ role: 'user', content: prompt }],
              temperature: options.temperature ?? 0.2,
              max_tokens: options.maxTokens || 4096,
              top_p: 0.95
            }),
            signal: controller.signal
          });

          clearTimeout(timer);

          if (!resp.ok) {
            const errText = await resp.text().catch(() => '');
            return { text: '', provider: 'nvidia', success: false, error: `HTTP ${resp.status}: ${errText.substring(0, 200)}` };
          }

          const data = await resp.json();
          const text = data.choices?.[0]?.message?.content?.trim() || '';

          return { text, provider: 'nvidia', success: !!text, model: nvidiaModel };
        } catch (err) {
          clearTimeout(timer);
          if (err.name === 'AbortError') {
            return { text: '', provider: 'nvidia', success: false, error: 'Timeout exceeded' };
          }
          return { text: '', provider: 'nvidia', success: false, error: err.message };
        }
      }
    };
  }

  // ─── Zenmux AI (OpenAI-compatible — access to GLM, Step, Qwen, etc.) ────
  if (provider === 'zenmux') {
    const apiKey = process.env.ZENMUX_API_KEY || aiConfig?.apiKey || '';
    const zenmuxModel = model || process.env.ZENMUX_MODEL || 'stepfun/step-3.7-flash-free';
    const zenmuxBaseUrl = process.env.ZENMUX_BASE_URL || 'https://zenmux.ai/api/v1';

    if (!apiKey) {
      info('[AI] ⚠ ZENMUX_API_KEY not set — falling back to algorithmic');
      return createNoopProvider(provider);
    }

    return {
      provider: 'zenmux',
      model: zenmuxModel,
      baseUrl: zenmuxBaseUrl,

      async complete(prompt, options = {}) {
        const controller = new AbortController();
        const timer = setTimeout(() => controller.abort(), timeout);

        try {
          const resp = await fetch(`${zenmuxBaseUrl}/chat/completions`, {
            method: 'POST',
            headers: {
              'Content-Type': 'application/json',
              'Authorization': `Bearer ${apiKey}`
            },
            body: JSON.stringify({
              model: zenmuxModel,
              messages: [{ role: 'user', content: prompt }],
              temperature: options.temperature ?? 0.2,
              max_tokens: options.maxTokens || 4096
            }),
            signal: controller.signal
          });

          clearTimeout(timer);

          if (!resp.ok) {
            const errText = await resp.text().catch(() => '');
            return { text: '', provider: 'zenmux', success: false, error: `HTTP ${resp.status}: ${errText.substring(0, 200)}` };
          }

          const data = await resp.json();
          const text = data.choices?.[0]?.message?.content?.trim() || '';

          return { text, provider: 'zenmux', success: !!text, model: zenmuxModel };
        } catch (err) {
          clearTimeout(timer);
          if (err.name === 'AbortError') {
            return { text: '', provider: 'zenmux', success: false, error: 'Timeout exceeded' };
          }
          return { text: '', provider: 'zenmux', success: false, error: err.message };
        }
      }
    };
  }

  // ─── HuggingFace Inference API ────────────────────────────────────────────
  if (provider === 'huggingface') {
    const apiKey = process.env.HF_API_TOKEN || aiConfig?.apiKey || '';
    const hfModel = model || process.env.HF_MODEL || 'Qwen/Qwen2.5-7B-Instruct';

    if (!apiKey) {
      info('[AI] ⚠ HF_API_TOKEN not set — falling back to algorithmic');
      return createNoopProvider(provider);
    }

    return {
      provider: 'huggingface',
      model: hfModel,
      baseUrl: 'https://router.huggingface.co/together/v1',

      async complete(prompt, options = {}) {
        const controller = new AbortController();
        const timer = setTimeout(() => controller.abort(), timeout);

        try {
          const resp = await fetch('https://router.huggingface.co/together/v1/chat/completions', {
            method: 'POST',
            headers: {
              'Content-Type': 'application/json',
              'Authorization': `Bearer ${apiKey}`
            },
            body: JSON.stringify({
              model: hfModel,
              messages: [{ role: 'user', content: prompt }],
              temperature: options.temperature ?? 0.2,
              max_tokens: options.maxTokens || 2048
            }),
            signal: controller.signal
          });

          clearTimeout(timer);

          if (!resp.ok) {
            const errText = await resp.text().catch(() => '');
            return { text: '', provider: 'huggingface', success: false, error: `HTTP ${resp.status}: ${errText.substring(0, 200)}` };
          }

          const data = await resp.json();
          const text = data.choices?.[0]?.message?.content?.trim() || '';

          return { text, provider: 'huggingface', success: !!text, model: hfModel };
        } catch (err) {
          clearTimeout(timer);
          if (err.name === 'AbortError') {
            return { text: '', provider: 'huggingface', success: false, error: 'Timeout exceeded' };
          }
          return { text: '', provider: 'huggingface', success: false, error: err.message };
        }
      }
    };
  }

  // ─── Ollama (local) ─────────────────────────────────────────────────────
  if (provider === 'ollama') {
    return {
      provider: 'ollama',
      model,
      baseUrl,

      async complete(prompt, options = {}) {
        const controller = new AbortController();
        const timer = setTimeout(() => controller.abort(), timeout);

        try {
          const resp = await fetch(`${baseUrl}/api/chat`, {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({
              model,
              messages: [{ role: 'user', content: prompt }],
              stream: false,
              format: options.format || undefined,
              options: {
                temperature: options.temperature ?? 0.3,
                num_predict: options.maxTokens || 2048
              }
            }),
            signal: controller.signal
          });

          clearTimeout(timer);

          if (!resp.ok) {
            const errText = await resp.text().catch(() => '');
            return { text: '', provider: 'ollama', success: false, error: `HTTP ${resp.status}: ${errText}` };
          }

          const data = await resp.json();
          const text = (data.message?.content || data.response || '').trim();

          return { text, provider: 'ollama', success: !!text, model, totalDuration: data.total_duration };
        } catch (err) {
          clearTimeout(timer);
          if (err.name === 'AbortError') {
            return { text: '', provider: 'ollama', success: false, error: 'Timeout exceeded' };
          }
          return { text: '', provider: 'ollama', success: false, error: err.message };
        }
      }
    };
  }

  // Unsupported provider
  info(`[AI] Unsupported provider "${provider}" — AI disabled`);
  return createNoopProvider(provider);
}

function createNoopProvider(provider) {
  return {
    provider,
    model: '',
    baseUrl: '',
    async complete() {
      return { text: '', provider, success: false, error: 'Provider not available' };
    }
  };
}

module.exports = { createProvider };
