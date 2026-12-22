/**
 * WeChatLink (wechatlink) — Structured errors and secret redaction utilities
 */

/**
 * Structured error thrown by bridge and provider operations.
 * Error messages are always redacted before exposure.
 */
export class BridgeError extends Error {
  /**
   * @param {string} code
   * @param {string} message
   * @param {Record<string, unknown>} [details]
   */
  constructor(code, message, details = undefined) {
    super(message);
    this.name = 'BridgeError';
    this.code = code;
    if (details !== undefined) {
      this.details = details;
    }
  }
}

/**
 * Collect runtime secret hints from environment variables for defensive redaction.
 *
 * @returns {string[]}
 */
export function getEnvSecretHints() {
  const hints = [];
  const corpSecret = process.env.WECOM_CORP_SECRET;
  if (typeof corpSecret === 'string' && corpSecret.trim().length > 0) {
    hints.push(corpSecret.trim());
    if (corpSecret !== corpSecret.trim()) {
      hints.push(corpSecret);
    }
  }

  const webhookUrl = process.env.WECOM_WEBHOOK_URL;
  if (typeof webhookUrl === 'string' && webhookUrl.trim().length > 0) {
    const trimmed = webhookUrl.trim();
    try {
      const parsed = new URL(trimmed);
      const keyParam = parsed.searchParams.get('key');
      if (keyParam) {
        hints.push(keyParam);
      }
      if (parsed.password) {
        hints.push(parsed.password);
      }
    } catch {
      // If WECOM_WEBHOOK_URL is malformed (e.g. user accidentally pasted a raw secret), redact it completely.
      hints.push(trimmed);
    }
  }

  for (const baseEnv of [
    process.env.WECHATLINK_BASE_URL,
    process.env.WECHAT_BRIDGE_BASE_URL,
  ]) {
    if (typeof baseEnv === 'string' && baseEnv.trim().length > 0) {
      try {
        const parsedBase = new URL(baseEnv.trim());
        if (parsedBase.password && parsedBase.password.length >= 4) {
          hints.push(parsedBase.password);
          try {
            const decoded = decodeURIComponent(parsedBase.password);
            if (decoded.length >= 4 && decoded !== parsedBase.password) {
              hints.push(decoded);
            }
          } catch {
            // ignore malformed percent-encoding
          }
        }
      } catch {
        // ignore non-URL base overrides here
      }
    }
  }

  for (const apiKeyEnv of [process.env.WECHATLINK_API_KEY, process.env.WECHAT_BRIDGE_API_KEY]) {
    if (typeof apiKeyEnv === 'string' && apiKeyEnv.trim().length >= 4) {
      hints.push(apiKeyEnv.trim());
      if (apiKeyEnv !== apiKeyEnv.trim()) {
        hints.push(apiKeyEnv);
      }
    }
  }

  return hints;
}

/**
 * Redact known secret values and token-like fields from any string output or error message.
 *
 * @param {unknown} input
 * @param {Array<string | null | undefined>} [extraSecrets]
 * @returns {string}
 */
export function redactSecrets(input, extraSecrets = []) {
  let out = typeof input === 'string' ? input : String(input ?? '');

  const allSecrets = [...extraSecrets, ...getEnvSecretHints()];
  for (const secret of allSecrets) {
    if (typeof secret === 'string' && secret.length > 0) {
      out = out.split(secret).join('[REDACTED]');
    }
  }

  out = out.replace(/("bot_token"\s*:\s*")([^"]+)(")/gi, '$1[REDACTED]$3');
  out = out.replace(/("access_token"\s*:\s*")([^"]+)(")/gi, '$1[REDACTED]$3');
  out = out.replace(/("corpsecret"\s*:\s*")([^"]+)(")/gi, '$1[REDACTED]$3');
  out = out.replace(/("corp_secret"\s*:\s*")([^"]+)(")/gi, '$1[REDACTED]$3');
  out = out.replace(/("corpSecret"\s*:\s*")([^"]+)(")/gi, '$1[REDACTED]$3');
  out = out.replace(/("api_?key"\s*:\s*")([^"]+)(")/gi, '$1[REDACTED]$3');
  out = out.replace(/(Bearer\s+)(?!<[a-z0-9_-]+>|\[REDACTED\])([^\s"',}]+)/gi, '$1[REDACTED]');
  out = out.replace(/(https?:\/\/[^/\s:@]+:)([^@\s/]+)(@)/gi, '$1[REDACTED]$3');
  out = out.replace(
    /([?&](?:key|corpsecret|access_token|bot_token|api_?key)=)([^&\s"',}]+)/gi,
    '$1[REDACTED]'
  );

  return out;
}
