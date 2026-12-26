// Settings modal and server-backed persistence.
// All settings (including provider API keys) live in the server database;
// the browser only ever sees providers with keys masked (hasKey flag).

import * as api from "./api.js?v=23";

const DEFAULT_SETTINGS = {
  providers: [],
  activeProviderId: null,
  prayerSignature: "\u2014 Bible Companion",
  emailGreeting: "",
  emailSubject: "Prayer List",
  commentaryModel: null,
  commentaryVerbosity: "normal",
  thinkingEffort: "medium",
  copyIncludeVersion: false,
  copyIncludeReference: false
};

const THINKING_EFFORT_LEVELS = ["none", "minimal", "low", "medium", "high", "xhigh", "max"];

function normalizeThinkingEffort(value) {
  return THINKING_EFFORT_LEVELS.includes(value) ? value : "medium";
}

let settings = JSON.parse(JSON.stringify(DEFAULT_SETTINGS));

// Server-side model lists: [{providerId, providerName, models: [...]}]
let serverModelLists = [];

function migrateOldSettings(oldSettings) {
  if (!oldSettings || !oldSettings.endpoint) return null;
  if (Array.isArray(oldSettings.providers)) {
    return {
      ...oldSettings,
      providers: oldSettings.providers.map(p => ({
        ...p,
        primaryModel: p.primaryModel || p.model || "gpt-4o",
        supportModel: p.supportModel ?? null
      }))
    };
  }
  return {
    providers: [{
      id: "default",
      name: "Default Provider",
      endpoint: oldSettings.endpoint,
      apiKey: oldSettings.apiKey || "",
      primaryModel: oldSettings.model || "gpt-4o",
      supportModel: null
    }],
    activeProviderId: "default",
    prayerSignature: oldSettings.prayerSignature || "\u2014 Bible Companion"
  };
}

function migrateModelsToSettings(data) {
  if (!data || !Array.isArray(data.providers)) return data;
  let commentaryModel = null;
  let prayerModel = null;
  for (const p of data.providers) {
    if (p.primaryModel || p.model) {
      const modelId = p.primaryModel || p.model;
      commentaryModel = p.id + "::" + modelId;
    }
    if (p.supportModel && p.supportModel.model) {
      const primary = p.primaryModel || p.model;
      if (p.supportModel.model !== primary) {
        prayerModel = p.id + "::" + p.supportModel.model;
      }
    }
    delete p.primaryModel;
    delete p.supportModel;
    delete p.model;
  }
  return {
    ...data,
    commentaryModel: commentaryModel || data.commentaryModel || prayerModel || null
  };
}

function isNewFormat(data) {
  // A providers array (even empty) marks the new shape: a fresh account that
  // hasn't added a provider yet stores providers: [], and requiring length > 0
  // made migrateOldSettings discard its whole settings blob.
  return data && Array.isArray(data.providers);
}

function hasNewModelFields(data) {
  return data && data.commentaryModel !== undefined;
}

