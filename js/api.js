// API client: auth, server-side state, and the AI proxy.
// All persistent data lives in the server's Postgres database; the browser
// keeps at most an in-memory copy for the current session.

const API_BASE = "/api";

let currentUser = null;

export function getUser() {
  return currentUser;
}

async function request(path, options = {}) {
  const opts = {
    method: options.method || "GET",
    credentials: "same-origin",
    headers: { "Accept": "application/json", ...(options.headers || {}) }
  };
  if (options.body !== undefined) {
    opts.headers["Content-Type"] = "application/json";
    opts.body = JSON.stringify(options.body);
  }
  const res = await fetch(API_BASE + path, opts);
  if (res.status === 401) {
    currentUser = null;
    showLoginOverlay();
    throw Object.assign(new Error("Not signed in"), { status: 401 });
  }
  if (!res.ok) {
    let detail = `HTTP ${res.status}`;
    try {
      const data = await res.json();
      if (data && data.detail) detail = data.detail;
    } catch { /* keep default */ }
    throw Object.assign(new Error(detail), { status: res.status });
  }
  if (res.status === 204) return null;
  const text = await res.text();
  return text ? JSON.parse(text) : null;
}

// --- auth ---

export async function checkAuth() {
  try {
    currentUser = await request("/auth/me");
    return currentUser;
  } catch {
    currentUser = null;
    return null;
  }
}

export async function login(username, password) {
  currentUser = await request("/auth/login", { method: "POST", body: { username, password } });
  // login returns {ok}; fetch identity
  currentUser = await request("/auth/me");
  return currentUser;
}

export async function register(username, password, displayName) {
  await request("/auth/register", {
    method: "POST",
    body: { username, password, display_name: displayName || "" }
  });
  currentUser = await request("/auth/me");
  return currentUser;
}

export async function logout() {
  try {
    await request("/auth/logout", { method: "POST" });
  } finally {
    currentUser = null;
  }
}

// --- state ---

export async function loadState() {
  return request("/state");
}

let saveTimer = null;
let pendingSaves = {};

// Debounced PUT so rapid UI interactions (tab switches, typing) don't spam the API
function queueSave(key, path, body) {
  pendingSaves[key] = { path, body };
  clearTimeout(saveTimer);
  saveTimer = setTimeout(async () => {
    const batch = pendingSaves;
    pendingSaves = {};
    for (const entry of Object.values(batch)) {
      try {
        await request(entry.path, { method: "PUT", body: entry.body });
      } catch (e) {
        console.error("[api] save failed:", e.message);
        if (window.showToast) window.showToast("Save failed: " + e.message, 4000);
      }
    }
  }, 350);
}

export function saveSettings(settings) {
  queueSave("settings", "/state/settings", { settings });
}

// Immediate (non-debounced) settings save; used when a save must land before
// a follow-up request (e.g. testing the provider connection right after saving).
export async function saveSettingsNow(settings) {
  clearTimeout(saveTimer);
  delete pendingSaves["settings"];
  await request("/state/settings", { method: "PUT", body: { settings } });
}

export function saveUi(uiPatch) {
  queueSave("ui", "/state/ui", { ui: uiPatch });
}

export function saveNotes(content) {
  queueSave("notes", "/state/notes", { content });
}

export function saveReview(review) {
  queueSave("review", "/state/review", { review });
}

export function saveTabs(tabs, activeTabId, nextTabId) {
  queueSave("tabs", "/state/tabs", { tabs, activeTabId, nextTabId });
}

export function savePrayerTabs(tabs, activePrayerTabId, nextPrayerTabId) {
  queueSave("prayertabs", "/state/prayer-tabs", { tabs, activePrayerTabId, nextPrayerTabId });
}

// Flush pending saves immediately (e.g. before page unload)
export function flushSaves() {
  clearTimeout(saveTimer);
  const batch = pendingSaves;
  pendingSaves = {};
  for (const entry of Object.values(batch)) {
    try {
      // keepalive so the request survives page unload
      fetch(API_BASE + entry.path, {
        method: "PUT",
        credentials: "same-origin",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(entry.body),
        keepalive: true
      }).catch(() => {});
    } catch { /* ignore */ }
  }
}

