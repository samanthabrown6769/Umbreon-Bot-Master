function createDiscordRestMonitor({
  now = Date.now, setTimer = setTimeout, clearTimer = clearTimeout, log = console,
  onRestart, onRestartScheduled = () => {},
  windowMs = 30000, requestLimit = 300, restartDelayMs = 30000,
}) {
  const requests = [];
  const routeCounts = new Map();
  let restartTimer = null;
  let restartDelay = 0;
  let restartCompleted = false;

  function record(request) {
    const at = now();
    while (requests.length && requests[0] <= at - windowMs) requests.shift();
    requests.push(at);
    const key = `${request.method} ${request.route}`;
    routeCounts.set(key, (routeCounts.get(key) || 0) + 1);
    if (requests.length >= requestLimit) {
      scheduleRestart(`reached ${requests.length} Discord REST requests in ${windowMs / 1000}s`, 0);
    }
  }

  function scheduleRestart(reason, retryAfter = 0) {
    if (restartCompleted) return;
    const delay = Math.max(restartDelayMs, Number.isFinite(retryAfter) ? retryAfter : 0);
    if (restartTimer !== null) {
      if (delay <= restartDelay) return;
      clearTimer(restartTimer);
      log.warn(`[rate] Automatic restart extended to ${Math.ceil(delay / 1000)}s: ${reason}.`);
    } else {
      log.warn(`[rate] Automatic restart scheduled in ${Math.ceil(delay / 1000)}s: ${reason}.`);
      const top = [...routeCounts.entries()].sort((a, b) => b[1] - a[1]).slice(0, 5);
      if (top.length) log.warn('[rate] Top Discord REST routes:', top);
      onRestartScheduled();
    }
    restartDelay = delay;
    restartTimer = setTimer(() => {
      restartCompleted = true;
      onRestart();
    }, delay);
  }

  function response(request, result) {
    record(request);
    if (result?.status !== 429) return;
    const global = result.headers?.get('x-ratelimit-global') === 'true'
      || result.headers?.get('x-ratelimit-scope') === 'global';
    if (!global) return;
    const retryAfter = Number(result.headers?.get('retry-after'));
    scheduleRestart(`Discord returned HTTP 429 (global) for ${request.method} ${request.route}`,
      Number.isFinite(retryAfter) ? retryAfter * 1000 : 0);
  }

  function rateLimited(rateLimit) {
    if (rateLimit.global && rateLimit.scope !== 'global') return;
    log.warn(
      `[rate] Discord REST rate limit: ${rateLimit.method} ${rateLimit.route}; ` +
      `retrying in ${rateLimit.retryAfter}ms${rateLimit.global ? ' (global)' : ''}.`
    );
    if (rateLimit.global) {
      scheduleRestart(`Discord reported a global rate limit for ${rateLimit.method} ${rateLimit.route}`,
        rateLimit.retryAfter);
    }
  }

  function report() {
    const total = [...routeCounts.values()].reduce((a, b) => a + b, 0);
    if (total > 100) {
      const top = [...routeCounts.entries()].sort((a, b) => b[1] - a[1]).slice(0, 5);
      log.warn(`[rate] ${total} Discord REST calls/30s. Top:`, top);
    }
    routeCounts.clear();
  }

  return { response, rateLimited, report };
}

module.exports = { createDiscordRestMonitor };
