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
  if (res.status === 401 && !options.preserveAuthError) {
    currentUser = null;
    showLoginOverlay();
    throw Object.assign(new Error("Not signed in"), { status: 401 });
  }
  if (!res.ok) {
    let detail = `HTTP ${res.status}`;
    try {
      const data = await res.json();
      if (data && data.detail) {
        // pydantic validation errors arrive as an array of {msg, ...}
        detail = Array.isArray(data.detail)
          ? data.detail.map(d => (d && d.msg) || String(d)).join("; ")
          : data.detail;
      }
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
  const result = await request("/auth/login", { method: "POST", body: { username, password } });
  if (result.mfa_required) return result;
  // A normal login returns {ok}; fetch identity only after a session exists.
  currentUser = await request("/auth/me");
  return currentUser;
}

export async function loginMfa(challenge, code) {
  await request("/auth/login/mfa", { method: "POST", body: { challenge, code } });
  currentUser = await request("/auth/me");
  return currentUser;
}

export async function mfaEnroll() {
  return request("/auth/mfa/enroll", { method: "POST" });
}

export async function mfaVerify(code) {
  return request("/auth/mfa/verify", { method: "POST", body: { code } });
}

export async function mfaDisable(password) {
  return request("/auth/mfa/disable", { method: "POST", body: { password } });
}

export async function mfaRegenerateCodes(password) {
  return request("/auth/mfa/backup-codes/regenerate", { method: "POST", body: { password } });
}

export async function register(username, password, displayName) {
  await request("/auth/register", {
    method: "POST",
    body: { username, password, display_name: displayName || "" }
  });
  currentUser = await request("/auth/me");
  return currentUser;
}

export async function changePassword(currentPassword, newPassword) {
  return request("/auth/password", {
    method: "PUT",
    preserveAuthError: true,
    body: { current_password: currentPassword, new_password: newPassword }
  });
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

// Custom endpoints use only the top-level reasoning_effort field. Keep the
// session's accepted-level memory separate from the persisted global setting.
const THINKING_EFFORT_LADDER = ["none", "minimal", "low", "medium", "high", "xhigh", "max"];
const reasoningEffortMemory = new Map();
const REASONING_REJECTION = /reasoning_effort|reasoning|thinking_config|enable_thinking|invalid_reasoning_effort/i;

function normalizeThinkingEffort(value) {
  return THINKING_EFFORT_LADDER.includes(value) ? value : "medium";
}

function thinkingEffortForRequest(requestBody) {
  const configured = window.settings && window.settings.thinkingEffort;
  return normalizeThinkingEffort(configured);
}

function thinkingMemoryKey(requestBody) {
  return `${requestBody.providerId || ""}::${requestBody.model || ""}`;
}

function clampThinkingEffort(requested, supported) {
  if (supported.includes(requested)) return requested;
  if (requested === "none") {
    const graded = supported
      .filter(level => level !== "none")
      .sort((a, b) => THINKING_EFFORT_LADDER.indexOf(a) - THINKING_EFFORT_LADDER.indexOf(b));
    return graded.length ? graded[0] : null;
  }

  const requestedIndex = THINKING_EFFORT_LADDER.indexOf(requested);
  const weaker = supported
    .filter(level => level !== "none" && THINKING_EFFORT_LADDER.indexOf(level) < requestedIndex)
    .sort((a, b) => THINKING_EFFORT_LADDER.indexOf(a) - THINKING_EFFORT_LADDER.indexOf(b));
  // Omit when no weaker level exists: never escalate or disable an enabled request.
  return weaker.length ? weaker[weaker.length - 1] : null;
}

function withThinkingEffort(requestBody, effort) {
  const body = { ...requestBody };
  // Do not leak template/extra-body thinking mechanisms on custom routes.
  delete body.chat_template_kwargs;
  delete body.extra_body;
  delete body.enable_thinking;
  delete body.thinking_config;
  if (effort === null) delete body.reasoning_effort;
  else body.reasoning_effort = effort;
  return body;
}

function parseSupportedEfforts(errorText) {
  const supported = new Set();
  const ladderPattern = /\b(none|minimal|low|medium|high|xhigh|max)\b/gi;
  const arrayMatch = errorText.match(/(?:supported|accepted)(?:[_ ]levels?)?["']?\s*:\s*\[([^\]]*)\]/i);
  if (arrayMatch) {
    for (const match of arrayMatch[1].matchAll(ladderPattern)) supported.add(match[1].toLowerCase());
  }
  const textMatch = errorText.match(/supported[_ ]levels?\s*:\s*([^\n\r;]+)/i);
  if (textMatch) {
    for (const match of textMatch[1].matchAll(ladderPattern)) supported.add(match[1].toLowerCase());
  }
  const expectedMatch = errorText.match(/expected one of\s*:\s*([^\n\r;]+)/i);
  if (expectedMatch) {
    for (const match of expectedMatch[1].matchAll(ladderPattern)) supported.add(match[1].toLowerCase());
  }
  return [...supported].sort((a, b) => THINKING_EFFORT_LADDER.indexOf(a) - THINKING_EFFORT_LADDER.indexOf(b));
}

async function sendAiRequest(requestBody, options, headers) {
  const key = thinkingMemoryKey(requestBody);
  const requested = thinkingEffortForRequest(requestBody);
  const supported = reasoningEffortMemory.get(key);
  const effort = supported ? clampThinkingEffort(requested, supported) : requested;
  const init = body => ({
    method: "POST",
    credentials: "same-origin",
    headers,
    body: JSON.stringify(body),
    signal: options.signal
  });

  const response = await fetch(API_BASE + "/ai/chat", init(withThinkingEffort(requestBody, effort)));
  if (response.status !== 400) return response;

  let errorText;
  try {
    // Clone so a non-retryable 400 remains readable by the caller.
    errorText = await response.clone().text();
  } catch {
    return response;
  }
  if (!REASONING_REJECTION.test(errorText) || effort === null) return response;

  const accepted = parseSupportedEfforts(errorText);
  if (accepted.length) reasoningEffortMemory.set(key, accepted);
  const retryEffort = accepted.length ? clampThinkingEffort(requested, accepted) : null;
  return fetch(API_BASE + "/ai/chat", init(withThinkingEffort(requestBody, retryEffort)));
}

export function aiChat(requestBody, options = {}) {
  return sendAiRequest(requestBody, options, {
    "Content-Type": "application/json",
    "Accept": "text/event-stream"
  });
}

export function aiChatJson(requestBody, options = {}) {
  return sendAiRequest(requestBody, options, { "Content-Type": "application/json" });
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

export async function setUserAdmin(userId, isAdmin) {
  return request(`/admin/users/${userId}/admin`, { method: "PUT", body: { is_admin: !!isAdmin } });
}

export async function setUserMfaEnabled(userId, enabled) {
  return request(`/admin/users/${userId}/mfa`, { method: "PUT", body: { enabled: !!enabled } });
}

// --- registration toggle (admin) ---

export async function getRegistrationAllowed() {
  return request("/admin/registration");
}

export async function setRegistrationAllowed(allowed) {
  return request("/admin/registration", { method: "PUT", body: { allowed: !!allowed } });
}

// Public config (no auth); used by the login screen to decide whether to
// offer account creation. Plain fetch so a failure never triggers the 401 path.
export async function getPublicConfig() {
  try {
    const res = await fetch(API_BASE + "/public-config", { credentials: "same-origin" });
    if (!res.ok) return null;
    return await res.json();
  } catch {
    return null;
  }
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
  const submitBtn = document.getElementById("login-submit-btn");
  const usernameInput = document.getElementById("login-username");
  const passwordInput = document.getElementById("login-password");
  const confirmInput = document.getElementById("login-password-confirm");
  const usernameGroup = document.getElementById("login-username-group");
  const passwordGroup = document.getElementById("login-password-group");
  const confirmGroup = document.getElementById("login-confirm-group");
  const hintEl = document.getElementById("login-password-hint");
  const errorEl = document.getElementById("login-error");
  const mfaGroup = document.getElementById("login-mfa-group");
  const mfaCodeInput = document.getElementById("login-mfa-code");
  const mfaLabel = document.getElementById("login-mfa-label");
  const mfaHint = document.getElementById("login-mfa-hint");
  const backupToggle = document.getElementById("login-backup-toggle");
  if (!form) return;

  const MIN_PASSWORD = 15;
  let mode = "login";
  let challenge = null;
  let backupMode = false;

  function setMessage(msg, kind) {
    if (!errorEl) return;
    errorEl.textContent = msg || "";
    errorEl.className = "status-message" + (kind ? " " + kind : "");
  }

  function updateMfaInput() {
    if (!mfaCodeInput) return;
    mfaCodeInput.inputMode = backupMode ? "none" : "numeric";
    mfaCodeInput.autocomplete = backupMode ? "off" : "one-time-code";
    mfaCodeInput.maxLength = backupMode ? 9 : 6;
    if (backupMode) mfaCodeInput.removeAttribute("pattern");
    else mfaCodeInput.setAttribute("pattern", "[0-9]*");
    mfaCodeInput.placeholder = backupMode ? "abcd-1234" : "123456";
    if (mfaLabel) mfaLabel.textContent = backupMode ? "Backup code" : "Verification code";
    if (mfaHint) {
      mfaHint.textContent = backupMode
        ? "Enter one of your one-time backup codes."
        : "Enter the 6-digit code from your authenticator app.";
    }
    if (backupToggle) {
      backupToggle.textContent = backupMode ? "Use a verification code instead" : "Use a backup code instead";
    }
  }

  function setMode(next) {
    mode = next;
    const registering = mode === "register";
    const mfaMode = mode === "mfa";
    if (usernameGroup) usernameGroup.classList.toggle("hidden", mfaMode);
    if (passwordGroup) passwordGroup.classList.toggle("hidden", mfaMode);
    if (confirmGroup) confirmGroup.classList.toggle("hidden", !registering || mfaMode);
    if (mfaGroup) mfaGroup.classList.toggle("hidden", !mfaMode);
    if (hintEl) hintEl.style.display = registering ? "" : "none";
    if (submitBtn) submitBtn.textContent = registering ? "Register" : (mfaMode ? "Verify" : "Sign in");
    if (registerBtn) {
      registerBtn.classList.toggle("hidden", mfaMode);
      registerBtn.textContent = registering ? "Cancel" : "Create account";
    }
    if (passwordInput) passwordInput.autocomplete = registering ? "new-password" : "current-password";
    if (confirmInput) confirmInput.value = "";
    if (mfaMode) {
      challenge = challenge || null;
      mfaCodeInput.value = "";
      backupMode = false;
      updateMfaInput();
      mfaCodeInput.focus();
    } else {
      challenge = null;
    }
    setMessage("");
  }

  async function submit(e) {
    e.preventDefault();
    setMessage("");

    if (mode === "mfa") {
      const code = mfaCodeInput.value.trim();
      if (!challenge || !code) {
        setMessage("Enter your verification or backup code.", "error");
        return;
      }
      if (!backupMode && !/^\d{6}$/.test(code)) {
        setMessage("Enter a 6-digit verification code.", "error");
        return;
      }
      try {
        await loginMfa(challenge, code);
        hideLoginOverlay();
        if (onSuccess) await onSuccess();
      } catch (err) {
        setMessage(err.message || "Invalid code", "error");
      }
      return;
    }

    const username = usernameInput.value.trim();
    const password = passwordInput.value;
    if (!username || !password) {
      setMessage("Enter a username and password.", "error");
      return;
    }

    if (mode === "register") {
      if (password.length < MIN_PASSWORD) {
        setMessage(`Password must be at least ${MIN_PASSWORD} characters.`, "error");
        return;
      }
      if (password !== confirmInput.value) {
        setMessage("Passwords don't match.", "error");
        return;
      }
    }

    try {
      if (mode === "login") {
        const result = await login(username, password);
        if (result && result.mfa_required) {
          challenge = result.challenge;
          setMode("mfa");
          setMessage("Password accepted. Enter your verification code.", "success");
          return;
        }
      } else {
        await register(username, password);
        setMessage("Account created successfully. Signing you in\u2026", "success");
        // Brief pause so the confirmation is visible before the app takes over
        await new Promise(r => setTimeout(r, 1200));
      }
      hideLoginOverlay();
      if (onSuccess) await onSuccess();
    } catch (err) {
      setMessage(err.message || "Sign-in failed.", "error");
    }
  }

  form.addEventListener("submit", submit);
  if (registerBtn) {
    registerBtn.addEventListener("click", () => {
      setMode(mode === "login" ? "register" : "login");
    });
  }
  if (backupToggle) {
    backupToggle.addEventListener("click", () => {
      backupMode = !backupMode;
      mfaCodeInput.value = "";
      updateMfaInput();
      mfaCodeInput.focus();
      setMessage("");
    });
  }
  setMode("login");

  // Hide account creation when the admin has disabled registration.
  getPublicConfig().then(cfg => {
    if (cfg && cfg.allow_registration === false && registerBtn) {
      registerBtn.style.display = "none";
      if (mode === "register") setMode("login");
    }
  });
}

window.addEventListener("beforeunload", () => flushSaves());
