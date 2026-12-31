const BUTTON_ACTIONS = new Set([
  'prev', 'next', 'first', 'last', 'sort', 'back', 'home', 'status', 'view', 'page',
  'move', 'switch', 'forfeit', 'forfeit-confirm', 'forfeit-cancel', 'choose', 'attack',
  'restore', 'maxpotion', 'revive', 'aux', 'continue', 'stop', 'form', 'buy', 'open',
  'orders', 'info', 'history', 'received', 'sent', 'claim', 'accept', 'deny', 'confirm',
  'cancel', 'hold-all', 'hatch-all', 'auto-equip', 'auto-hatch', 'use-incubators',
  'success', 'failed', 'p', 'f', 'pb', 'gb', 'ub', 'prb', 'dv', 'mb',
]);

function createDiscordRestMonitor({
  now = Date.now, setTimer = setTimeout, clearTimer = clearTimeout, log = console,
  onRestart, onRestartScheduled = () => {},
  windowMs = 30000, requestLimit = 300, restartDelayMs = 30000,
}) {
  const requests = [];
  const routeCounts = new Map();
  const interactionCounts = new Map();
  let throttledButtons = 0;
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

  function interaction(interaction) {
    let key;
    if (interaction.isChatInputCommand?.()) {
      key = `slash:${interaction.commandName}`;
    } else if (interaction.isButton?.()) {
      const id = interaction.customId || '';
      const parts = id.split(':');
      const first = parts[0];
      const second = parts[1];
      if (/^exp_(nw|ne|sw|se|up|down|left|right|search|run)$/.test(id)) key = 'button:explore:move';
      else if (first === 'exp_ball' && BUTTON_ACTIONS.has(second)) key = 'button:explore:ball';
      else if (['catch', 'worldboss', 'league', 'chamber', 'spar'].includes(first)) {
        key = `button:${first}${BUTTON_ACTIONS.has(second) ? `:${second}` : ''}`;
      } else if (/^[a-z][a-z_-]*$/.test(first)) {
        key = `button:${first}${BUTTON_ACTIONS.has(second) ? `:${second}` : ''}`;
      } else if (id) key = 'button:other';
    }
    if (key) interactionCounts.set(key, (interactionCounts.get(key) || 0) + 1);
  }

  function buttonThrottled() {
    throttledButtons += 1;
  }

  function report() {
    const total = [...routeCounts.values()].reduce((a, b) => a + b, 0);
    if (total > 100) {
      const top = [...routeCounts.entries()].sort((a, b) => b[1] - a[1]).slice(0, 5);
      log.warn(`[rate] ${total} Discord REST calls/30s. Top:`, top);
      if (interactionCounts.size) {
        const topInteractions = [...interactionCounts.entries()].sort((a, b) => b[1] - a[1]).slice(0, 5);
        log.warn(`[rate] Top interactions (${throttledButtons} throttled button clicks):`, topInteractions);
      }
    }
    routeCounts.clear();
    interactionCounts.clear();
    throttledButtons = 0;
  }

  return { response, rateLimited, interaction, buttonThrottled, report };
}

module.exports = { createDiscordRestMonitor };
