function createDiscordRestPacer({
  requestsPerSecond = 8, now = Date.now, setTimer = setTimeout, clearTimer = clearTimeout, log = console,
}) {
  if (!Number.isInteger(requestsPerSecond) || requestsPerSecond < 1 || requestsPerSecond > 9) {
    throw new TypeError('Discord REST pacing must be an integer from 1 to 9.');
  }
  const urgentLimit = Math.min(9, requestsPerSecond + 1);
  const urgent = [];
  const ordinary = [];
  let window = -1;
  let sent = 0;
  let urgentSent = 0;
  let timer = null;
  let overloadLogged = false;

  function dispatch() {
    const at = now();
    const currentWindow = Math.floor(at / 1000);
    if (currentWindow !== window) {
      window = currentWindow;
      sent = 0;
      urgentSent = 0;
    }
    while (urgent.length || ordinary.length) {
      const urgentAllowance = ordinary.length ? requestsPerSecond : urgentLimit;
      if (urgent.length && sent < urgentLimit && urgentSent < urgentAllowance) {
        const entry = urgent.shift();
        sent++;
        urgentSent++;
        entry.resolve();
      } else if (ordinary.length && sent < (urgentSent >= requestsPerSecond ? urgentLimit : requestsPerSecond)) {
        const entry = ordinary.shift();
        sent++;
        entry.resolve();
      } else {
        break;
      }
    }
    if (!urgent.length && !ordinary.length) {
      if (timer !== null) clearTimer(timer);
      timer = null;
      overloadLogged = false;
      return;
    }
    const wait = 1000 - (at % 1000);
    if (urgent.length && !overloadLogged) {
      const urgentWait = Math.ceil(urgent.length / Math.max(1, requestsPerSecond - (ordinary.length ? 1 : 0))) * 1000;
      if (urgentWait > 1500) {
        overloadLogged = true;
        log.warn(`[rate] Discord interaction callbacks are queued for about ${Math.ceil(urgentWait / 1000)}s; reduce gameplay traffic.`);
      }
    }
    if (timer === null) {
      timer = setTimer(() => {
        timer = null;
        dispatch();
      }, wait);
      timer?.unref?.();
    }
  }

  function wait(request) {
    const route = request.fullRoute || '';
    const isUrgent = request.method?.toUpperCase() === 'POST' && /^\/interactions\/[^/]+\/[^/]+\/callback$/.test(route);
    return new Promise((resolve) => {
      (isUrgent ? urgent : ordinary).push({ resolve });
      dispatch();
    });
  }

  return { wait };
}

function paceDiscordRest(rest, pacer) {
  const originalRequest = rest.request;
  rest.request = function pacedRequest(request) {
    return pacer.wait(request).then(() => originalRequest.call(this, request));
  };
}

module.exports = { createDiscordRestPacer, paceDiscordRest };