// --- legacy migration ---

export function gatherLegacyLocalData() {
  const keys = [
    "bibleCompanion_settings", "bibleCompanion_models", "bibleCompanion_tabs",
    "bibleCompanion_activeTabId", "bibleCompanion_nextTabId",
    "bibleCompanion_prayerTabs", "bibleCompanion_activePrayerTabId",
    "bibleCompanion_nextPrayerTabId", "bibleCompanion_prayerCompanion",
    "bibleCompanion_theme", "bibleCompanion_splitter", "bibleCompanion_notes",
    "bibleCompanion_reviewState", "bibleCompanion_aiCollapsed", "bibleCompanion_bibleCollapsed"
  ];
  const data = {};
  for (const k of keys) {
    const v = localStorage.getItem(k);
    if (v !== null) data[k] = v;
  }
  return data;
}

export function hasLegacyLocalData() {
  return Object.keys(gatherLegacyLocalData()).length > 0;
}

export function clearLegacyLocalData() {
  const data = gatherLegacyLocalData();
  for (const k of Object.keys(data)) localStorage.removeItem(k);
}

export async function migrateLegacy(data) {
  return request("/migrate-legacy", { method: "POST", body: data });
}

// --- AI proxy (keys stay server-side; the browser never sends them) ---

export function aiChat(requestBody, options = {}) {
  return fetch(API_BASE + "/ai/chat", {
    method: "POST",
    credentials: "same-origin",
    headers: { "Content-Type": "application/json", "Accept": "text/event-stream" },
    body: JSON.stringify(requestBody),
    signal: options.signal
  });
}

export function aiChatJson(requestBody, options = {}) {
  return fetch(API_BASE + "/ai/chat", {
    method: "POST",
    credentials: "same-origin",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(requestBody),
    signal: options.signal
  });
}

export async function refreshModels() {
  return request("/ai/models?refresh=1");
}

export async function getCachedModels() {
  return request("/ai/models");
}

export async function testProvider(providerId) {
  return request("/ai/test", { method: "POST", body: { providerId } });
}

// --- admin ---

export async function listUsers() {
  return request("/admin/users");
}

export async function createUser(username, password, displayName) {
  return request("/admin/users", {
    method: "POST",
    body: { username, password, display_name: displayName || "" }
  });
}

export async function resetUserPassword(userId, password) {
  return request(`/admin/users/${userId}/password`, { method: "POST", body: { password } });
}

export async function deleteUser(userId) {
  return request(`/admin/users/${userId}`, { method: "DELETE" });
}

// --- login overlay ---

function showLoginOverlay() {
  const overlay = document.getElementById("login-overlay");
  if (overlay) overlay.classList.add("active");
}

export function hideLoginOverlay() {
  const overlay = document.getElementById("login-overlay");
  if (overlay) overlay.classList.remove("active");
}

export function initLoginOverlay(onSuccess) {
  const form = document.getElementById("login-form");
  const registerBtn = document.getElementById("login-register-btn");
  const usernameInput = document.getElementById("login-username");
  const passwordInput = document.getElementById("login-password");
  const errorEl = document.getElementById("login-error");
  if (!form) return;

  let mode = "login";

  function setError(msg) {
    if (errorEl) errorEl.textContent = msg || "";
  }

  async function submit(e) {
    e.preventDefault();
    setError("");
    const username = usernameInput.value.trim();
    const password = passwordInput.value;
    if (!username || !password) {
      setError("Enter a username and password.");
      return;
    }
    try {
      if (mode === "login") {
        await login(username, password);
      } else {
        await register(username, password);
      }
      hideLoginOverlay();
      if (onSuccess) await onSuccess();
    } catch (err) {
      setError(err.message || "Sign-in failed.");
    }
  }

  form.addEventListener("submit", submit);
  if (registerBtn) {
    registerBtn.addEventListener("click", () => {
      mode = mode === "login" ? "register" : "login";
      registerBtn.textContent = mode === "login" ? "Create account" : "Sign in";
      setError("");
    });
  }
}

window.addEventListener("beforeunload", () => flushSaves());
