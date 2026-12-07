/*
 * Minimal Ori dashboard bridge for a plugin dashboard. Copy this file into
 * your dashboard folder unchanged and load it before your own script.
 *
 * A dashboard runs in a sandboxed iframe with `connect-src 'none'`, so it
 * cannot fetch() anything at all. Every byte of data arrives over postMessage
 * from the Ori host, using the envelope below.
 *
 * Handshake:
 *   host  -> frame   ori.surface.challenge  { challenge, surface }
 *   frame -> host    ori.surface.ready      { challenge, supported_protocols }
 *   host  -> frame   ori.surface.init       { surface, features }
 *
 * After init, the frame may send requests; the host answers each with an
 * ori.surface.response carrying the same request_id.
 *
 * Exposes a global `Ori` with:
 *   Ori.whenReady()                  -> Promise resolved once the host is ready
 *   Ori.invoke(operationId, input)   -> Promise of that operation's result;
 *                                       a refusal rejects with an Error whose
 *                                       `code` is Ori's fixed error code
 *   Ori.onVisibility(listener)       -> called with true/false as the tab is
 *                                       shown or hidden; pause work when false
 *   Ori.onEnded(listener)            -> called once when Ori closes the session
 *                                       (the plugin was disabled or updated)
 */
window.Ori = (function () {
  const PROTOCOL_VERSION = 1;
  const pending = new Map();
  const visibilityListeners = [];
  const endedListeners = [];
  let bridgeId = '';
  let hostWindow = null;
  let nextRequestId = 1;

  let markReady;
  const readyPromise = new Promise(function (resolve) {
    markReady = resolve;
  });

  function send(type, requestId, payload) {
    const message = {
      protocol_version: PROTOCOL_VERSION,
      bridge_id: bridgeId,
      type: type,
      request_id: String(requestId),
      payload: payload || {}
    };
    // A sandboxed document has an opaque origin and cannot name the host's
    // origin as targetOrigin. The host validates bridge_id on its side.
    //
    // includeUserActivation asks the browser to tell Ori, with the message,
    // whether the person has just pressed something on this page. Ori shows
    // one of its own screens (a declared `screens` entry) only then, and in a
    // browser that keeps this record it refuses a page that does not send it.
    try {
      hostWindow.postMessage(message, { targetOrigin: '*', includeUserActivation: true });
    } catch (_err) {
      // A browser without the options form.
      hostWindow.postMessage(message, '*');
    }
  }

  function refusal(error, fallback) {
    const failure = new Error((error && error.message) || fallback);
    failure.code = (error && error.code) || 'host_request_failed';
    return failure;
  }

  function call(listeners, value) {
    listeners.forEach(function (listener) {
      try {
        listener(value);
      } catch (_err) {
        // One listener cannot stop the others.
      }
    });
  }

  window.addEventListener('message', function (event) {
    const message = event.data;
    if (!message || typeof message !== 'object') return;
    if (message.protocol_version !== PROTOCOL_VERSION) return;
    // Accept the first bridge id we are handed, then require it to match.
    if (bridgeId && message.bridge_id !== bridgeId) return;

    if (message.type === 'ori.surface.challenge') {
      bridgeId = message.bridge_id;
      hostWindow = event.source;
      send('ori.surface.ready', 'ready', {
        challenge: message.payload.challenge,
        supported_protocols: [PROTOCOL_VERSION]
      });
      return;
    }
    if (message.type === 'ori.surface.init') {
      markReady(message.payload);
      return;
    }
    if (message.type === 'ori.surface.response') {
      const entry = pending.get(message.request_id);
      if (!entry) return;
      pending.delete(message.request_id);
      if (message.payload.ok) {
        entry.resolve(message.payload.result);
      } else {
        entry.reject(refusal(message.payload.error, 'The Ori host refused that request'));
      }
      return;
    }
    if (message.type === 'ori.surface.host.visibility') {
      call(visibilityListeners, Boolean(message.payload && message.payload.visible));
      return;
    }
    if (message.type === 'ori.surface.host.invalidated') {
      pending.forEach(function (entry) {
        entry.reject(refusal({ code: 'session_invalidated' }, 'This page was closed by Ori.'));
      });
      pending.clear();
      call(endedListeners, message.payload || {});
    }
  });

  function request(type, payload) {
    return new Promise(function (resolve, reject) {
      if (!hostWindow) {
        reject(refusal({ code: 'not_ready' }, 'The Ori host is not ready yet'));
        return;
      }
      const requestId = String(nextRequestId++);
      pending.set(requestId, { resolve: resolve, reject: reject });
      send(type, requestId, payload);
    });
  }

  return {
    whenReady: function () {
      return readyPromise;
    },
    invoke: function (operationId, input) {
      return request('ori.surface.operation.invoke', {
        operation_id: operationId,
        input: input || {}
      });
    },
    onVisibility: function (listener) {
      if (typeof listener === 'function') visibilityListeners.push(listener);
    },
    onEnded: function (listener) {
      if (typeof listener === 'function') endedListeners.push(listener);
    }
  };
})();