// Users enter a simple base URL like http://192.168.1.229:8080/v1.
function normalizeEndpoint(input) {
  if (!input) return "";
  let url = String(input).trim();
  if (!url) return "";
  if (!/^https?:\/\//i.test(url)) url = `https://${url}`;
  url = url.replace(/\/+$/, "");
  url = url.replace(/\/(chat\/)?completions$/i, "");
  if (!/\/v\d+$/.test(url)) url += "/v1";
  return url;
}

window.loadSettings = function(s) {
  if (s && !isNewFormat(s)) {
    s = migrateOldSettings(s);
  }
  if (s && isNewFormat(s) && !hasNewModelFields(s)) {
    s = migrateModelsToSettings(s);
  }
  settings = s ? normalizeProviderEndpoints(s) : JSON.parse(JSON.stringify(DEFAULT_SETTINGS));
  settings.thinkingEffort = normalizeThinkingEffort(settings.thinkingEffort);
  settings.copyIncludeVersion = !!settings.copyIncludeVersion;
  settings.copyIncludeReference = !!settings.copyIncludeReference;
  window.settings = settings;
};

function normalizeProviderEndpoints(s) {
  if (Array.isArray(s.providers)) {
    s.providers = s.providers.map(p => ({ ...p, endpoint: normalizeEndpoint(p.endpoint) }));
  }
  return s;
}

export function getSettings() {
  return { ...settings };
}

export function getActiveProvider() {
  return getProviderById(settings.activeProviderId) || settings.providers[0] || null;
}

export function getProviderById(id) {
  return settings.providers.find(p => p.id === id) || null;
}

export function getPrayerSignature() {
  return settings.prayerSignature || "\u2014 Bible Companion";
}

export function setPrayerSignature(val) {
  settings.prayerSignature = val ?? "\u2014 Bible Companion";
  persistSettings();
}

export function getEmailSubject() {
  return settings.emailSubject || "Prayer List";
}

export function setEmailSubject(val) {
  settings.emailSubject = val ?? "Prayer List";
  persistSettings();
}

export function getEmailGreeting() {
  return settings.emailGreeting || "";
}

export function setEmailGreeting(val) {
  settings.emailGreeting = val ?? "";
  persistSettings();
}

export function getCommentaryModel() {
  if (!settings.commentaryModel) return null;
  const parts = settings.commentaryModel.split("::");
  const providerId = parts[0];
  const modelId = parts.slice(1).join("::");
  const provider = getProviderById(providerId);
  return provider ? { providerId, modelId, provider } : null;
}

export function setCommentaryModel(value) {
  settings.commentaryModel = value || null;
  persistSettings();
}

export function getCommentaryVerbosity() {
  return settings.commentaryVerbosity || "normal";
}

export function setCommentaryVerbosity(value) {
  settings.commentaryVerbosity = value;
  persistSettings();
}

export function getThinkingEffort() {
  return normalizeThinkingEffort(settings.thinkingEffort);
}

export function setThinkingEffort(value, persist = true) {
  settings.thinkingEffort = normalizeThinkingEffort(value);
  // The header is a session-only control; the Settings pane persists by default.
  if (persist) persistSettings();
}

// Copy suffix prefs (Settings > General > Copy), consumed by copySelectedVerses.
export function getCopySettings() {
  return {
    copyIncludeVersion: !!settings.copyIncludeVersion,
    copyIncludeReference: !!settings.copyIncludeReference
  };
}

export function setCopyIncludeVersion(value) {
  settings.copyIncludeVersion = !!value;
  persistSettings();
}

export function setCopyIncludeReference(value) {
  settings.copyIncludeReference = !!value;
  persistSettings();
}

function persistSettings() {
  window.settings = settings;
  api.saveSettings(settings);
}

// --- model lists (server-side cache) ---

export async function loadModelLists(refresh = false) {
  try {
    serverModelLists = refresh ? await api.refreshModels() : await api.getCachedModels();
  } catch (e) {
    console.warn("[settings] Could not load model lists:", e.message);
    serverModelLists = [];
  }
  return serverModelLists;
}

export function buildAggregatedModelList() {
  const result = [];
  for (const entry of serverModelLists) {
    const provider = getProviderById(entry.providerId);
    if (!provider) continue;
    for (const modelId of entry.models || []) {
      result.push({
        providerId: entry.providerId,
        providerName: entry.providerName || provider.name,
        modelId,
        displayName: (entry.providerName || provider.name) + " / " + modelId
      });
    }
  }
  return result;
}

function showToast(message, duration) {
  duration = duration || 2500;
  const toast = document.getElementById("toast-notification");
  if (!toast) return;
  toast.textContent = message;
  toast.classList.add("visible");
  clearTimeout(toast._timeout);
  toast._timeout = setTimeout(() => {
    toast.classList.remove("visible");
  }, duration);
}

// --- export / import (server state) ---

async function exportAllData() {
  try {
    const state = await api.loadState();
    const blob = new Blob([JSON.stringify(state, null, 2)], { type: "application/json" });
    const url = URL.createObjectURL(blob);
    const a = document.createElement("a");
    const ts = new Date().toISOString().replace(/[:.]/g, "-").slice(0, 19);
    a.href = url;
    a.download = `bible-companion-backup-${ts}.json`;
    document.body.appendChild(a);
    a.click();
    document.body.removeChild(a);
    URL.revokeObjectURL(url);
  } catch (e) {
    showToast("Export failed: " + e.message, 4000);
  }
}

async function importAllData(file) {
  const text = await file.text();
  let data;
  try {
    data = JSON.parse(text);
  } catch {
    throw new Error("Could not parse the backup file.");
  }
  if (typeof data !== "object" || Array.isArray(data)) {
    throw new Error("Invalid backup file format.");
  }
  const imported = [];
  if (data.settings) {
    await api.saveSettings(data.settings);
    imported.push("settings");
  }
  if (data.ui) {
    await api.saveUi(data.ui);
    imported.push("ui");
  }
  if (typeof data.notes === "string") {
    await api.saveNotes(data.notes);
    imported.push("notes");
  }
  if (data.review && typeof data.review === "object") {
    await api.saveReview(data.review);
    imported.push("review");
  }
  if (data.tabs && Array.isArray(data.tabs.tabs)) {
    await api.saveTabs(data.tabs.tabs, data.tabs.activeTabId, data.tabs.nextTabId);
    imported.push("tabs");
  }
  if (data.prayerTabs && Array.isArray(data.prayerTabs.tabs)) {
    await api.savePrayerTabs(data.prayerTabs.tabs, data.prayerTabs.activePrayerTabId, data.prayerTabs.nextPrayerTabId);
    imported.push("prayerTabs");
  }
  return imported;
}

// --- provider CRUD (in-memory + debounced server save) ---

function addProvider(data) {
  const id = data.id || `provider_${Date.now()}`;
  const provider = {
    id,
    name: data.name || "",
    endpoint: normalizeEndpoint(data.endpoint) || "",
    apiKey: data.apiKey || "",
    hasKey: false
  };
  settings.providers.push(provider);
  settings.activeProviderId = id;
  persistSettings();
  return provider;
}

function deleteProvider(id) {
  if (settings.providers.length <= 1) return false;
  const idx = settings.providers.findIndex(p => p.id === id);
  if (idx === -1) return false;
  settings.providers.splice(idx, 1);
  if (settings.activeProviderId === id) {
    settings.activeProviderId = settings.providers[0]?.id || null;
  }
  persistSettings();
  return true;
}

function updateProvider(id, data) {
  const provider = getProviderById(id);
  if (!provider) return false;
  if (data.endpoint !== undefined) provider.endpoint = normalizeEndpoint(data.endpoint);
  if (data.apiKey !== undefined && data.apiKey !== "") {
    // Only overwrite the stored key when the user actually typed a new one;
    // an empty value means "keep the server-side key".
    provider.apiKey = data.apiKey;
    provider.hasKey = true;
  }
  if (data.name !== undefined) provider.name = data.name;
  persistSettings();
  return true;
}

function setActiveProvider(id) {
  if (getProviderById(id)) {
    settings.activeProviderId = id;
    persistSettings();
  }
}

// --- settings modal ---

function populateModelDropdowns() {
  const aggregated = buildAggregatedModelList();
  const commentarySelect = document.getElementById("commentary-model-select");
  const thinkingEffortSelect = document.getElementById("thinking-effort-select");
  if (thinkingEffortSelect) thinkingEffortSelect.value = getThinkingEffort();
  if (!commentarySelect) return;

  commentarySelect.innerHTML = '<option value="">-- Select a model --</option>';
  for (const m of aggregated) {
    const opt = document.createElement("option");
    opt.value = m.providerId + "::" + m.modelId;
    opt.textContent = m.displayName;
    commentarySelect.appendChild(opt);
  }
  commentarySelect.value = settings.commentaryModel || "";
}

function initSettingsModal() {
  const modal = document.getElementById("settings-modal");
  if (!modal) return;
  const openBtn = document.getElementById("settings-btn");
  const closeBtn = document.getElementById("close-settings");
  const overlay = modal.querySelector(".modal-overlay");
  const form = document.getElementById("settings-form");
  const resetBtn = document.getElementById("reset-settings");
  const prayerSignatureInput = document.getElementById("prayer-signature-input");
  const emailGreetingInput = document.getElementById("email-greeting-input");
  const emailSubjectInput = document.getElementById("email-subject-input");

  const providerNameInput = document.getElementById("provider-name");
  const endpointInput = document.getElementById("endpoint-url");
  const apiKeyInput = document.getElementById("api-key");
  const themeSelect = document.getElementById("theme-select");
  const statusEl = document.getElementById("connection-status");
  const addProviderBtn = document.getElementById("add-provider-btn");
  const deleteProviderBtn = document.getElementById("delete-provider-btn");
  const providerListEl = document.getElementById("settings-provider-list");
  const contextNameEl = document.getElementById("settings-context-name");
  const contextEndpointEl = document.getElementById("settings-context-endpoint");
  const commentarySelect = document.getElementById("commentary-model-select");
  const thinkingEffortSelect = document.getElementById("thinking-effort-select");
  const refreshAllBtn = document.getElementById("refresh-all-models-btn");
  const copyVersionInput = document.getElementById("copy-include-version");
  const copyReferenceInput = document.getElementById("copy-include-reference");

  function renderSettingsSidebar() {
    const navItems = modal.querySelectorAll(".settings-nav-item");
    navItems.forEach(item => {
      item.addEventListener("click", () => {
        switchSettingsPane(item.dataset.settingsPane);
      });
    });
  }

  function switchSettingsPane(paneName) {
    modal.querySelectorAll(".settings-nav-item").forEach(btn => {
      btn.classList.toggle("active", btn.dataset.settingsPane === paneName);
    });
    modal.querySelectorAll(".settings-pane").forEach(pane => {
      pane.classList.toggle("active", pane.dataset.settingsPane === paneName);
    });
    if (paneName === "models") {
      populateModelDropdowns();
    }
    if (paneName === "account") {
      renderAccountPane();
    }
    if (paneName === "users") {
      renderUsersPane();
    }
  }

  function populateProviderList() {
    if (!providerListEl) return;
    providerListEl.innerHTML = "";
    if (settings.providers.length === 0) {
      const placeholder = document.createElement("p");
      placeholder.className = "settings-no-providers";
      placeholder.textContent = "No providers configured.";
      providerListEl.appendChild(placeholder);
      return;
    }
    for (const p of settings.providers) {
      const card = document.createElement("div");
      card.className = "settings-provider-card" + (p.id === settings.activeProviderId ? " active" : "");
      card.textContent = p.name;
      card.addEventListener("click", () => {
        setActiveProvider(p.id);
        populateProviderList();
        populateProviderForm(p);
        if (window.updateProviderStatus) window.updateProviderStatus();
      });
      providerListEl.appendChild(card);
    }
  }

  function updateContextCard(provider) {
    if (!contextNameEl || !contextEndpointEl) return;
    contextNameEl.textContent = provider ? provider.name : "";
    contextEndpointEl.textContent = provider ? provider.endpoint : "";
  }

  function getSelectedProvider() {
    return getProviderById(settings.activeProviderId);
  }

  function populateProviderForm(provider) {
    if (!provider) return;
    providerNameInput.value = provider.name;
    endpointInput.value = provider.endpoint;
    if (provider.hasKey || provider.apiKey) {
      apiKeyInput.value = "";
      apiKeyInput.placeholder = "\u2022\u2022\u2022\u2022\u2022\u2022\u2022\u2022 (key stored on server)";
      apiKeyInput.dataset.hasKey = "true";
    } else {
      apiKeyInput.value = "";
      apiKeyInput.placeholder = "sk-...";
      apiKeyInput.dataset.hasKey = "false";
    }
    updateContextCard(provider);
  }

  function updateDeleteButtonState() {
    deleteProviderBtn.disabled = settings.providers.length <= 1;
  }

  function openModal() {
    const active = getActiveProvider();
    populateProviderList();
    populateProviderForm(active);
    statusEl.className = "status-message";
    statusEl.textContent = "";
    themeSelect.value = window.getCurrentTheme ? window.getCurrentTheme() : "light";
    prayerSignatureInput.value = getPrayerSignature();
    if (emailGreetingInput) emailGreetingInput.value = getEmailGreeting();
    if (emailSubjectInput) emailSubjectInput.value = getEmailSubject();
    if (copyVersionInput) copyVersionInput.checked = !!settings.copyIncludeVersion;
    if (copyReferenceInput) copyReferenceInput.checked = !!settings.copyIncludeReference;
    updateDeleteButtonState();
    switchSettingsPane("general");
    modal.classList.add("active");
    if (window.updateProviderStatus) window.updateProviderStatus();
    // Re-evaluate account pane visibility now that the user is known
    initAccountPane();
  }

  function closeModal() {
    modal.classList.remove("active");
  }

  function setStatus(message, type) {
    statusEl.textContent = message;
    statusEl.className = `status-message ${type}`;
  }

  // --- Event Listeners ---

  openBtn.addEventListener("click", openModal);
  closeBtn.addEventListener("click", closeModal);
  overlay.addEventListener("click", closeModal);

  modal.addEventListener("keydown", (e) => {
    if (e.key === "Escape") closeModal();
  });

  themeSelect.addEventListener("change", () => {
    const theme = themeSelect.value;
    api.saveUi({ theme });
    if (window.applyTheme) window.applyTheme(theme);
  });

  apiKeyInput.addEventListener("input", () => {
    apiKeyInput.dataset.hasKey = "false";
  });

  commentarySelect.addEventListener("change", () => {
    setCommentaryModel(commentarySelect.value || null);
    if (window.updateProviderStatus) window.updateProviderStatus();
  });

  if (thinkingEffortSelect) {
    thinkingEffortSelect.addEventListener("change", () => {
      setThinkingEffort(thinkingEffortSelect.value);
      if (window.updateProviderStatus) window.updateProviderStatus();
    });
  }

  if (copyVersionInput) {
    copyVersionInput.addEventListener("change", () => {
      setCopyIncludeVersion(copyVersionInput.checked);
    });
  }

  if (copyReferenceInput) {
    copyReferenceInput.addEventListener("change", () => {
      setCopyIncludeReference(copyReferenceInput.checked);
    });
  }

  refreshAllBtn.addEventListener("click", async () => {
    setStatus("Fetching models from all providers...", "");
    refreshAllBtn.disabled = true;
    try {
      const lists = await loadModelLists(true);
      const totalModels = lists.reduce((n, l) => n + (l.models ? l.models.length : 0), 0);
      const failures = lists.filter(l => !l.models || l.models.length === 0).length;
      populateModelDropdowns();
      if (window.refreshHeaderModelSelect) window.refreshHeaderModelSelect();
      if (failures === lists.length && lists.length > 0) {
        setStatus("Could not fetch models from any provider.", "error");
      } else {
        setStatus(`Found ${totalModels} models across ${lists.length - failures} provider(s).`, "success");
      }
    } finally {
      refreshAllBtn.disabled = false;
    }
  });

  addProviderBtn.addEventListener("click", () => {
    const newProvider = addProvider({});
    populateProviderList();
    populateProviderForm(newProvider);
    updateDeleteButtonState();
    setStatus("New provider added. Fill in the details and save.", "success");
    if (window.updateProviderStatus) window.updateProviderStatus();
  });

  deleteProviderBtn.addEventListener("click", () => {
    const provider = getSelectedProvider();
    if (!provider) return;
    if (settings.providers.length <= 1) {
      setStatus("Cannot delete the last provider.", "error");
      return;
    }
    deleteProvider(provider.id);
    populateProviderList();
    const newActive = getActiveProvider();
    populateProviderForm(newActive);
    updateDeleteButtonState();
    setStatus(`Provider "${provider.name}" deleted.`, "success");
    if (window.updateProviderStatus) window.updateProviderStatus();
  });

  resetBtn.addEventListener("click", () => {
    settings = JSON.parse(JSON.stringify(DEFAULT_SETTINGS));
    persistSettings();
    populateProviderList();
    const active = getActiveProvider();
    populateProviderForm(active);
    updateDeleteButtonState();
    if (prayerSignatureInput) prayerSignatureInput.value = getPrayerSignature();
    if (emailGreetingInput) emailGreetingInput.value = getEmailGreeting();
    if (emailSubjectInput) emailSubjectInput.value = getEmailSubject();
    if (copyVersionInput) copyVersionInput.checked = !!settings.copyIncludeVersion;
    if (copyReferenceInput) copyReferenceInput.checked = !!settings.copyIncludeReference;
    populateModelDropdowns();
    if (window.updateProviderStatus) window.updateProviderStatus();
    setStatus("Settings reset to defaults.", "success");
  });

  const exportBtn = document.getElementById("export-data-btn");
  const importBtn = document.getElementById("import-data-btn");
  const importStatus = document.getElementById("import-status");

  if (exportBtn) {
    exportBtn.addEventListener("click", exportAllData);
  }

  if (importBtn) {
    importBtn.addEventListener("click", () => {
      const input = document.createElement("input");
      input.type = "file";
      input.accept = ".json,application/json";
      input.onchange = async (e) => {
        const file = e.target.files[0];
        if (!file) return;
        importStatus.textContent = "Importing...";
        importStatus.className = "status-message";
        try {
          const imported = await importAllData(file);
          if (importStatus) {
            importStatus.textContent = `Imported ${imported.length} data sections. Reloading...`;
            importStatus.className = "status-message success";
          }
          setTimeout(() => location.reload(), 1200);
        } catch (err) {
          if (importStatus) {
            importStatus.textContent = err.message;
            importStatus.className = "status-message error";
          }
        }
      };
      input.click();
    });
  }

  form.addEventListener("submit", async (e) => {
    e.preventDefault();

    const newEndpoint = normalizeEndpoint(endpointInput.value);
    endpointInput.value = newEndpoint;

    if (!newEndpoint) {
      setStatus("Endpoint URL is required.", "error");
      endpointInput.focus();
      return;
    }

    let provider = getSelectedProvider();
    if (!provider && newEndpoint) {
      // First-run setup: no provider exists yet, so create one from the form
      provider = addProvider({
        name: providerNameInput.value.trim(),
        endpoint: newEndpoint,
        apiKey: ""
      });
    }
    if (provider) {
      updateProvider(provider.id, {
        name: providerNameInput.value.trim() || "Unnamed Provider",
        endpoint: newEndpoint,
        apiKey: apiKeyInput.value.trim() // empty = keep the server-side key
      });
    }

    setStatus("Testing connection...", "");
    try {
      // Flush the debounced settings save first so the test sees the new endpoint/key
      await api.saveSettingsNow(settings);
      const result = await api.testProvider(provider ? provider.id : null);
      if (result.ok) {
        setStatus(`Settings saved. Connection successful (${result.count} models available).`, "success");
        loadModelLists(false).then(populateModelDropdowns);
      } else {
        setStatus("Settings saved, but the endpoint could not be reached or rejected the key.", "warning");
      }
    } catch (err) {
      setStatus("Settings saved, but the connection test failed: " + err.message, "warning");
    }
    showToast("Settings saved.");
    if (window.updateProviderStatus) window.updateProviderStatus();
    if (prayerSignatureInput) {
      setPrayerSignature(prayerSignatureInput.value.trim());
      if (window.updatePrayerSignatureDisplay) window.updatePrayerSignatureDisplay();
    }
    if (emailGreetingInput) setEmailGreeting(emailGreetingInput.value);
    if (emailSubjectInput) setEmailSubject(emailSubjectInput.value.trim());
  });

  renderSettingsSidebar();
  initAccountPane();
}

// --- account and users panes ---

const MIN_PASSWORD_LENGTH = 15;
let accountPaneBound = false;
let registrationToggleBound = false;
let adminCreateFormBound = false;
let mfaPaneBound = false;
let passwordChangeBound = false;
let mfaBackupCodes = [];

function initAccountPane() {
  const pane = document.querySelector('[data-settings-pane="account"]');
  if (!pane) return;
  const navItem = document.querySelector('[data-settings-pane="account"].settings-nav-item');

  const user = api.getUser();
  if (!user) return;
  if (navItem) navItem.style.display = "";

  const usersNavItem = document.querySelector('[data-settings-pane="users"].settings-nav-item');
  if (usersNavItem) usersNavItem.style.display = user.is_admin ? "" : "none";

  const whoEl = document.getElementById("account-who");
  if (whoEl) {
    whoEl.textContent = `Signed in as ${user.display_name || user.username}${user.is_admin ? " (admin)" : ""}`;
  }
  const logoutBtn = document.getElementById("account-logout-btn");
  if (logoutBtn && !accountPaneBound) {
    accountPaneBound = true;
    logoutBtn.addEventListener("click", async () => {
      api.flushSaves();
      await api.logout();
      location.reload();
    });
  }
}

function setMfaActionStatus(message, kind = "") {
  const el = document.getElementById("mfa-action-status");
  if (!el) return;
  el.textContent = message || "";
  el.className = "status-message" + (kind ? " " + kind : "");
}

function setPasswordChangeStatus(message, kind = "") {
  const el = document.getElementById("change-password-status");
  if (!el) return;
  el.textContent = message || "";
  el.className = "status-message" + (kind ? " " + kind : "");
}

function bindPasswordChangeForm() {
  const button = document.getElementById("change-password-btn");
  if (!button || passwordChangeBound) return;
  passwordChangeBound = true;
  button.addEventListener("click", async () => {
    const currentEl = document.getElementById("change-current-password");
    const newEl = document.getElementById("change-new-password");
    const confirmEl = document.getElementById("change-confirm-password");
    const current = currentEl.value;
    const newPassword = newEl.value;
    const confirm = confirmEl.value;
    setPasswordChangeStatus("");

    if (!current || !newPassword || !confirm) {
      setPasswordChangeStatus("Enter your current password, new password, and confirmation.", "error");
      return;
    }
    if (newPassword.length < MIN_PASSWORD_LENGTH) {
      setPasswordChangeStatus(`Password must be at least ${MIN_PASSWORD_LENGTH} characters.`, "error");
      return;
    }
    if (newPassword !== confirm) {
      setPasswordChangeStatus("New passwords don't match.", "error");
      return;
    }
    if (newPassword === current) {
      setPasswordChangeStatus("New password must be different from the current password.", "error");
      return;
    }

    button.disabled = true;
    try {
      await api.changePassword(current, newPassword);
      currentEl.value = "";
      newEl.value = "";
      confirmEl.value = "";
      setPasswordChangeStatus("Password changed. Other sessions have been signed out.", "success");
    } catch (e) {
      setPasswordChangeStatus(e.message || "Could not change password.", "error");
    } finally {
      button.disabled = false;
    }
  });
}

function showMfaBackupCodes(codes) {
  mfaBackupCodes = Array.isArray(codes) ? codes : [];
  const container = document.getElementById("mfa-backup-codes");
  const list = document.getElementById("mfa-backup-code-list");
  if (!container || !list) return;
  list.innerHTML = "";
  for (const code of mfaBackupCodes) {
    const item = document.createElement("li");
    item.textContent = code;
    list.appendChild(item);
  }
  container.classList.remove("hidden");
}

function bindMfaPane() {
  if (mfaPaneBound) return;
  const enableBtn = document.getElementById("mfa-enable-btn");
  const verifyBtn = document.getElementById("mfa-verify-btn");
  const disableBtn = document.getElementById("mfa-disable-btn");
  const regenerateBtn = document.getElementById("mfa-regenerate-btn");
  const copyBtn = document.getElementById("mfa-copy-backup-btn");
  if (!enableBtn) return;
  mfaPaneBound = true;

  enableBtn.addEventListener("click", async () => {
    try {
      const enrollment = await api.mfaEnroll();
      const enrollmentEl = document.getElementById("mfa-enrollment");
      enrollmentEl.classList.remove("hidden");
      document.getElementById("mfa-qr").innerHTML = enrollment.qr_svg;
      document.getElementById("mfa-secret").textContent = enrollment.secret;
      document.getElementById("mfa-verify-code").value = "";
      document.getElementById("mfa-backup-codes").classList.add("hidden");
      setMfaActionStatus("Scan the QR code or enter the manual secret in your authenticator app.", "success");
    } catch (e) {
      setMfaActionStatus(e.message || "Could not start enrollment.", "error");
    }
  });

  verifyBtn.addEventListener("click", async () => {
    const input = document.getElementById("mfa-verify-code");
    const code = input.value.trim();
    if (!/^\d{6}$/.test(code)) {
      setMfaActionStatus("Enter a 6-digit verification code.", "error");
      return;
    }
    try {
      const result = await api.mfaVerify(code);
      const user = api.getUser();
      if (user) user.mfa_enabled = true;
      showMfaBackupCodes(result.backup_codes);
      renderMfaPane(user);
      setMfaActionStatus("Two-factor authentication enabled. Save the backup codes shown once.", "success");
    } catch (e) {
      setMfaActionStatus(e.message || "Could not verify the code.", "error");
    }
  });

  disableBtn.addEventListener("click", async () => {
    const password = document.getElementById("mfa-password").value;
    if (!password) {
      setMfaActionStatus("Enter your password to confirm disabling two-factor authentication.", "error");
      return;
    }
    try {
      await api.mfaDisable(password);
      const user = api.getUser();
      if (user) user.mfa_enabled = false;
      document.getElementById("mfa-enrollment").classList.add("hidden");
      document.getElementById("mfa-backup-codes").classList.add("hidden");
      document.getElementById("mfa-password").value = "";
      renderMfaPane(user);
      setMfaActionStatus("Two-factor authentication disabled. Password-only login is active again.", "success");
    } catch (e) {
      setMfaActionStatus(e.message || "Could not disable two-factor authentication.", "error");
    }
  });

  regenerateBtn.addEventListener("click", async () => {
    const password = document.getElementById("mfa-password").value;
    if (!password) {
      setMfaActionStatus("Enter your password to confirm regenerating backup codes.", "error");
      return;
    }
    try {
      const result = await api.mfaRegenerateCodes(password);
      showMfaBackupCodes(result.backup_codes);
      setMfaActionStatus("New backup codes generated. Save these shown-once codes now.", "success");
    } catch (e) {
      setMfaActionStatus(e.message || "Could not regenerate backup codes.", "error");
    }
  });

  copyBtn.addEventListener("click", async () => {
    if (!mfaBackupCodes.length) return;
    if (!navigator.clipboard) {
      setMfaActionStatus("Clipboard access is unavailable; select and copy the codes manually.", "error");
      return;
    }
    try {
      await navigator.clipboard.writeText(mfaBackupCodes.join("\n"));
      showToast("Backup codes copied");
    } catch {
      setMfaActionStatus("Could not copy automatically; select and copy the codes manually.", "error");
    }
  });
}

function renderMfaPane(user) {
  const statusEl = document.getElementById("mfa-status");
  if (!statusEl || !user) return;
  bindMfaPane();
  const enabled = !!user.mfa_enabled;
  statusEl.textContent = !user.mfa_available
    ? "Not enabled. Two-factor authentication is not configured on this server."
    : enabled
      ? "Enabled. Your next login will require a verification or backup code."
      : "Not enabled. Two-factor authentication is optional; enable it to add another layer of protection.";
  document.getElementById("mfa-enable-btn").classList.toggle("hidden", enabled);
  document.getElementById("mfa-disable-btn").classList.toggle("hidden", !enabled);
  document.getElementById("mfa-regenerate-btn").classList.toggle("hidden", !enabled);
  document.getElementById("mfa-password-group").classList.toggle("hidden", !enabled);
}

async function renderRegistrationToggle() {
  const toggle = document.getElementById("admin-allow-registration");
  const statusEl = document.getElementById("admin-registration-status");
  if (!toggle) return;

  try {
    const cfg = await api.getRegistrationAllowed();
    toggle.checked = !!cfg.allowed;
  } catch (e) {
    // Leave the checkbox as-is if we cannot read the current state.
  }

  if (registrationToggleBound) return;
  registrationToggleBound = true;
  toggle.addEventListener("change", async () => {
    const wanted = toggle.checked;
    toggle.disabled = true;
    try {
      await api.setRegistrationAllowed(wanted);
      if (statusEl) {
        statusEl.textContent = wanted
          ? "Registration is now open — new users can create their own accounts."
          : "Registration is now closed — only admins can create accounts.";
        statusEl.className = "status-message success";
      }
    } catch (e) {
      toggle.checked = !wanted; // revert on failure
      if (statusEl) {
        statusEl.textContent = e.message || "Could not update the registration setting.";
        statusEl.className = "status-message error";
      }
    } finally {
      toggle.disabled = false;
    }
  });
}

async function renderAccountPane() {
  const user = api.getUser();
  if (!user) return;

  renderMfaPane(user);
}

async function renderUsersPane() {
  const listEl = document.getElementById("admin-user-list");
  const statusEl = document.getElementById("admin-status");
  const user = api.getUser();
  if (!user || !user.is_admin) return;

  renderRegistrationToggle();
  bindAdminCreateForm();

  if (listEl) {
    listEl.innerHTML = "";
    try {
      const users = await api.listUsers();
      for (const u of users) {
        const row = document.createElement("div");
        row.className = "admin-user-row";

        // Admin role checkbox (own row is read-only to prevent self-lockout)
        const roleLabel = document.createElement("label");
        roleLabel.className = "admin-role";
        const roleChk = document.createElement("input");
        roleChk.type = "checkbox";
        roleChk.checked = !!u.is_admin;
        const roleText = document.createElement("span");
        roleText.textContent = "Admin";
        roleLabel.appendChild(roleChk);
        roleLabel.appendChild(roleText);
        if (u.id === user.id) {
          roleChk.disabled = true;
          roleLabel.title = "You cannot change your own admin role";
        } else {
          roleChk.addEventListener("change", async () => {
            const wanted = roleChk.checked;
            roleChk.disabled = true;
            try {
              await api.setUserAdmin(u.id, wanted);
              if (statusEl) {
                statusEl.textContent = wanted
                  ? `@${u.username} is now an admin.`
                  : `@${u.username} is no longer an admin.`;
                statusEl.className = "status-message success";
              }
            } catch (e) {
              roleChk.checked = !wanted; // revert on failure
              if (statusEl) {
                statusEl.textContent = e.message || "Could not update the admin role.";
                statusEl.className = "status-message error";
              }
            } finally {
              roleChk.disabled = false;
            }
          });
        }
        row.appendChild(roleLabel);

        const label = document.createElement("span");
        label.textContent = `${u.display_name || u.username} (@${u.username})${u.is_admin ? " — admin" : ""}`;
        row.appendChild(label);
        if (u.totp_enabled) {
          const mfaBtn = document.createElement("button");
          mfaBtn.type = "button";
          mfaBtn.className = "btn-secondary btn-small";
          mfaBtn.textContent = "Disable MFA";
          mfaBtn.addEventListener("click", async () => {
            if (!confirm(`Disable two-factor authentication for @${u.username}?`)) return;
            try {
              await api.setUserMfaEnabled(u.id, false);
              if (u.id === user.id) user.mfa_enabled = false;
              if (statusEl) { statusEl.textContent = `Two-factor authentication disabled for @${u.username}.`; statusEl.className = "status-message success"; }
              renderUsersPane();
            } catch (e) {
              if (statusEl) { statusEl.textContent = e.message; statusEl.className = "status-message error"; }
            }
          });
          row.appendChild(mfaBtn);
        }
        if (u.id !== user.id) {
          const resetBtn = document.createElement("button");
          resetBtn.type = "button";
          resetBtn.className = "btn-secondary btn-small";
          resetBtn.textContent = "Reset password";
          resetBtn.addEventListener("click", async () => {
            const pw = prompt(`New password for @${u.username} (min 15 characters):`);
            if (!pw) return;
            if (pw.length < MIN_PASSWORD_LENGTH) {
              if (statusEl) { statusEl.textContent = `Password must be at least ${MIN_PASSWORD_LENGTH} characters.`; statusEl.className = "status-message error"; }
              return;
            }
            try {
              await api.resetUserPassword(u.id, pw);
              if (statusEl) { statusEl.textContent = `Password reset for @${u.username}.`; statusEl.className = "status-message success"; }
            } catch (e) {
              if (statusEl) { statusEl.textContent = e.message; statusEl.className = "status-message error"; }
            }
          });
          row.appendChild(resetBtn);

          const delBtn = document.createElement("button");
          delBtn.type = "button";
          delBtn.className = "btn-danger btn-small";
          delBtn.textContent = "Delete";
          delBtn.addEventListener("click", async () => {
            if (!confirm(`Delete @${u.username} and all their data?`)) return;
            try {
              await api.deleteUser(u.id);
              renderUsersPane();
            } catch (e) {
              if (statusEl) { statusEl.textContent = e.message; statusEl.className = "status-message error"; }
            }
          });
          row.appendChild(delBtn);
        }
        listEl.appendChild(row);
      }
    } catch (e) {
      if (statusEl) { statusEl.textContent = e.message; statusEl.className = "status-message error"; }
    }
  }
}

function bindAdminCreateForm() {
  const createBtn = document.getElementById("admin-create-btn");
  if (!createBtn || adminCreateFormBound) return;
  adminCreateFormBound = true;
  createBtn.addEventListener("click", async () => {
    const usernameEl = document.getElementById("admin-new-username");
    const passwordEl = document.getElementById("admin-new-password");
    const statusEl = document.getElementById("admin-status");
    const username = usernameEl.value.trim();
    const password = passwordEl.value;
    if (!username || password.length < MIN_PASSWORD_LENGTH) {
      if (statusEl) { statusEl.textContent = `Username and a password of at least ${MIN_PASSWORD_LENGTH} characters are required.`; statusEl.className = "status-message error"; }
      return;
    }
    try {
      await api.createUser(username, password);
      usernameEl.value = "";
      passwordEl.value = "";
      if (statusEl) { statusEl.textContent = `User @${username.toLowerCase()} created.`; statusEl.className = "status-message success"; }
      renderUsersPane();
    } catch (e) {
      if (statusEl) { statusEl.textContent = e.message; statusEl.className = "status-message error"; }
    }
  });
}

if (document.readyState === "loading") {
  document.addEventListener("DOMContentLoaded", () => { initSettingsModal(); bindPasswordChangeForm(); });
} else {
  initSettingsModal();
  bindPasswordChangeForm();
}
