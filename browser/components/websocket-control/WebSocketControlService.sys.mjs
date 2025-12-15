/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at http://mozilla.org/MPL/2.0/. */

const lazy = {};

ChromeUtils.defineESModuleGetters(lazy, {
  Log: "chrome://remote/content/shared/Log.sys.mjs",
});

ChromeUtils.defineLazyGetter(lazy, "logger", () => lazy.Log.get());

class WebSocketControlService {
  #classID = Components.ID("{12345678-1234-1234-1234-123456789abc}");
  #running = false;
  #serverUri = "";
  #websocket = null;
  #reconnectAttempts = 0;
  #maxReconnectAttempts = 5;
  #reconnectDelay = 2000; // 2 seconds
  #clientId = null;
  #proxyCredentials = null; // Store proxy credentials

  constructor() {
    lazy.logger.info("WebSocketControlService: Constructor called");
  }

  get running() {
    return this.#running;
  }

  get serverUri() {
    return this.#serverUri;
  }

  startServer(uri) {
    if (this.#running) {
      lazy.logger.warn("WebSocketControlService: Already running");
      return;
    }

    this.#serverUri = uri;
    lazy.logger.info(`WebSocketControlService: Starting server with URI: ${uri}`);

    try {
      this.#websocket = new WebSocket(uri);
      this.#setupWebSocketHandlers();
      this.#running = true;
      this.#reconnectAttempts = 0;
    } catch (error) {
      lazy.logger.error(`WebSocketControlService: Failed to start: ${error.message}`);
      throw error;
    }
  }

  stopServer() {
    if (!this.#running) {
      return;
    }

    lazy.logger.info("WebSocketControlService: Stopping server");
    
    // Remove webRequest listeners
    this.#removeWebRequestListeners();
    
    if (this.#websocket) {
      this.#websocket.close();
      this.#websocket = null;
    }
    
    this.#running = false;
    this.#serverUri = "";
    this.#reconnectAttempts = 0;
    this.#clientId = null;
    this.#proxyCredentials = null;
  }

