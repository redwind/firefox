/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at http://mozilla.org/MPL/2.0/. */

import { WebSocketControlService } from "./WebSocketControlService.sys.mjs";

const lazy = {};

ChromeUtils.defineESModuleGetters(lazy, {
  Log: "chrome://remote/content/shared/Log.sys.mjs",
});

ChromeUtils.defineLazyGetter(lazy, "logger", () => lazy.Log.get());

export function WebSocketControlStartup() {
  this.service = null;
  this._init();
}

WebSocketControlStartup.prototype = {
  _init() {
    // Wait for browser startup to complete
    Services.obs.addObserver(this, "browser-delayed-startup-finished");
    Services.obs.addObserver(this, "xpcom-shutdown");
  },

  observe(subject, topic, data) {
    switch (topic) {
      case "browser-delayed-startup-finished":
        this._onBrowserStartupFinished();
        break;
      case "xpcom-shutdown":
        this._onShutdown();
        break;
    }
  },

  _getConfiguredUri() {
    // Prefer environment variable if present
    let uri = Services.env.get("MOZ_WEBSOCKET_URI");
    if (uri && uri.length) {
      return uri;
    }
    // Fallback to pref if env not set (allows passing via pref or testing)
    try {
      const prefUri = Services.prefs.getCharPref("websocket.control.uri", "");
      if (prefUri && prefUri.length) {
        return prefUri;
      }
    } catch (_) {}
    return "";
  },

  _onBrowserStartupFinished() {
    lazy.logger.info("WebSocketControlStartup: Browser startup finished");

    // Check for WebSocket URI from environment, then pref fallback
    const websocketUri = this._getConfiguredUri();
    if (websocketUri) {
      lazy.logger.info(
        `WebSocketControlStartup: Using WebSocket URI: ${websocketUri}`
      );

      try {
        this.service = new WebSocketControlService();
        this.service.startServer(websocketUri);
        lazy.logger.info(
          "WebSocketControlStartup: WebSocket control service started successfully"
        );
      } catch (error) {
        lazy.logger.error(
          `WebSocketControlStartup: Failed to start service: ${error.message}`
        );
      }
    } else {
      lazy.logger.info("WebSocketControlStartup: No WebSocket URI provided");
    }
  },

  _onShutdown() {
    lazy.logger.info("WebSocketControlStartup: Shutting down");

    if (this.service) {
      this.service.stopServer();
      this.service = null;
    }

    try {
      Services.obs.removeObserver(this, "browser-delayed-startup-finished");
      Services.obs.removeObserver(this, "xpcom-shutdown");
    } catch (error) {
      // Ignore errors during shutdown
    }
  },
};