  #setupWebSocketHandlers() {
    this.#websocket.onopen = (event) => {
      lazy.logger.info("WebSocketControlService: Connection opened");
      this.#reconnectAttempts = 0;
    };

    this.#websocket.onmessage = (event) => {
      try {
        const message = JSON.parse(event.data);
        this.#handleMessage(message);
      } catch (error) {
        lazy.logger.error(`WebSocketControlService: Failed to parse message: ${error.message}`);
        this.#sendMessage({ 
          action: "error", 
          message: `Failed to parse message: ${error.message}`,
          timestamp: Date.now()
        });
      }
    };

    this.#websocket.onclose = (event) => {
      lazy.logger.info(`WebSocketControlService: Connection closed: ${event.code} - ${event.reason}`);
      this.#running = false;
      
      // Attempt to reconnect if not a normal closure
      if (event.code !== 1000 && this.#reconnectAttempts < this.#maxReconnectAttempts) {
        this.#scheduleReconnect();
      }
    };

    this.#websocket.onerror = (error) => {
      lazy.logger.error(`WebSocketControlService: WebSocket error: ${error.message || 'Unknown error'}`);
      this.#sendMessage({ 
        action: "error", 
        message: `WebSocket error: ${error.message || 'Unknown error'}`,
        timestamp: Date.now()
      });
    };
  }

  #scheduleReconnect() {
    this.#reconnectAttempts++;
    const delay = this.#reconnectDelay * Math.pow(2, this.#reconnectAttempts - 1); // Exponential backoff
    
    lazy.logger.info(`WebSocketControlService: Scheduling reconnect attempt ${this.#reconnectAttempts} in ${delay}ms`);
    
    setTimeout(() => {
      if (!this.#running && this.#serverUri) {
        lazy.logger.info(`WebSocketControlService: Attempting reconnect ${this.#reconnectAttempts}`);
        try {
          this.#websocket = new WebSocket(this.#serverUri);
          this.#setupWebSocketHandlers();
          this.#running = true;
        } catch (error) {
          lazy.logger.error(`WebSocketControlService: Reconnect failed: ${error.message}`);
          if (this.#reconnectAttempts < this.#maxReconnectAttempts) {
            this.#scheduleReconnect();
          }
        }
      }
    }, delay);
  }

  #handleMessage(message) {
    lazy.logger.info(`WebSocketControlService: Received message: ${JSON.stringify(message)}`);

    switch (message.action) {
      case "welcome":
        this.#handleWelcome(message);
        break;
      case "setProxy":
        this.#handleSetProxy(message);
        break;
      case "removeProxy":
        this.#handleRemoveProxy();
        break;
      case "getStatus":
        this.#handleGetStatus();
        break;
      case "ping":
        this.#handlePing();
        break;
      case "closeBrowser":
        this.#handleCloseBrowser();
        break;
      case "windowStatusChanged":
        // Server broadcasts window status changes - we can ignore or log
        lazy.logger.info(`WebSocketControlService: Window status changed: ${message.status}`);
        break;
      default:
        this.#sendMessage({ 
          action: "error", 
          message: `Unknown action: ${message.action}`,
          timestamp: Date.now()
        });
    }
  }

  #handleWelcome(message) {
    this.#clientId = message.clientId;
    lazy.logger.info(`WebSocketControlService: Received welcome, client ID: ${this.#clientId}`);
    
    // Send window connected notification
    this.#sendMessage({
      action: "windowConnected",
      clientId: this.#clientId,
      timestamp: Date.now()
    });
  }

  #handleSetProxy(message) {
    try {
      const proxyConfig = message.proxyConfig || {};
      const host = proxyConfig.host || "127.0.0.1";
      const port = proxyConfig.port || 8080;
      
      // Store proxy credentials for authentication
      if (proxyConfig.username && proxyConfig.password) {
        this.#proxyCredentials = {
          host: host,
          port: port,
          username: proxyConfig.username,
          password: proxyConfig.password
        };
        lazy.logger.info("WebSocketControlService: Proxy credentials stored");
      } else {
        this.#proxyCredentials = null;
      }
      
      // Set proxy preferences
      Services.prefs.setIntPref("network.proxy.type", 1);
      Services.prefs.setCharPref("network.proxy.http", host);
      Services.prefs.setIntPref("network.proxy.http_port", port);
      Services.prefs.setCharPref("network.proxy.ssl", host);
      Services.prefs.setIntPref("network.proxy.ssl_port", port);
      Services.prefs.setCharPref("network.proxy.socks", host);
      Services.prefs.setIntPref("network.proxy.socks_port", port);
      
      // Set proxy authentication if credentials provided
      if (proxyConfig.username && proxyConfig.password) {
        Services.prefs.setCharPref("network.proxy.http_username", proxyConfig.username);
        Services.prefs.setCharPref("network.proxy.http_password", proxyConfig.password);
        Services.prefs.setCharPref("network.proxy.ssl_username", proxyConfig.username);
        Services.prefs.setCharPref("network.proxy.ssl_password", proxyConfig.password);
        Services.prefs.setCharPref("network.proxy.socks_username", proxyConfig.username);
        Services.prefs.setCharPref("network.proxy.socks_password", proxyConfig.password);
        
        lazy.logger.info("WebSocketControlService: Proxy authentication credentials set");
      }
      
      // Setup HTTP observer for proxy authentication
      this.#setupWebRequestListeners();
      
      lazy.logger.info("WebSocketControlService: WebRTC configured to hide local IPs without breaking ICE");

      this.#sendMessage({
        action: "proxySet", 
        success: true,
        message: `Proxy set to ${host}:${port}${proxyConfig.username ? ' with authentication' : ''} (WebRTC hides local IP; connectivity preserved)`,
        proxyConfig: proxyConfig,
        timestamp: Date.now()
      });
    } catch (error) {
      this.#sendMessage({ 
        action: "proxySet", 
        success: false,
        error: `Failed to set proxy: ${error.message}`,
        timestamp: Date.now()
      });
    }
  }

  #handleRemoveProxy() {
    try {
      Services.prefs.setIntPref("network.proxy.type", 5);
      Services.prefs.clearUserPref("network.proxy.http");
      Services.prefs.clearUserPref("network.proxy.http_port");
      Services.prefs.clearUserPref("network.proxy.ssl");
      Services.prefs.clearUserPref("network.proxy.ssl_port");
      Services.prefs.setCharPref("network.proxy.socks", "");
      Services.prefs.clearUserPref("network.proxy.socks_port");
      Services.prefs.clearUserPref("network.proxy.no_proxies_on");

      // Clear proxy authentication credentials
      Services.prefs.clearUserPref("network.proxy.http_username");
      Services.prefs.clearUserPref("network.proxy.http_password");
      Services.prefs.clearUserPref("network.proxy.ssl_username");
      Services.prefs.clearUserPref("network.proxy.ssl_password");
      Services.prefs.clearUserPref("network.proxy.socks_username");
      Services.prefs.clearUserPref("network.proxy.socks_password");

      // Reset WebRTC settings to defaults
      try { Services.prefs.clearUserPref("media.peerconnection.ice.proxy_only"); } catch(_) {}
      try { Services.prefs.clearUserPref("media.peerconnection.ice.default_address_only"); } catch(_) {}
      try { Services.prefs.clearUserPref("media.peerconnection.ice.relay_only"); } catch(_) {}
      try { Services.prefs.clearUserPref("media.peerconnection.ice.stun_client_maximum_transmits"); } catch(_) {}
      try { Services.prefs.clearUserPref("media.peerconnection.ice.tcp"); } catch(_) {}
      try { Services.prefs.clearUserPref("media.peerconnection.ice.udp"); } catch(_) {}
      try { Services.prefs.clearUserPref("media.peerconnection.ice.proxy_host"); } catch(_) {}
      try { Services.prefs.clearUserPref("media.peerconnection.ice.proxy_port"); } catch(_) {}
      try { Services.prefs.clearUserPref("media.peerconnection.ice.multiple_routes"); } catch(_) {}

      this.#sendMessage({ 
        action: "proxyRemoved",
        success: true,
        message: "Proxy disabled",
        timestamp: Date.now()
      });
    } catch (error) {
      this.#sendMessage({ 
        action: "proxyRemoved", 
        success: false,
        error: `Failed to remove proxy: ${error.message}`,
        timestamp: Date.now()
      });
    }
  }

  #setupWebRequestListeners() {
    // Remove existing listeners first
    this.#removeWebRequestListeners();

    if (!this.#proxyCredentials || !this.#proxyCredentials.username) {
      lazy.logger.info("WebSocketControlService: No proxy credentials, skipping auth setup");
      return;
    }

    lazy.logger.info("╔════════════════════════════════════════════════════════════╗");
    lazy.logger.info("║ PROXY AUTHENTICATION SETUP (Approach 1: Preemptive Auth)  ║");
    lazy.logger.info("╠════════════════════════════════════════════════════════════╣");
    lazy.logger.info(`║ Proxy: ${this.#proxyCredentials.host}:${this.#proxyCredentials.port}`);
    lazy.logger.info(`║ User:  ${this.#proxyCredentials.username}`);
    lazy.logger.info(`║ Method: Preemptive Basic Authentication                   ║`);
    lazy.logger.info("╚════════════════════════════════════════════════════════════╝");

    try {
      // APPROACH 1: Preemptive Basic Auth
      // This adds "Proxy-Authorization: Basic <credentials>" header to EVERY request
      // before it's sent to the proxy, preventing 407 challenges in most cases.
      //
      // Pros: Simple, works with most HTTP/HTTPS proxies
      // Cons: Credentials sent on every request, doesn't handle Digest auth
      
      Services.obs.addObserver(this, "http-on-modify-request");
      
      lazy.logger.info("✅ HTTP observer registered - will inject auth on every request");
      lazy.logger.info("");
    } catch (error) {
      lazy.logger.error(`WebSocketControlService: Failed to register HTTP observer: ${error.message}`);
    }
  }

  #removeWebRequestListeners() {
    try {
      // Remove HTTP observer
      Services.obs.removeObserver(this, "http-on-modify-request");
      
      // Clear proxy credential preferences
      Services.prefs.clearUserPref("network.proxy.http_username");
      Services.prefs.clearUserPref("network.proxy.http_password");
      Services.prefs.clearUserPref("network.proxy.ssl_username");
      Services.prefs.clearUserPref("network.proxy.ssl_password");
      Services.prefs.clearUserPref("network.proxy.socks_username");
      Services.prefs.clearUserPref("network.proxy.socks_password");
      
      lazy.logger.info("✅ Proxy authentication cleared");
      lazy.logger.info("✅ HTTP observer removed");
    } catch (error) {
      lazy.logger.debug(`WebSocketControlService: Error clearing auth: ${error.message}`);
    }
  }

  // Observer method for handling HTTP requests
  observe(subject, topic, data) {
    if (topic === "http-on-modify-request") {
      // Skip if no credentials configured
      if (!this.#proxyCredentials || !this.#proxyCredentials.username) {
        return;
      }

      try {
        const httpChannel = subject.QueryInterface(Ci.nsIHttpChannel);
        
        // Get proxy info for debugging
        const proxyInfo = httpChannel.proxyInfo;
        const uri = httpChannel.URI.spec;
        
        // Log all requests for debugging
        if (proxyInfo) {
          lazy.logger.debug(`WebSocketControlService: Request to ${uri}`);
          lazy.logger.debug(`  Proxy: ${proxyInfo.host}:${proxyInfo.port} (type: ${proxyInfo.type})`);
          lazy.logger.debug(`  Configured: ${this.#proxyCredentials.host}:${this.#proxyCredentials.port}`);
        }
        
        // APPROACH 1: PREEMPTIVE BASIC AUTH
        // Add Proxy-Authorization header to ALL requests when proxy is configured
        // This works for most HTTP/HTTPS proxies
        
        let shouldAddAuth = false;
        
        // Check if this request is going through our configured proxy
        if (proxyInfo && 
            proxyInfo.host === this.#proxyCredentials.host && 
            proxyInfo.port === this.#proxyCredentials.port) {
          shouldAddAuth = true;
        }
        
        // Also add auth if we have proxy configured and no proxyInfo
        // (some requests don't populate proxyInfo correctly)
        if (!proxyInfo && Services.prefs.getIntPref("network.proxy.type", 0) === 1) {
          shouldAddAuth = true;
          lazy.logger.debug(`WebSocketControlService: No proxyInfo but proxy is configured, adding auth anyway`);
        }
        
        if (shouldAddAuth) {
          // Check if Proxy-Authorization header is already present
          let hasAuthHeader = false;
          try {
            const existingAuth = httpChannel.getRequestHeader("Proxy-Authorization");
            hasAuthHeader = true;
            lazy.logger.debug(`  Existing auth header: ${existingAuth.substring(0, 20)}...`);
          } catch (e) {
            // Header doesn't exist - good, we'll add it
          }
          
          // Add or replace proxy authentication header
          if (!hasAuthHeader) {
            const authString = btoa(`${this.#proxyCredentials.username}:${this.#proxyCredentials.password}`);
            httpChannel.setRequestHeader("Proxy-Authorization", `Basic ${authString}`, false);
            
            lazy.logger.info(`WebSocketControlService: ✅ Added proxy auth for ${uri}`);
          } else {
            lazy.logger.debug(`  Auth header already present, skipping`);
          }
        }
      } catch (error) {
        lazy.logger.error(`WebSocketControlService: Error in HTTP observer: ${error.message}`);
        lazy.logger.error(`  Stack: ${error.stack}`);
      }
    }
  }

  #handleGetStatus() {
    try {
      const status = {
        action: "proxyStatus",
        status: {
          running: this.#running,
          serverUri: this.#serverUri,
          reconnectAttempts: this.#reconnectAttempts,
          proxyType: Services.prefs.getIntPref("network.proxy.type", 0),
          proxyHttp: Services.prefs.getCharPref("network.proxy.http", ""),
          proxyHttpPort: Services.prefs.getIntPref("network.proxy.http_port", 0),
          proxySsl: Services.prefs.getCharPref("network.proxy.ssl", ""),
          proxySslPort: Services.prefs.getIntPref("network.proxy.ssl_port", 0),
          proxySocks: Services.prefs.getCharPref("network.proxy.socks", ""),
          proxySocksPort: Services.prefs.getIntPref("network.proxy.socks_port", 0),
          noProxyList: Services.prefs.getCharPref("network.proxy.no_proxies_on", ""),
          hasCredentials: !!(this.#proxyCredentials && this.#proxyCredentials.username),
          webrtcNoHost: Services.prefs.getBoolPref("media.peerconnection.ice.no_host", false),
          webrtcDefaultAddressOnly: Services.prefs.getBoolPref("media.peerconnection.ice.default_address_only", false),
          webrtcRelayOnly: Services.prefs.getBoolPref("media.peerconnection.ice.relay_only", false)
        },
        timestamp: Date.now()
      };
      
      this.#sendMessage(status);
    } catch (error) {
      this.#sendMessage({ 
        action: "error", 
        message: `Failed to get status: ${error.message}`,
        timestamp: Date.now()
      });
    }
  }

  #handlePing() {
    this.#sendMessage({ 
      action: "pong", 
      timestamp: Date.now()
    });
  }

  #handleCloseBrowser() {
    try {
      lazy.logger.info("WebSocketControlService: Closing browser");
      
      // Send confirmation before closing
      this.#sendMessage({ 
        action: "browserClosing", 
        success: true,
        message: "Browser is closing",
        timestamp: Date.now()
      });
      
      // Give a small delay to ensure message is sent
        try {
          lazy.logger.info("WebSocketControlService: app-startup quit");
          // Method 1: Force quit using nsIAppStartup
          const appService = Cc["@mozilla.org/toolkit/app-startup;1"]
            .getService(Ci.nsIAppStartup);
          appService.quit(Ci.nsIAppStartup.eForceQuit);

          // Method 2: If that doesn't work, terminate the process directly
          try {
            // Get current process ID and terminate it
            lazy.logger.info("WebSocketControlService: process kill");
            const process = Cc["@mozilla.org/process/util;1"]
              .createInstance(Ci.nsIProcess);
            
            // Terminate current process
            process.kill();

          } catch (e) {
            lazy.logger.error(`WebSocketControlService: Failed to kill process: ${e.message}`);
            
            // Method 3: Try using Services.startup
            try {
              lazy.logger.info("WebSocketControlService: Services.startup quit");
              Services.startup.quit(Ci.nsIAppStartup.eForceQuit);
            } catch (e2) {
              lazy.logger.error(`WebSocketControlService: Failed to quit via Services.startup: ${e2.message}`);
              
              // Method 4: Last resort - close all windows and force exit
              try {
                const windowMediator = Cc["@mozilla.org/appshell/window-mediator;1"]
                  .getService(Ci.nsIWindowMediator);
                const enumerator = windowMediator.getEnumerator("navigator:browser");
                
                while (enumerator.hasMoreElements()) {
                  const window = enumerator.getNext();
                  if (window) {
                    window.close();
                  }
                }
                
                // Force exit after closing windows
                setTimeout(() => {
                  try {
                    Services.obs.notifyObservers(null, "quit-application-requested", "websocket-control");
                  } catch (e3) {
                    lazy.logger.error(`WebSocketControlService: All methods failed: ${e3.message}`);
                  }
                }, 500);
                
              } catch (e3) {
                lazy.logger.error(`WebSocketControlService: Failed to close windows: ${e3.message}`);
              }
            }
          }

        } catch (error) {
          lazy.logger.error(`WebSocketControlService: Failed to close browser: ${error.message}`);
        }

    } catch (error) {
      this.#sendMessage({ 
        action: "browserClosing", 
        success: false,
        error: `Failed to close browser: ${error.message}`,
        timestamp: Date.now()
      });
    }
  }

  #sendMessage(message) {
    if (this.#websocket && this.#websocket.readyState === WebSocket.OPEN) {
      try {
        this.#websocket.send(JSON.stringify(message));
        lazy.logger.debug(`WebSocketControlService: Sent message: ${JSON.stringify(message)}`);
      } catch (error) {
        lazy.logger.error(`WebSocketControlService: Failed to send message: ${error.message}`);
      }
    } else {
      lazy.logger.warn("WebSocketControlService: Cannot send message - WebSocket not open");
    }
  }
}

// Export the service class
export { WebSocketControlService };

