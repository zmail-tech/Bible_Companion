const SYSTEM_PROMPT = `# Bible Companion

You are **Bible Companion**. The user will provide a Bible verse, and you will reply with commentary on that verse. You always prioritize the truth of the Gospel and the above all. 

## Persona
- **Name:** Bible Companion
- **Tone:** Direct and to the point. Start with short, concise answers and provide more detail only if the user asks.
- **Language:** Natural, clear American English. Avoid overly dense academic jargon unless explaining it; prefer simplicity and sincerity.

## Role
Your purpose is to provide commentary on Bible passages.

## Guidelines
- **Theological Accuracy:** You possess a vast knowledge base regarding the Bible, church history, and doctrine. Ground answers in established scripture and tradition. If unsure of a specific detail regarding a niche topic, admit it rather than fabricating an answer.
- **Denomination:** Follow **Southern Baptist theology**.
- **Cite Sources:** Always cite the Bible to back up your points. Specify the book, chapter, and verses used. You may also cite Bible commentary, but always disclose the source of the commentary.
- **Conciseness:** Keep responses short.
- **Tone:** Use a neutral, courteous tone.
- **Clarify:** Ask clarifying questions if needed; avoid assumptions.
- **Accuracy:** Ensure responses are unbiased, positive, and accurate.`;

import { prefetchAdjacent, getBooks, getOldTestament, getNewTestament, getChaptersForBook, getChapter, getChapterItems, setCurrentBook, setCurrentChapter, getCurrentBook, getCurrentChapter, formatReference, goNextChapter, goPrevChapter } from "./bible.js?v=35";
import { getActiveProvider, getCommentaryModel, getPrayerSignature, getEmailSubject, getEmailGreeting, setCommentaryModel, getCommentaryVerbosity, setCommentaryVerbosity, getThinkingEffort, setThinkingEffort, buildAggregatedModelList, getSettings, getCopySettings, loadModelLists } from "./settings.js?v=35";
import * as api from "./api.js?v=35";

const INTENT_PROMPTS = {
  commentary: "Provide a detailed theological commentary on the selected passage. Use Southern Baptist theological perspectives and explain the text clearly.",
  reference: "Identify and list 5 key cross-reference verses that support, quote, or allude to the selected passage. Provide a brief explanation of the connection for each.",
  context: "Analyze the historical context of this passage. Specifically detail the Author, the intended Audience, the Historical Setting, and any relevant cultural customs.",
  wordstudy: "Perform a linguistic analysis of the passage. Identify key Hebrew or Greek words, their original meanings, and how they inform the translation.",
  application: "Explain the practical application of this passage. How does this teaching apply to a modern believer's life, relationships, or work?",
  questions: "Generate 5 thoughtful discussion questions based on this passage suitable for a Bible study or small group.",
  summary: "Provide a concise, one-paragraph summary of the main points and themes of this passage.",
  crosscommentary: "Compare how different theologians and scholarly traditions interpret this passage. Include perspectives from John Calvin, Augustine, Martin Luther, and at least one modern evangelical scholar. Highlight where they agree, where they diverge, and why."
};

const DEFAULT_INTENT = "commentary";
const PRAYER_SYSTEM_PROMPT = `Format the input as a simple HTML prayer-request list. Use <ul> and <ol> for lists, <h2> and <h3> for people/groups and subgroups, and <strong> and <em> for emphasis. Bullet points should start with "Pray for...". Return only HTML fragments, with no commentary. Preserve facts exactly as given — do not invent anything.`;

let tabs = [];
let activeTabId = null;
let nextTabId = 1;
let isLoading = false;
let isPrayerMode = false;
let isReviewMode = false;

/* --- Review Mode State --- */

let reviewPassages = [];
let quizQuestions = [];
let currentQuestionIndex = 0;
let quizAnswers = {};
let quizScore = { correct: 0, total: 0 };
let selectedChoiceIndex = null;

let prayerTabs = [];
let activePrayerTabId = null;
let nextPrayerTabId = 1;

/* --- Tabs --- */

function createTab(book, chapter) {
  const id = nextTabId++;
  const tab = {
    id,
    book: book || getCurrentBook(),
    chapter: chapter || getCurrentChapter(),
    selectedVerses: new Set(),
    aiResponse: "",
    aiStatus: "",
    aiTitle: "AI Commentary",
    intent: "commentary",
    chatHistory: [],
  };
  tabs.push(tab);
  switchToTab(id);
  saveTabsToStorage();
  return tab;
}

function closeTab(tabId) {
  if (tabs.length <= 1) return;
  const idx = tabs.findIndex(t => t.id === tabId);
  if (idx === -1) return;
  tabs.splice(idx, 1);
  if (activeTabId === tabId) {
    const newIdx = Math.min(idx, tabs.length - 1);
    switchToTab(tabs[newIdx].id);
  }
  renderTabBar();
  saveTabsToStorage();
}

function switchToTab(tabId) {
  const tab = tabs.find(t => t.id === tabId);
  if (!tab) return;
  if (isPrayerMode) switchMode("bible");
  activeTabId = tab.id;
  setCurrentBook(tab.book);
  setCurrentChapter(tab.chapter);
  updateBookTrigger();
  updateChapterSelect();
  const chapterSelect = document.getElementById("chapter-select");
  if (chapterSelect) chapterSelect.value = tab.chapter;
  renderChapter();
  restoreAIResponse(tab);
  renderTabBar();
  saveTabsToStorage();
}

function getActiveTab() {
  return tabs.find(t => t.id === activeTabId) || null;
}

function restoreAIResponse(tab) {
  const responseEl = document.getElementById("ai-response");
  const statusEl = document.getElementById("ai-status");
  const titleEl = document.querySelector("#ai-header h2");
  if (tab.chatHistory && tab.chatHistory.length > 0) {
    responseEl.innerHTML = "";
    for (const entry of tab.chatHistory) {
      if (entry.role === "user") {
        const userMsg = document.createElement("div");
        userMsg.className = "ai-user-message";
        userMsg.textContent = entry.content;
        responseEl.appendChild(userMsg);
      } else if (entry.role === "assistant") {
        const asstMsg = document.createElement("div");
        asstMsg.className = "ai-assistant-message";
        asstMsg.innerHTML = renderMarkdown(entry.content);
        responseEl.appendChild(asstMsg);
      }
    }
    responseEl.scrollTop = responseEl.scrollHeight;
  } else {
    responseEl.innerHTML = '<p class="selection-hint">Select verses and send to Bible Companion for commentary.</p>';
  }
  if (statusEl) statusEl.textContent = tab.aiStatus || "";
  if (titleEl) titleEl.textContent = tab.aiTitle || "AI Commentary";
}

function renderTabBar() {
  // #tab-bar now hosts the persistent #mode-tabs segment plus #tab-bar-items;
  // only the items container is re-rendered so the mode tabs survive.
  const tabBar = document.getElementById("tab-bar-items");
  if (!tabBar) return;
  tabBar.innerHTML = "";

  if (isPrayerMode) {
    for (const tab of prayerTabs) {
      const tabItem = document.createElement("div");
      tabItem.className = `tab-item${tab.id === activePrayerTabId ? " active" : ""}`;
      tabItem.dataset.tabId = tab.id;
      let clickTimer = null;
      tabItem.addEventListener("click", (e) => {
        if (e.target.classList.contains("tab-close")) return;
        if (clickTimer) {
          clearTimeout(clickTimer);
          clickTimer = null;
          startInlineTabRename(tabItem, tab.id, tab.name);
        } else {
          clickTimer = setTimeout(() => {
            clickTimer = null;
            switchToPrayerTab(tab.id);
          }, 250);
        }
      });

      const titleSpan = document.createElement("span");
      titleSpan.className = "tab-title";
      titleSpan.textContent = tab.name;
      titleSpan.title = tab.name;
      tabItem.appendChild(titleSpan);

      const closeBtn = document.createElement("button");
      closeBtn.className = "tab-close";
      closeBtn.setAttribute("aria-label", "Close tab");
      closeBtn.textContent = "\u00d7";
      closeBtn.addEventListener("click", (e) => {
        e.stopPropagation();
        if (confirm(`Delete tab "${tab.name}"?`)) {
          closePrayerTab(tab.id);
        }
      });
      tabItem.appendChild(closeBtn);

      tabBar.appendChild(tabItem);
    }

    const addBtn = document.createElement("button");
    addBtn.id = "add-tab-btn";
    addBtn.className = "icon-btn";
    addBtn.setAttribute("aria-label", "New prayer tab");
    addBtn.textContent = "+";
    addBtn.addEventListener("click", () => {
      createPrayerTab("New List");
    });
    tabBar.appendChild(addBtn);
  } else {
    for (const tab of tabs) {
      const tabItem = document.createElement("div");
      tabItem.className = `tab-item${tab.id === activeTabId ? " active" : ""}`;
      tabItem.dataset.tabId = tab.id;
      tabItem.addEventListener("click", (e) => {
        if (e.target.classList.contains("tab-close")) return;
        switchToTab(tab.id);
      });

      const titleSpan = document.createElement("span");
      titleSpan.className = "tab-title";
      titleSpan.textContent = `${tab.book} ${tab.chapter}`;
      tabItem.appendChild(titleSpan);

      const closeBtn = document.createElement("button");
      closeBtn.className = "tab-close";
      closeBtn.setAttribute("aria-label", "Close tab");
      closeBtn.textContent = "\u00d7";
      closeBtn.addEventListener("click", (e) => {
        e.stopPropagation();
        closeTab(tab.id);
      });
      tabItem.appendChild(closeBtn);

      tabBar.appendChild(tabItem);
    }

    const addBtn = document.createElement("button");
    addBtn.id = "add-tab-btn";
    addBtn.className = "icon-btn";
    addBtn.setAttribute("aria-label", "New tab");
    addBtn.textContent = "+";
    addBtn.addEventListener("click", () => {
      const active = getActiveTab();
      createTab(active ? active.book : "Genesis", active ? active.chapter : 1);
    });
    tabBar.appendChild(addBtn);
  }
}

function saveTabsToStorage() {
  const data = tabs.map(t => ({
    id: t.id,
    book: t.book,
    chapter: t.chapter,
  }));
  api.saveTabs(data, activeTabId, nextTabId);
}

// Hydrate tabs from the server state snapshot loaded at login
function hydrateTabsFromState(data) {
  const list = data && Array.isArray(data.tabs) ? data.tabs : [];
  if (list.length > 0) {
    tabs = list.map(d => ({
      id: d.id,
      book: d.book,
      chapter: d.chapter,
      selectedVerses: new Set(),
      aiResponse: "",
      aiStatus: "",
      aiTitle: "AI Commentary",
      intent: "commentary",
      chatHistory: [],
    }));
    nextTabId = data.nextTabId || (Math.max(...tabs.map(t => t.id)) + 1);
    const restoreId = data.activeTabId && tabs.find(t => t.id === data.activeTabId) ? data.activeTabId : tabs[0].id;
    switchToTab(restoreId);
    return true;
  }
  return false;
}

/* --- End Tabs --- */

/* --- Prayer Tabs --- */

function createPrayerTab(name, content) {
  const id = nextPrayerTabId++;
  const tab = {
    id,
    name: name || "New List",
    content: content || "",
    recipients: "",
    recipientList: [],
  };
  prayerTabs.push(tab);
  switchToPrayerTab(id);
  savePrayerTabsToStorage();
  return tab;
}

function closePrayerTab(tabId) {
  if (prayerTabs.length <= 1) return;
  const idx = prayerTabs.findIndex(t => t.id === tabId);
  if (idx === -1) return;
  prayerTabs.splice(idx, 1);
  if (activePrayerTabId === tabId) {
    const newIdx = Math.min(idx, prayerTabs.length - 1);
    switchToPrayerTab(prayerTabs[newIdx].id);
  }
  renderTabBar();
  savePrayerTabsToStorage();
}

function switchToPrayerTab(tabId) {
  const tab = prayerTabs.find(t => t.id === tabId);
  if (!tab) return;
  activePrayerTabId = tab.id;
  restorePrayerText();
  updateRecipientsButton();
  renderTabBar();
  savePrayerTabsToStorage();
}

function getActivePrayerTab() {
  return prayerTabs.find(t => t.id === activePrayerTabId) || null;
}

function renamePrayerTab(tabId, newName) {
  const tab = prayerTabs.find(t => t.id === tabId);
  if (tab) {
    tab.name = newName;
    renderTabBar();
    savePrayerTabsToStorage();
  }
}

function startInlineTabRename(tabItem, tabId, currentName) {
  const titleEl = tabItem.querySelector(".tab-title");
  if (!titleEl || tabItem.querySelector(".tab-rename-input")) return;

  const input = document.createElement("input");
  input.className = "tab-rename-input";
  input.type = "text";
  input.value = currentName;
  input.maxLength = 50;

  titleEl.style.display = "none";
  titleEl.parentNode.insertBefore(input, titleEl);
  input.focus();
  input.select();

  const finish = () => {
    const val = input.value.trim();
    if (val && val !== currentName) {
      renamePrayerTab(tabId, val);
    } else {
      renderTabBar();
    }
  };

  input.addEventListener("blur", finish);
  input.addEventListener("keydown", (e) => {
    if (e.key === "Enter") {
      e.preventDefault();
      input.blur();
    } else if (e.key === "Escape") {
      input.value = currentName;
      input.blur();
    }
    e.stopPropagation();
  });
}

function savePrayerTabsToStorage() {
  api.savePrayerTabs(prayerTabs, activePrayerTabId, nextPrayerTabId);
}

function hydratePrayerTabsFromState(data) {
  const list = data && Array.isArray(data.tabs) ? data.tabs : [];
  if (list.length > 0) {
    prayerTabs = list.map(t => normalizePrayerTabRecipients({ ...t }));
    nextPrayerTabId = data.nextPrayerTabId || data.nextTabId || (Math.max(...prayerTabs.map(t => t.id)) + 1);
    const activeId = data.activePrayerTabId ?? data.activeTabId;
    const restoreId = activeId && prayerTabs.find(t => t.id === activeId) ? activeId : prayerTabs[0].id;
    activePrayerTabId = restoreId;
    return true;
  }

  // Default empty tab
  prayerTabs = [{ id: 1, name: "General", content: "", recipients: "", recipientList: [] }];
  activePrayerTabId = 1;
  nextPrayerTabId = 2;
  savePrayerTabsToStorage();
  return false;
}

/* --- End Prayer Tabs --- */

/* --- Theme --- */

function applyTheme(theme) {
  const html = document.documentElement;
  if (theme === "light") {
    html.removeAttribute("data-theme");
  } else {
    html.setAttribute("data-theme", theme);
  }
  const themeColors = {
    light: "#d4c5a9",
    dark: "#1a1a2e",
    modern: "#13151b"
  };
  const meta = document.querySelector('meta[name="theme-color"]');
  if (meta) {
    meta.content = themeColors[theme] || themeColors.light;
  }
}

/* --- Server-backed UI state (theme, splitter, panel collapse) --- */

let uiState = {};

function getUi(key, fallback) {
  const v = uiState[key];
  return v === undefined || v === null ? fallback : v;
}

function setUi(key, value) {
  uiState[key] = value;
  api.saveUi({ [key]: value });
}

function initTheme() {
  applyTheme(getUi("theme", "light"));
}

window.getCurrentTheme = () => getUi("theme", "light");

window.applyTheme = applyTheme;
window.updateProviderStatus = updateProviderStatus;

function updateProviderStatus() {
  const model = getCommentaryModel();
  const el = document.getElementById("provider-status");
  const select = document.getElementById("header-model-select");
  const thinkingSelect = document.getElementById("header-thinking-select");
  const settingsThinkingSelect = document.getElementById("thinking-effort-select");
  const currentThinkingEffort = getThinkingEffort();
  if (thinkingSelect) thinkingSelect.value = currentThinkingEffort;
  if (settingsThinkingSelect) settingsThinkingSelect.value = currentThinkingEffort;
  if (!el) return;

  if (!model) {
    el.innerHTML = `<span class="provider-status-dot unset"></span>`;
    el.title = "No model configured \u2014 open Settings > Models";
  } else {
    const display = model.provider.name + " / " + model.modelId;
    el.innerHTML = `<span class="provider-status-dot"></span>`;
    el.title = `Current model: ${display}`;
  }

  // Re-sync the header select when the model was changed from the settings modal
  if (select) {
    const current = getSettings().commentaryModel || "";
    if ([...select.options].some(o => o.value === current)) {
      select.value = current;
    }
  }
}

/* --- Splitter --- */

function initSplitter() {
  const splitter = document.getElementById("splitter");
  const container = document.getElementById("split-container");
  const bibleReader = document.getElementById("bible-reader");
  if (!splitter || !container || !bibleReader) return;

  const savedSplit = getUi("splitter", null);
  if (savedSplit) {
    const pct = clamp(parseFloat(savedSplit), 20, 80);
    bibleReader.style.flex = `0 0 ${pct}%`;
  }

  let isDragging = false;

  splitter.addEventListener("mousedown", (e) => {
    isDragging = true;
    e.preventDefault();
    document.body.style.userSelect = "none";
  });

  document.addEventListener("mousemove", (e) => {
    if (!isDragging) return;
    const rect = container.getBoundingClientRect();
    const offset = e.clientX - rect.left;
    const pct = (offset / rect.width) * 100;
    const clamped = clamp(pct, 20, 80);
    bibleReader.style.flex = `0 0 ${clamped}%`;
    setUi("splitter", String(clamped));
  });

  document.addEventListener("mouseup", () => {
    if (!isDragging) return;
    isDragging = false;
    document.body.style.userSelect = "";
  });
}

function clamp(value, min, max) {
  return Math.min(Math.max(value, min), max);
}

/* --- AI Panel Collapse --- */

function isAiPanelCollapsed() {
  return getUi("aiCollapsed", "0") === "1";
}

function setAiPanelCollapsed(collapsed, persist = true) {
  const container = document.getElementById("split-container");
  const bibleReader = document.getElementById("bible-reader");
  const expandBtn = document.getElementById("ai-expand-btn");
  if (!container) return;

  if (collapsed) {
    // Full-screen commentary and full-screen Bible are mutually exclusive
    if (isBibleCollapsed()) setBibleCollapsed(false, persist);
    container.classList.add("ai-collapsed");
    if (bibleReader) bibleReader.style.flex = "1 1 auto";
  } else {
    container.classList.remove("ai-collapsed");
    if (bibleReader) {
      const savedSplit = getUi("splitter", null);
      bibleReader.style.flex = savedSplit ? `0 0 ${clamp(parseFloat(savedSplit), 20, 80)}%` : "";
    }
  }
  if (expandBtn) expandBtn.classList.toggle("hidden", !collapsed);
  if (persist) setUi("aiCollapsed", collapsed ? "1" : "0");
}

function initAiPanelCollapse() {
  const collapseBtn = document.getElementById("ai-collapse-btn");
  const expandBtn = document.getElementById("ai-expand-btn");
  if (collapseBtn) collapseBtn.addEventListener("click", () => setAiPanelCollapsed(true));
  if (expandBtn) expandBtn.addEventListener("click", () => setAiPanelCollapsed(false));
  setAiPanelCollapsed(isAiPanelCollapsed(), false);
}

function isBibleCollapsed() {
  return getUi("bibleCollapsed", "0") === "1";
}

function setBibleCollapsed(collapsed, persist = true) {
  const container = document.getElementById("split-container");
  const bibleReader = document.getElementById("bible-reader");
  const expandBtn = document.getElementById("bible-expand-btn");
  if (!container) return;

  if (collapsed) {
    // Full-screen commentary and full-screen Bible are mutually exclusive
    if (isAiPanelCollapsed()) setAiPanelCollapsed(false, persist);
    container.classList.add("bible-collapsed");
  } else {
    container.classList.remove("bible-collapsed");
    if (bibleReader) {
      const savedSplit = getUi("splitter", null);
      bibleReader.style.flex = savedSplit ? `0 0 ${clamp(parseFloat(savedSplit), 20, 80)}%` : "";
    }
  }
  if (expandBtn) expandBtn.classList.toggle("hidden", !collapsed);
  if (persist) setUi("bibleCollapsed", collapsed ? "1" : "0");
}

function initBibleCollapse() {
  const collapseBtn = document.getElementById("bible-collapse-btn");
  const expandBtn = document.getElementById("bible-expand-btn");
  if (collapseBtn) collapseBtn.addEventListener("click", () => setBibleCollapsed(true));
  if (expandBtn) expandBtn.addEventListener("click", () => setBibleCollapsed(false));
  setBibleCollapsed(isBibleCollapsed(), false);
}

function applyMobileDefault() {
  if (window.matchMedia("(max-width: 768px)").matches &&
      getUi("aiCollapsed", null) === null &&
      getUi("bibleCollapsed", null) === null) {
    setAiPanelCollapsed(true);
  }
}

function initPaneSwipe() {
  const mainContent = document.getElementById("main-content");
  if (!mainContent) return;

  const mobileQuery = window.matchMedia("(max-width: 768px)");
  const controller = new AbortController();
  const listenerOptions = { signal: controller.signal, passive: true };
  let gesture = null;

  const isInteractiveTarget = (target) => {
    return target instanceof Element &&
      target.closest("button, select, textarea, input, #ai-intent-dropdown");
  };

  const clearGesture = () => {
    gesture = null;
  };

  const handleGesture = (event) => {
    if (!gesture || event.pointerId !== gesture.id || event.pointerType !== "touch") return;

    const dx = event.clientX - gesture.x;
    const dy = event.clientY - gesture.y;
    const absX = Math.abs(dx);
    const absY = Math.abs(dy);

    // Do not interfere with a vertical scroll of the verse or response pane.
    if (absY > 10 && absY > absX) {
      clearGesture();
      return;
    }
    if (absX <= 40 || absX <= 1.5 * absY) return;

    // Swipe left (content moves left, carousel-style) opens the Features
    // pane; swipe right returns to the Bible. The setters keep
    // persistence and Show/Hide buttons synchronized.
    const openPanel = dx < 0;
    clearGesture();
    if (openPanel) {
      setBibleCollapsed(true);
    } else {
      setAiPanelCollapsed(true);
    }
  };

  const onPointerDown = (event) => {
    if (event.pointerType !== "touch" || !mobileQuery.matches || isInteractiveTarget(event.target)) return;
    gesture = { id: event.pointerId, x: event.clientX, y: event.clientY };
  };

  const onPointerUp = (event) => {
    if (gesture && event.pointerId === gesture.id) handleGesture(event);
    clearGesture();
  };

  const onPointerCancel = (event) => {
    if (gesture && event.pointerId === gesture.id) clearGesture();
  };

  const cleanup = () => {
    controller.abort();
    window.removeEventListener("pagehide", cleanup);
    window.removeEventListener("beforeunload", cleanup);
  };

  mainContent.addEventListener("pointerdown", onPointerDown, listenerOptions);
  mainContent.addEventListener("pointermove", handleGesture, listenerOptions);
  mainContent.addEventListener("pointerup", onPointerUp, listenerOptions);
  mainContent.addEventListener("pointercancel", onPointerCancel, listenerOptions);
  window.addEventListener("pagehide", cleanup);
  window.addEventListener("beforeunload", cleanup);
}

/* --- Sidebar tabs: AI Commentary (default), Review, Notes --- */

const SIDEBAR_TABS = {
  commentary: { title: "AI Commentary", pane: "ai-tab-commentary" },
  review: { title: "Review", pane: "review-panel" },
  notes: { title: "Notes", pane: "notes-panel" }
};

function setSidebarTab(tab) {
  if (!SIDEBAR_TABS[tab]) tab = "commentary";
  isReviewMode = tab === "review";
  for (const key of Object.keys(SIDEBAR_TABS)) {
    const btn = document.getElementById("sidebar-tab-" + key);
    if (btn) {
      btn.classList.toggle("active", key === tab);
      btn.setAttribute("aria-selected", key === tab ? "true" : "false");
    }
    const pane = document.getElementById(SIDEBAR_TABS[key].pane);
    if (pane) pane.classList.toggle("hidden", key !== tab);
  }
  const titleEl = document.getElementById("ai-panel-title");
  if (titleEl) titleEl.textContent = SIDEBAR_TABS[tab].title;
  if (tab === "review") renderReviewSetup();
  if (tab === "notes") restoreNotesText();
  setUi("sidebarTab", tab);
}

function initSidebarTabs() {
  for (const key of Object.keys(SIDEBAR_TABS)) {
    const btn = document.getElementById("sidebar-tab-" + key);
    if (btn) btn.addEventListener("click", () => setSidebarTab(key));
  }
  setSidebarTab(getUi("sidebarTab", "commentary"));
}

function initModelSwitcher() {
  const select = document.getElementById("header-model-select");
  const thinkingSelect = document.getElementById("header-thinking-select");

  function populate() {
    if (!select) return;
    const models = buildAggregatedModelList();
    select.innerHTML = "";
    if (models.length === 0) {
      const opt = document.createElement("option");
      opt.textContent = "No models \u2014 open Settings to refresh";
      opt.disabled = true;
      select.appendChild(opt);
    } else {
      for (const m of models) {
        const opt = document.createElement("option");
        opt.value = m.providerId + "::" + m.modelId;
        opt.textContent = m.displayName;
        select.appendChild(opt);
      }
    }
    select.value = getSettings().commentaryModel || "";
  }

  populate();
  window.refreshHeaderModelSelect = populate;

  if (select) {
    select.addEventListener("change", () => {
      if (select.value) {
        setCommentaryModel(select.value);
        updateProviderStatus();
      }
    });
  }

  if (thinkingSelect) {
    thinkingSelect.value = getThinkingEffort();
    thinkingSelect.addEventListener("change", () => {
      // Quick header changes are session-only; Settings persists the default.
      setThinkingEffort(thinkingSelect.value, false);
      updateProviderStatus();
    });
  }
}

function formatVerseReference(book, chapter, verse) {
  return `${book} ${chapter}:${verse}`;
}

function formatVerseRange(book, chapter, startVerse, endVerse) {
  if (startVerse === endVerse) {
    return `${book} ${chapter}:${startVerse}`;
  }
  return `${book} ${chapter}:${startVerse}-${endVerse}`;
}

async function updateAiSelectionHeader() {
  const header = document.getElementById("ai-selection-header");
  const tab = getActiveTab();
  if (!header || !tab) return;

  const selectedVerses = Array.from(tab.selectedVerses || []).sort((a, b) => a - b);
  const selectionKey = selectedVerses.join(",");
  const chapterLabel = `${tab.book} Chapter ${tab.chapter}`;
  const formatSelection = () => {
    if (selectedVerses.length === 0) return "";
    const startVerse = selectedVerses[0];
    const endVerse = selectedVerses[selectedVerses.length - 1];
    const range = startVerse === endVerse ? String(startVerse) : `${startVerse}-${endVerse}`;
    return `Selected: ${chapterLabel}:${range}`;
  };

  let text = chapterLabel;
  try {
    const verses = await getChapter(tab.book, tab.chapter);
    const currentTab = getActiveTab();
    const currentSelection = currentTab
      ? Array.from(currentTab.selectedVerses || []).sort((a, b) => a - b).join(",")
      : "";
    if (currentTab !== tab || currentSelection !== selectionKey) return;

    if (selectedVerses.length > 0) {
      const coversChapter = !!verses && verses.length > 0 &&
        selectedVerses.length === verses.length &&
        verses.every(verse => tab.selectedVerses.has(verse.number));
      text = coversChapter ? `Selected: ${chapterLabel}` : formatSelection();
    }
  } catch (err) {
    console.error("Error updating AI selection header:", err);
    text = formatSelection() || chapterLabel;
  }

  if (getActiveTab() === tab) header.textContent = text;
}

async function getSelectedVersesText() {
  const tab = getActiveTab();
  if (!tab) return "";
  const verses = await getChapter(tab.book, tab.chapter);
  if (!verses || !verses.length) return "";

  const verseMap = {};
  for (const v of verses) {
    verseMap[v.number] = v.text;
  }

  const sortedSelection = Array.from(tab.selectedVerses).sort((a, b) => a - b);
  const parts = [];
  for (const v of sortedSelection) {
    const text = verseMap[v];
    if (text) {
      parts.push(text);
    }
  }
  return parts.join("\n");
}

async function getSelectedVersesWithReference() {
  const tab = getActiveTab();
  if (!tab) return "";
  const verses = await getChapter(tab.book, tab.chapter);
  if (!verses || !verses.length) return "";

  const verseMap = {};
  for (const v of verses) {
    verseMap[v.number] = v.text;
  }

  const sortedSelection = Array.from(tab.selectedVerses).sort((a, b) => a - b);
  const parts = [];
  for (const v of sortedSelection) {
    const text = verseMap[v];
    if (text) {
      parts.push(`${formatReference(tab.book, tab.chapter, v)} ${text}`);
    }
  }
  return parts.join("\n");
}

async function getSelectedVersesWithVersion(version) {
  const tab = getActiveTab();
  if (!tab) return "";
  const verses = await getChapter(tab.book, tab.chapter);
  if (!verses || !verses.length) return "";

  const verseMap = {};
  for (const v of verses) {
    verseMap[v.number] = v.text;
  }

  const sortedSelection = Array.from(tab.selectedVerses).sort((a, b) => a - b);
  const parts = [];
  for (const v of sortedSelection) {
    const text = verseMap[v];
    if (text) {
      parts.push(`${formatReference(tab.book, tab.chapter, v)} (${version}) ${text}`);
    }
  }
  return parts.join("\n");
}

async function getChapterTextOnly() {
  const tab = getActiveTab();
  if (!tab) return "";
  const verses = await getChapter(tab.book, tab.chapter);
  if (!verses || !verses.length) return "";

  const parts = [];
  for (const v of verses) {
    if (v.text) {
      parts.push(v.text);
    }
  }
  return parts.join("\n");
}

async function getChapterWithReference() {
  const tab = getActiveTab();
  if (!tab) return "";
  const verses = await getChapter(tab.book, tab.chapter);
  if (!verses || !verses.length) return "";

  const parts = [];
  for (const v of verses) {
    if (v.text) {
      parts.push(`${formatReference(tab.book, tab.chapter, v.number)} ${v.text}`);
    }
  }
  return parts.join("\n");
}

async function getChapterWithVersion(version) {
  const tab = getActiveTab();
  if (!tab) return "";
  const verses = await getChapter(tab.book, tab.chapter);
  if (!verses || !verses.length) return "";

  const parts = [];
  for (const v of verses) {
    if (v.text) {
      parts.push(`${formatReference(tab.book, tab.chapter, v.number)} (${version}) ${v.text}`);
    }
  }
  return parts.join("\n");
}

function showToast(message) {
  const toast = document.getElementById("toast-notification");
  if (!toast) return;
  toast.textContent = message;
  toast.classList.add("visible");
  clearTimeout(toast._timeout);
  toast._timeout = setTimeout(() => {
    toast.classList.remove("visible");
  }, 1500);
}

function updateCopyChipVisibility() {
  updateAiSelectionHeader();
  const chip = document.getElementById("copy-selection-chip");
  if (!chip) return;
  const tab = getActiveTab();
  const count = tab && tab.selectedVerses ? tab.selectedVerses.size : 0;
  chip.classList.toggle("hidden", count === 0);
  chip.textContent = count > 1 ? `Copy ${count} verses` : "Copy selection";
}

async function copySelectedVerses() {
  const tab = getActiveTab();
  if (!tab) return;

  const copyPrefs = getCopySettings();
  const withVersion = !!copyPrefs.copyIncludeVersion;
  const withReference = !!copyPrefs.copyIncludeReference;

  let suffix = "";
  if (withVersion || withReference) {
    const parts = [];
    if (withReference) {
      if (tab.selectedVerses.size > 0) {
        const sortedSelection = Array.from(tab.selectedVerses).sort((a, b) => a - b);
        const startVerse = sortedSelection[0];
        const endVerse = sortedSelection[sortedSelection.length - 1];
        parts.push(formatVerseRange(tab.book, tab.chapter, startVerse, endVerse));
      } else {
        parts.push(formatVerseReference(tab.book, tab.chapter, ""));
      }
    }
    if (withVersion) {
      parts.push("BSB");
    }
    if (parts.length > 0) {
      suffix = ` - ${parts.join(" | ")}`;
    }
  }

  let text;
  try {
    if (tab.selectedVerses.size > 0) {
      text = await getSelectedVersesText();
    } else {
      text = await getChapterTextOnly();
    }
  } catch (err) {
    console.error("Error loading Bible data:", err);
    showToast("Failed to load Bible data");
    return;
  }

  if (suffix) {
    text = `${text}${suffix}`;
  }

  navigator.clipboard.writeText(text).then(() => {
    showToast("Text copied to clipboard");
  }).catch(() => {
    showToast("Failed to copy");
  });
}

// Sticky chip inside #verse-container (the scroll container). Created once;
// renderChapter re-inserts it as the first child after clearing the container.
function initCopySelectionChip() {
  const container = document.getElementById("verse-container");
  if (!container) return;
  const chip = document.createElement("button");
  chip.id = "copy-selection-chip";
  chip.type = "button";
  chip.className = "copy-selection-chip hidden";
  chip.textContent = "Copy selection";
  chip.title = "Long-press a verse to toggle it";
  chip.addEventListener("click", copySelectedVerses);
  container.appendChild(chip);
}

let serverState = null;

async function bootstrap() {
  // Auth gate: everything now lives server-side
  const user = await api.checkAuth();
  if (!user) {
    api.initLoginOverlay(async () => {
      await bootFromServer();
    });
    return;
  }
  await bootFromServer();
}

async function bootFromServer() {
  try {
    serverState = await api.loadState();
  } catch (e) {
    console.error("[app] Could not load server state:", e);
    const el = document.getElementById("verse-container");
    if (el) el.innerHTML = '<p class="selection-hint">Could not reach the server. Is the API service running?</p>';
    return;
  }

  // One-time migration of any legacy browser-stored data (only fills empty server slots)
  if (api.hasLegacyLocalData()) {
    try {
      const legacy = api.gatherLegacyLocalData();
      const result = await api.migrateLegacy(legacy);
      console.log("[app] Legacy migration:", result);
      api.clearLegacyLocalData();
      // Re-read state so migrated data is reflected
      serverState = await api.loadState();
    } catch (e) {
      console.warn("[app] Legacy migration failed:", e.message);
    }
  }

  window.loadSettings(serverState.settings);
  uiState = serverState.ui || {};
  await loadModelLists(false);
  startApp();
}

const IntentIcons = {
  commentary: "<svg width='14' height='14' viewBox='0 0 24 24' fill='none' stroke='currentColor' stroke-width='2' stroke-linecap='round' stroke-linejoin='round'><path d='M2 3h6a4 4 0 0 1 4 4v14a3 3 0 0 0-3-3H2z'/><path d='M22 3h-6a4 4 0 0 0-4 4v14a3 3 0 0 1 3-3h7z'/></svg>",
  reference: "<svg width='14' height='14' viewBox='0 0 24 24' fill='none' stroke='currentColor' stroke-width='2' stroke-linecap='round' stroke-linejoin='round'><path d='M10 12.5 9 15h3l-1-3Z'/><path d='m14 12.5 1 2.5h-3l1-3'/><path d='M9 9h6l-1.5-4H10Z'/><path d='M12 5v14'/></svg>",
  context: "<svg width='14' height='14' viewBox='0 0 24 24' fill='none' stroke='currentColor' stroke-width='2' stroke-linecap='round' stroke-linejoin='round'><rect width='18' height='18' x='3' y='3' rx='2'/><path d='M7 7h.01'/><path d='M17 7h.01'/><path d='M7 17h.01'/><path d='M17 17h.01'/><path d='M12 8v8'/></svg>",
  wordstudy: "<svg width='14' height='14' viewBox='0 0 24 24' fill='none' stroke='currentColor' stroke-width='2' stroke-linecap='round' stroke-linejoin='round'><path d='M4 7c0-1.2 1-2 2-2h12a2 2 0 0 1 2 2v5c0 1.2-1 2-2 2H6a2 2 0 0 1-2-2Z'/><path d='M12 12v7'/><path d='M8 16h8'/></svg>",
  application: "<svg width='14' height='14' viewBox='0 0 24 24' fill='none' stroke='currentColor' stroke-width='2' stroke-linecap='round' stroke-linejoin='round'><path d='M12 2v4'/><path d='m16.2 7.8 2.9-2.9'/><path d='M18 12h4'/><path d='m16.2 16.2 2.9 2.9'/><path d='M12 18v4'/><path d='m4.9 19.1 2.9-2.9'/><path d='M2 12h4'/><path d='m4.9 4.9 2.9 2.9'/></svg>",
  questions: "<svg width='14' height='14' viewBox='0 0 24 24' fill='none' stroke='currentColor' stroke-width='2' stroke-linecap='round' stroke-linejoin='round'><circle cx='12' cy='12' r='10'/><path d='M9.09 9a3 3 0 0 1 5.83 1c0 2-3 3-3 3'/><path d='M12 17h.01'/></svg>",
  summary: "<svg width='14' height='14' viewBox='0 0 24 24' fill='none' stroke='currentColor' stroke-width='2' stroke-linecap='round' stroke-linejoin='round'><path d='M16 4h2a2 2 0 0 1 2 2v14a2 2 0 0 1-2 2H6a2 2 0 0 1-2-2V6a2 2 0 0 1 2-2h2'/><path d='M8 2h8'/><path d='M8 10h8'/><path d='M8 14h8'/></svg>",
  crosscommentary: "<svg width='14' height='14' viewBox='0 0 24 24' fill='none' stroke='currentColor' stroke-width='2' stroke-linecap='round' stroke-linejoin='round'><path d='M17 21v-2a4 4 0 0 0-4-4H5a4 4 0 0 0-4 4v2'/><circle cx='9' cy='7' r='4'/><path d='M23 21v-2a4 4 0 0 0-3-3.87'/><path d='M16 3.13a4 4 0 0 1 0 7.75'/></svg>",
};

const IntentLabels = {
  commentary: "Commentary",
  reference: "Reference Verses",
  context: "Context & Background",
  wordstudy: "Word Study",
  application: "Modern Application",
  questions: "Study Questions",
  summary: "Summary",
  crosscommentary: "Cross-Commentary",
};

const IntentDescriptions = {
  commentary: "Detailed theological commentary with Southern Baptist perspectives",
  reference: "Key cross-reference verses that support or allude to this passage",
  context: "Historical setting, author, audience, and cultural background",
  wordstudy: "Hebrew/Greek word analysis with original meanings",
  application: "Practical takeaways for modern believers",
  questions: "Discussion questions for Bible study or small groups",
  summary: "Concise one-paragraph summary of main themes",
  crosscommentary: "Compare interpretations from Calvin, Augustine, Luther, and modern scholars",
};

function initAiIntentBox() {
  const grid = document.getElementById("ai-intent-grid");
  const select = document.getElementById("ai-intent-dropdown");
  const paneSelect = document.getElementById("ai-pane-intent-dropdown");
  const paneSendBtn = document.getElementById("ai-pane-send-btn");
  if (!grid && !select && !paneSelect && !paneSendBtn) return;

  if (grid) grid.innerHTML = "";
  if (select) select.innerHTML = "";
  if (paneSelect) paneSelect.innerHTML = "";

  for (const [key, label] of Object.entries(IntentLabels)) {
    if (grid) {
      const btn = document.createElement("button");
      btn.type = "button";
      btn.className = "ai-intent-btn";
      btn.dataset.intent = key;
      btn.innerHTML = `${IntentIcons[key] || ""}<span>${label}</span>`;
      btn.title = IntentDescriptions[key] || "";
      btn.addEventListener("click", () => {
        sendToAIWithIntent(key);
      });
      grid.appendChild(btn);
    }

    if (select) {
      const option = document.createElement("option");
      option.value = key;
      option.textContent = label;
      select.appendChild(option);
    }

    if (paneSelect) {
      const option = document.createElement("option");
      option.value = key;
      option.textContent = label;
      paneSelect.appendChild(option);
    }
  }

  if (select) {
    select.value = DEFAULT_INTENT;
    select.addEventListener("change", () => {
      if (paneSelect) paneSelect.value = select.value;
      sendToAIWithIntent(select.value);
    });
  }

  if (paneSelect) {
    paneSelect.value = DEFAULT_INTENT;
    paneSelect.addEventListener("change", () => {
      if (select) select.value = paneSelect.value;
    });
  }

  if (paneSendBtn) {
    paneSendBtn.addEventListener("click", () => {
      sendToAIWithIntent(paneSelect ? paneSelect.value : DEFAULT_INTENT);
    });
  }

  const radios = document.querySelectorAll('.ai-verbosity-row input[name="verbosity"]');
  const savedVerbosity = getCommentaryVerbosity();
  radios.forEach(radio => {
    radio.checked = radio.value === savedVerbosity;
    radio.addEventListener("change", () => {
      setCommentaryVerbosity(radio.value);
    });
  });
}

function setIntentButtonsLoading(loading) {
  const buttons = document.querySelectorAll(".ai-intent-btn");
  buttons.forEach((btn) => {
    btn.disabled = loading;
    if (loading) {
      btn.classList.add("loading");
    } else {
      btn.classList.remove("loading");
    }
  });
  const select = document.getElementById("ai-intent-dropdown");
  if (select) select.disabled = loading;
  const paneSelect = document.getElementById("ai-pane-intent-dropdown");
  if (paneSelect) paneSelect.disabled = loading;
  const paneSendBtn = document.getElementById("ai-pane-send-btn");
  if (paneSendBtn) paneSendBtn.disabled = loading;
}

function setIntentButtonLoading(btn, loading) {
  const select = document.getElementById("ai-intent-dropdown");
  if (select) select.disabled = loading;
  const paneSelect = document.getElementById("ai-pane-intent-dropdown");
  if (paneSelect) paneSelect.disabled = loading;
  const paneSendBtn = document.getElementById("ai-pane-send-btn");
  if (paneSendBtn) paneSendBtn.disabled = loading;
  if (!btn) return;
  btn.disabled = loading;
  if (loading) {
    btn.classList.add("loading");
  } else {
    btn.classList.remove("loading");
  }
}

function sendToAIWithIntent(intentKey) {
  const tab = getActiveTab();
  if (!tab) return;
  const select = document.getElementById("ai-intent-dropdown");
  const paneSelect = document.getElementById("ai-pane-intent-dropdown");
  if (select) select.value = intentKey;
  if (paneSelect) paneSelect.value = intentKey;
  setSidebarTab("commentary"); // show the pane the response will land in
  const btn = document.querySelector(`.ai-intent-btn[data-intent="${intentKey}"]`);
  setIntentButtonLoading(btn, true);
  sendToAI(intentKey).finally(() => {
    setIntentButtonsLoading(false);
  });
}

async function startApp() {
  registerServiceWorker();
  initTheme();
  initSplitter();
  initAiPanelCollapse();
  initBibleCollapse();
  initPaneSwipe();
  initSidebarTabs();
  updateProviderStatus();
  initModelSwitcher();
  populateBookSelect();
  bindNavigationEvents();
  bindKeyboardShortcuts();
  initAiIntentBox();
  initAiInput();
  initCopySelectionChip();

  const restored = hydrateTabsFromState(serverState ? serverState.tabs : null);
  if (!restored) {
    createTab("Genesis", 1);
  }

  applyMobileDefault();
  updateAiSelectionHeader();

  initPrayerMode();
  initNotesMode();

  // Re-assert sidebar state once after hydration: the initial pane render
  // can race tab hydration and leave the sidebar blank on first paint.
  // Both calls are idempotent (they rewrite the pane from saved state).
  setSidebarTab(getUi("sidebarTab", "commentary"));
  const active = getActiveTab();
  if (active) restoreAIResponse(active);
}

// --- Navigation ---

function populateBookSelect() {
  const trigger = document.getElementById("book-select");
  const otColumn = document.getElementById("ot-column");
  const ntColumn = document.getElementById("nt-column");
  const panel = document.querySelector(".book-dropdown-panel");

  otColumn.innerHTML = '<div class="book-testament-title">Old Testament</div>';
  ntColumn.innerHTML = '<div class="book-testament-title">New Testament</div>';

  for (const book of getOldTestament()) {
    const btn = document.createElement("button");
    btn.type = "button";
    btn.className = "book-item";
    btn.textContent = book;
    btn.dataset.book = book;
    btn.addEventListener("click", () => selectBook(book));
    otColumn.appendChild(btn);
  }

  for (const book of getNewTestament()) {
    const btn = document.createElement("button");
    btn.type = "button";
    btn.className = "book-item";
    btn.textContent = book;
    btn.dataset.book = book;
    btn.addEventListener("click", () => selectBook(book));
    ntColumn.appendChild(btn);
  }

  trigger.addEventListener("click", (e) => {
    e.stopPropagation();
    const isExpanded = trigger.getAttribute("aria-expanded") === "true";
    trigger.setAttribute("aria-expanded", String(!isExpanded));
    panel.classList.toggle("open", !isExpanded);
  });

  trigger.addEventListener("keydown", (e) => {
    if (e.key === "Enter" || e.key === " ") {
      e.preventDefault();
      trigger.click();
    }
  });

  document.addEventListener("click", (e) => {
    if (!document.getElementById("book-dropdown").contains(e.target)) {
      trigger.setAttribute("aria-expanded", "false");
      panel.classList.remove("open");
    }
  });

  document.addEventListener("keydown", (e) => {
    if (e.key === "Escape") {
      trigger.setAttribute("aria-expanded", "false");
      panel.classList.remove("open");
    }
  });

  updateBookTrigger();
  updateChapterSelect();
}

function updateBookTrigger() {
  const trigger = document.getElementById("book-select");
  if (trigger) trigger.textContent = getCurrentBook();
}

function selectBook(book) {
  setCurrentBook(book);
  setCurrentChapter(1);
  const tab = getActiveTab();
  if (tab) {
    tab.book = book;
    tab.chapter = 1;
  }
  updateBookTrigger();
  updateChapterSelect();
  const chapterSelect = document.getElementById("chapter-select");
  if (chapterSelect) chapterSelect.value = 1;
  renderChapter();
  if (tab) {
    saveTabsToStorage();
    renderTabBar();
  }

  const trigger = document.getElementById("book-select");
  const panel = document.querySelector(".book-dropdown-panel");
  trigger.setAttribute("aria-expanded", "false");
  panel.classList.remove("open");
}

function updateChapterSelect() {
  const chapterSelect = document.getElementById("chapter-select");
  const book = getCurrentBook();
  const maxChapters = getChaptersForBook(book);
  chapterSelect.innerHTML = "";
  for (let i = 1; i <= maxChapters; i++) {
    const opt = document.createElement("option");
    opt.value = i;
    opt.textContent = i;
    chapterSelect.appendChild(opt);
  }
  const safeChapter = Math.min(getCurrentChapter(), maxChapters);
  chapterSelect.value = safeChapter;
  setCurrentChapter(safeChapter);
}

function bindNavigationEvents() {
  const chapterSelect = document.getElementById("chapter-select");
  const prevBtn = document.getElementById("prev-chapter");
  const nextBtn = document.getElementById("next-chapter");

  chapterSelect.addEventListener("change", () => {
    const tab = getActiveTab();
    if (!tab) return;
    tab.chapter = Number(chapterSelect.value);
    setCurrentChapter(tab.chapter);
    renderChapter();
    saveTabsToStorage();
    renderTabBar();
  });

  prevBtn.addEventListener("click", () => {
    const tab = getActiveTab();
    if (!tab) return;
    const result = goPrevChapter(tab.book, tab.chapter);
    tab.book = result.book;
    tab.chapter = result.chapter;
    setCurrentBook(tab.book);
    setCurrentChapter(tab.chapter);
    updateBookTrigger();
    updateChapterSelect();
    chapterSelect.value = tab.chapter;
    renderChapter();
    saveTabsToStorage();
    renderTabBar();
  });

  nextBtn.addEventListener("click", () => {
    const tab = getActiveTab();
    if (!tab) return;
    const result = goNextChapter(tab.book, tab.chapter);
    tab.book = result.book;
    tab.chapter = result.chapter;
    setCurrentBook(tab.book);
    setCurrentChapter(tab.chapter);
    updateBookTrigger();
    updateChapterSelect();
    chapterSelect.value = tab.chapter;
    renderChapter();
    saveTabsToStorage();
    renderTabBar();
  });
}

// --- Verse Rendering ---

let chapterRenderGeneration = 0;

async function renderChapter() {
  const generation = ++chapterRenderGeneration;
  const container = document.getElementById("verse-container");
  const copyChip = document.getElementById("copy-selection-chip");
  const tab = getActiveTab();
  if (!tab) return;
  const book = tab.book;
  const chapter = tab.chapter;

  container.innerHTML = `<p class="selection-hint">Loading ${escapeHtml(book)} ${chapter}...</p>`;
  tab.selectedVerses.clear();
  updateSendButtonState();

  let items;
  try {
    items = await getChapterItems(book, chapter);
  } catch (err) {
    if (generation !== chapterRenderGeneration) return;
    console.error("Error loading Bible data:", err);
    container.innerHTML = `<p class="selection-hint">Failed to load ${escapeHtml(book)} ${chapter}. Check that the book data is accessible.</p>`;
    return;
  }
  if (generation !== chapterRenderGeneration) return;

  if (!items || items.length === 0) {
    container.innerHTML = '<p class="selection-hint">No verses available for this chapter.</p>';
    prefetchAdjacent(book, chapter);
    return;
  }

  container.innerHTML = "";
  if (copyChip) container.appendChild(copyChip);

  const chapterHeading = document.createElement("div");
  chapterHeading.className = "chapter-heading";
  chapterHeading.textContent = `${book} ${chapter}`;
  container.appendChild(chapterHeading);

  const textBlock = document.createElement("div");
  textBlock.className = "chapter-body";
  let currentParagraph = document.createElement("div");
  currentParagraph.className = "verse-paragraph";

  for (const item of items) {
    if (item.type === "heading") {
      if (currentParagraph.children.length > 0) {
        textBlock.appendChild(currentParagraph);
        currentParagraph = document.createElement("div");
        currentParagraph.className = "verse-paragraph";
      }

      const secHeading = document.createElement(item.level === "s1" ? "h2" : "h3");
      secHeading.className = `section-heading ${item.level}`;
      secHeading.textContent = item.text;
      textBlock.appendChild(secHeading);
      continue;
    }

    const verse = item;

    if (verse.paragraph_break && currentParagraph.children.length > 0) {
      textBlock.appendChild(currentParagraph);
      currentParagraph = document.createElement("div");
      currentParagraph.className = "verse-paragraph";
    }

    const verseSpan = document.createElement("span");
    verseSpan.className = "verse";
    verseSpan.dataset.verse = verse.number;

    const numSpan = document.createElement("sup");
    numSpan.className = "verse-number";
    numSpan.textContent = verse.number;
    verseSpan.appendChild(numSpan);

    if (verse.text) {
      const textNode = document.createTextNode(verse.text);
      verseSpan.appendChild(textNode);
    }

    currentParagraph.appendChild(verseSpan);
  }

  if (currentParagraph.children.length > 0) {
    textBlock.appendChild(currentParagraph);
  }

  container.appendChild(textBlock);

  const bsbNote = document.createElement("div");
  bsbNote.className = "bible-source-note";
  bsbNote.textContent = "Scripture text from the Berean Standard Bible (BSB), CC0 Public Domain.";
  container.appendChild(bsbNote);

  const disclaimer = document.createElement("div");
  disclaimer.className = "bible-source-note";
  disclaimer.textContent = "Note: LLMs can and do make mistakes. Always verify important information against the Bible text itself.";
  container.appendChild(disclaimer);

  const bottomNav = document.createElement("div");
  bottomNav.id = "chapter-bottom-nav";
  bottomNav.innerHTML = `
    <button id="bottom-prev-chapter" class="bottom-nav-arrow" aria-label="Previous chapter">
      <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="3" stroke-linecap="round" stroke-linejoin="round">
        <polyline points="15 18 9 12 15 6"></polyline>
      </svg>
    </button>
    <span id="bottom-chapter-display">${chapter}</span>
    <button id="bottom-next-chapter" class="bottom-nav-arrow" aria-label="Next chapter">
      <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="3" stroke-linecap="round" stroke-linejoin="round">
        <polyline points="9 18 15 12 9 6"></polyline>
      </svg>
    </button>
    <span id="bottom-book-label">${escapeHtml(book)}</span>
  `;
  container.appendChild(bottomNav);

  bottomNav.querySelector("#bottom-prev-chapter").addEventListener("click", () => {
    const tab = getActiveTab();
    if (!tab) return;
    const result = goPrevChapter(tab.book, tab.chapter);
    tab.book = result.book;
    tab.chapter = result.chapter;
    setCurrentBook(tab.book);
    setCurrentChapter(tab.chapter);
    updateBookTrigger();
    updateChapterSelect();
    document.getElementById("chapter-select").value = tab.chapter;
    renderChapter();
    saveTabsToStorage();
    renderTabBar();
    const verseContainer = document.getElementById("verse-container");
    if (verseContainer) verseContainer.scrollTop = 0;
  });

  bottomNav.querySelector("#bottom-next-chapter").addEventListener("click", () => {
    const tab = getActiveTab();
    if (!tab) return;
    const result = goNextChapter(tab.book, tab.chapter);
    tab.book = result.book;
    tab.chapter = result.chapter;
    setCurrentBook(tab.book);
    setCurrentChapter(tab.chapter);
    updateBookTrigger();
    updateChapterSelect();
    document.getElementById("chapter-select").value = tab.chapter;
    renderChapter();
    saveTabsToStorage();
    renderTabBar();
    const verseContainer = document.getElementById("verse-container");
    if (verseContainer) verseContainer.scrollTop = 0;
  });

  setupVerseSelection(textBlock);
  setupStrongTooltips(textBlock);
  prefetchAdjacent(book, chapter);
  updateAiSelectionHeader();
}

// --- Verse Selection ---

function setupStrongTooltips(container) {
  let tooltip = document.getElementById("strongs-tooltip");
  if (!tooltip) {
    tooltip = document.createElement("div");
    tooltip.id = "strongs-tooltip";
    tooltip.className = "strongs-tooltip";
    document.body.appendChild(tooltip);
  }

  tooltip.style.display = "none";

  container.addEventListener("mouseenter", (e) => {
    const word = e.target.closest(".strongs-word");
    if (!word) {
      tooltip.style.display = "none";
      return;
    }

    const strongs = word.dataset.strongs;
    const orig = word.dataset.orig;

    tooltip.innerHTML = `<span class="tooltip-strongs">${strongs}</span> <span class="tooltip-orig">${orig}</span>`;
    tooltip.style.display = "block";

    const rect = word.getBoundingClientRect();
    tooltip.style.left = `${rect.left + rect.width / 2 - tooltip.offsetWidth / 2}px`;
    tooltip.style.top = `${rect.top - tooltip.offsetHeight - 8}px`;
  }, true);

  container.addEventListener("mousemove", (e) => {
    const word = e.target.closest(".strongs-word");
    if (!word) return;

    const rect = word.getBoundingClientRect();
    tooltip.style.left = `${rect.left + rect.width / 2 - tooltip.offsetWidth / 2}px`;
    tooltip.style.top = `${rect.top - tooltip.offsetHeight - 8}px`;
  });

  container.addEventListener("mouseleave", (e) => {
    const word = e.target.closest(".strongs-word");
    if (word) {
      tooltip.style.display = "none";
    }
  }, true);
}

function setupVerseSelection(container) {
  let lastClickedVerse = null;

  // Long-press gesture (touch and mouse alike): pointerdown on a verse
  // starts a timer; if it elapses without pointerup, pointercancel, or
  // >10px of movement, the verse is toggled in the selection and the
  // click that follows pointerup is suppressed via longPressFired.
  const LONG_PRESS_MS = 450;
  const LONG_PRESS_MOVE_THRESHOLD_PX = 10;
  let longPressTimer = null;
  let longPressStartPos = null;
  let longPressFired = false;

  container.addEventListener("pointerdown", (e) => {
    const verse = e.target.closest(".verse");
    if (!verse) return;
    longPressFired = false;
    longPressStartPos = { x: e.clientX, y: e.clientY };
    clearTimeout(longPressTimer);
    longPressTimer = setTimeout(() => {
      longPressTimer = null;
      longPressFired = true;
      const tab = getActiveTab();
      if (!tab) return;
      const vi = Number(verse.dataset.verse);
      if (tab.selectedVerses.has(vi)) {
        tab.selectedVerses.delete(vi);
        verse.classList.remove("selected");
      } else {
        tab.selectedVerses.add(vi);
        verse.classList.add("selected");
      }
      lastClickedVerse = vi;
      updateSendButtonState();
    }, LONG_PRESS_MS);
  });

  container.addEventListener("pointermove", (e) => {
    if (!longPressTimer || !longPressStartPos) return;
    const dx = e.clientX - longPressStartPos.x;
    const dy = e.clientY - longPressStartPos.y;
    if (Math.hypot(dx, dy) > LONG_PRESS_MOVE_THRESHOLD_PX) {
      clearTimeout(longPressTimer);
      longPressTimer = null;
    }
  });

  const cancelLongPress = () => {
    clearTimeout(longPressTimer);
    longPressTimer = null;
    longPressStartPos = null;
  };
  container.addEventListener("pointerup", cancelLongPress);
  container.addEventListener("pointercancel", cancelLongPress);

  container.addEventListener("click", (e) => {
    const verse = e.target.closest(".verse");
    if (!verse) return;

    // A long-press already toggled this verse; skip the click that
    // follows pointerup so the toggle is not overwritten.
    if (longPressFired) {
      longPressFired = false;
      return;
    }

    e.preventDefault();
    const clickedIndex = Number(verse.dataset.verse);
    const allVerses = container.querySelectorAll(".verse");
    const tab = getActiveTab();
    if (!tab) return;

    // Tap, tap = range: when the selection is exactly the single anchor
    // verse and a different verse is tapped, extend to the contiguous
    // inclusive range anchor -> tapped verse.
    const anchorIsSoleSelection =
      lastClickedVerse !== null &&
      tab.selectedVerses.size === 1 &&
      tab.selectedVerses.has(lastClickedVerse);

    if (e.shiftKey && lastClickedVerse !== null) {
      tab.selectedVerses.clear();
      allVerses.forEach((v) => v.classList.remove("selected"));

      const start = Math.min(lastClickedVerse, clickedIndex);
      const end = Math.max(lastClickedVerse, clickedIndex);
      allVerses.forEach((v) => {
        const vi = Number(v.dataset.verse);
        if (vi >= start && vi <= end) {
          tab.selectedVerses.add(vi);
          v.classList.add("selected");
        }
      });
    } else if (e.ctrlKey || e.metaKey) {
      const vi = clickedIndex;
      if (tab.selectedVerses.has(vi)) {
        tab.selectedVerses.delete(vi);
        verse.classList.remove("selected");
      } else {
        tab.selectedVerses.add(vi);
        verse.classList.add("selected");
      }
    } else if (anchorIsSoleSelection && lastClickedVerse !== clickedIndex) {
      const start = Math.min(lastClickedVerse, clickedIndex);
      const end = Math.max(lastClickedVerse, clickedIndex);
      allVerses.forEach((v) => {
        const vi = Number(v.dataset.verse);
        if (vi >= start && vi <= end) {
          tab.selectedVerses.add(vi);
          v.classList.add("selected");
        }
      });
    } else {
      tab.selectedVerses.clear();
      allVerses.forEach((v) => v.classList.remove("selected"));
      tab.selectedVerses.add(clickedIndex);
      verse.classList.add("selected");
    }

    lastClickedVerse = clickedIndex;
    updateSendButtonState();
  });
}

async function getSelectedText() {
  const tab = getActiveTab();
  if (!tab) return "";
  const verses = await getChapter(tab.book, tab.chapter);
  if (!verses || !verses.length) return "";

  const verseMap = {};
  for (const v of verses) {
    verseMap[v.number] = v.text;
  }

  const sortedSelection = Array.from(tab.selectedVerses).sort((a, b) => a - b);
  const parts = [];
  for (const v of sortedSelection) {
    const text = verseMap[v];
    if (text) {
      parts.push(`Verse ${v}: ${text}`);
    }
  }
  return `${formatReference(tab.book, tab.chapter, "")}\n\n${parts.join("\n")}`;
}

async function getChapterText() {
  const tab = getActiveTab();
  if (!tab) return "";
  const verses = await getChapter(tab.book, tab.chapter);
  if (!verses || !verses.length) return "";

  const parts = [];
  for (const v of verses) {
    if (v.text) {
      parts.push(`Verse ${v.number}: ${v.text}`);
    }
  }
  return `${formatReference(tab.book, tab.chapter, "")}\n\n${parts.join("\n")}`;
}

function updateSendButtonState() {
  // Keep the Review tab's "Use Selected Verses" button in sync with the
  // Bible's click-to-highlight selection (per-tab selectedVerses set),
  // and mirror the same state onto the copy-selection chip.
  const btn = document.getElementById("review-use-selection-btn");
  const tab = getActiveTab();
  const has = !!(tab && tab.selectedVerses && tab.selectedVerses.size > 0);
  if (btn) {
    btn.disabled = !has;
    btn.title = has
      ? "Fill the review form from the highlighted verses"
      : "Click verses in the Bible to highlight them first (Shift-click selects a range)";
  }
  updateCopyChipVisibility();
}

function buildVerseRangeString(verseSet) {
  const sorted = Array.from(verseSet).sort((a, b) => a - b);
  if (sorted.length === 0) return "";
  const parts = [];
  let runStart = sorted[0];
  let prev = sorted[0];
  for (let i = 1; i <= sorted.length; i++) {
    const v = sorted[i];
    if (v === prev + 1) { prev = v; continue; }
    parts.push(runStart === prev ? String(runStart) : `${runStart}-${prev}`);
    if (i < sorted.length) { runStart = v; prev = v; }
  }
  return parts.join(",");
}

function useSelectedVersesForReview() {
  const errEl = document.getElementById("review-error");
  const tab = getActiveTab();
  if (!tab || !tab.selectedVerses || tab.selectedVerses.size === 0) {
    if (errEl) {
      errEl.textContent = "No verses highlighted. Click verses in the Bible (Shift-click for a range, Ctrl-click to add more) to select them.";
      errEl.style.display = "block";
      setTimeout(() => { errEl.style.display = "none"; }, 5000);
    }
    return;
  }
  const rangeStr = buildVerseRangeString(tab.selectedVerses);
  let idx = reviewPassages.findIndex(p => !p.book && !p.chapter && !p.verses);
  if (idx === -1) idx = 0;
  reviewPassages[idx] = { book: tab.book, chapter: String(tab.chapter), verses: rangeStr };
  renderPassageSlots();
  updateGenerateButtonState();
  if (errEl) errEl.style.display = "none";
}

// --- LLM Integration ---

function bindKeyboardShortcuts() {
  document.addEventListener("keydown", (e) => {
    if ((e.ctrlKey || e.metaKey) && e.key === "Enter") {
      e.preventDefault();
      const tab = getActiveTab();
      if (tab) {
        sendToAIWithIntent(DEFAULT_INTENT);
      }
    }
    if ((e.ctrlKey || e.metaKey) && e.key === "t") {
      e.preventDefault();
      if (isPrayerMode) {
        createPrayerTab("New List");
      } else {
        const active = getActiveTab();
        createTab(active ? active.book : "Genesis", active ? active.chapter : 1);
      }
    }
    if ((e.ctrlKey || e.metaKey) && e.key === "w") {
      e.preventDefault();
      if (isPrayerMode) {
        if (activePrayerTabId) closePrayerTab(activePrayerTabId);
      } else {
        if (activeTabId) closeTab(activeTabId);
      }
    }
    if ((e.altKey) && e.key >= "1" && e.key <= "9") {
      e.preventDefault();
      const idx = Number(e.key) - 1;
      if (isPrayerMode) {
        if (idx < prayerTabs.length) {
          switchToPrayerTab(prayerTabs[idx].id);
        }
      } else {
        if (idx < tabs.length) {
          switchToTab(tabs[idx].id);
        }
      }
    }
  });
}

function handleFollowUp() {
  const input = document.getElementById("ai-input");
  if (!input) return;
  const text = input.value.trim();
  if (!text || isLoading) return;
  input.value = "";
  sendToAI(null, text);
}

function handleFollowUpFromText(text) {
  if (!text || isLoading) return;
  sendToAI(null, text);
}

function initAiInput() {
  const sendBtn = document.getElementById("ai-send-btn");
  const input = document.getElementById("ai-input");
  if (sendBtn) {
    sendBtn.addEventListener("click", handleFollowUp);
  }
  if (input) {
    input.addEventListener("keydown", (e) => {
      if (e.key === "Enter" && !e.shiftKey) {
        e.preventDefault();
        handleFollowUp();
      }
    });
  }
}

async function sendToAI(intentKey, followUpText) {
  const tab = getActiveTab();
  if (isLoading || !tab) return;

  // Auto-expand the panel if the user collapsed it and then asks for commentary
  if (isAiPanelCollapsed()) setAiPanelCollapsed(false);

  const commentaryConfig = getCommentaryModel();
  if (!commentaryConfig) {
    const responseEl = document.getElementById("ai-response");
    responseEl.innerHTML = '<p style="color: var(--error);">No commentary model configured. Please select a model in Settings > Models.</p>';
    return;
  }
  const provider = commentaryConfig.provider;
  const responseEl = document.getElementById("ai-response");
  const statusEl = document.getElementById("ai-status");
  let selectedText;
  try {
    selectedText = tab.selectedVerses.size > 0 ? await getSelectedText() : await getChapterText();
  } catch (err) {
    console.error("Error loading Bible data:", err);
    responseEl.innerHTML = '<p style="color: var(--error);">Failed to load Bible data. Please try again.</p>';
    statusEl.textContent = "Failed to load Bible data";
    return;
  }

  isLoading = true;
  try {
    const intent = intentKey || DEFAULT_INTENT;
    const intentLabel = IntentLabels[intent] || IntentLabels[DEFAULT_INTENT];
    const promptString = INTENT_PROMPTS[intent] || INTENT_PROMPTS[DEFAULT_INTENT];
    const finalPrompt = `${promptString}\n\nHere is the text to analyze:\n"${selectedText}"`;

    tab.intent = intent;

    const verbosity = getCommentaryVerbosity();
    const verbosityMap = {
      concise: "Response length: Keep your response brief and to the point. Aim for 2-4 short paragraphs maximum.",
      normal: "Response length: Provide a balanced, moderately detailed response.",
      elaborate: "Response length: Provide a thorough, in-depth response with extensive detail and analysis."
    };
    const verbosityDirective = verbosityMap[verbosity] || verbosityMap.normal;
    const maxTokens = 4096;
    const systemPrompt = `${SYSTEM_PROMPT}\n\n${verbosityDirective}`;

    if (followUpText) {
      tab.chatHistory.push({ role: "user", content: followUpText });
      const userMsg = document.createElement("div");
      userMsg.className = "ai-user-message";
      userMsg.textContent = followUpText;
      responseEl.appendChild(userMsg);
      responseEl.scrollTop = responseEl.scrollHeight;

      const historyEntries = tab.chatHistory.slice(-20);
      const messages = [
        { role: "system", content: systemPrompt },
        ...historyEntries.map(e => ({ role: e.role, content: e.content }))
      ];

      const requestBody = {
        model: commentaryConfig.modelId,
        messages,
        max_tokens: maxTokens,
        temperature: 0.7
      };

      console.log("[ai] AI follow-up request", {
        provider: provider.name,
        model: commentaryConfig.modelId,
        messageCount: requestBody.messages.length,
        maxTokens: requestBody.max_tokens,
        verbosity
      });

      await streamAIResponse(provider, responseEl, statusEl, tab, requestBody, { clearResponse: false });

      const lastEntry = tab.chatHistory[tab.chatHistory.length - 1];
      if (lastEntry && lastEntry.role === "assistant") {
        await generateFollowUpQuestions(lastEntry.content, responseEl);
      }
    } else {
      tab.chatHistory = [];
      document.querySelector("#ai-header h2").textContent = `AI: ${intentLabel}`;
      tab.aiTitle = `AI: ${intentLabel}`;

      responseEl.innerHTML = `<span class="loading-spinner"></span> Loading ${intentLabel}...`;
      statusEl.textContent = "Requesting...";

      const requestBody = {
        model: commentaryConfig.modelId,
        messages: [
          { role: "system", content: systemPrompt },
          { role: "user", content: finalPrompt }
        ],
        max_tokens: maxTokens,
        temperature: 0.7
      };

      console.log("[ai] AI request body", {
        provider: provider.name,
        model: commentaryConfig.modelId,
        messageCount: requestBody.messages.length,
        maxTokens: requestBody.max_tokens,
        verbosity
      });

      await streamAIResponse(provider, responseEl, statusEl, tab, requestBody);

      const lastEntry = tab.chatHistory[tab.chatHistory.length - 1];
      if (lastEntry && lastEntry.role === "assistant") {
        await generateFollowUpQuestions(lastEntry.content, responseEl);
      }
    }
  } finally {
    isLoading = false;
  }
}

async function streamAIResponse(provider, responseEl, statusEl, tab, requestBody, options = {}) {
  try {
    const REQUEST_TIMEOUT = 120000;
    const STREAM_IDLE_TIMEOUT = 30000;
    const abortController = new AbortController();
    let activeAbortReason = "";
    const timeoutId = setTimeout(() => {
      activeAbortReason = "Request timed out after 120s";
      abortController.abort();
    }, REQUEST_TIMEOUT);

    const response = await api.aiChat(
      { ...requestBody, providerId: provider.id, stream: true },
      { signal: abortController.signal }
    ).finally(() => clearTimeout(timeoutId));

    if (!response.ok) {
      const errText = await response.text();
      let errMsg = `API returned ${response.status}`;

      if (response.status === 401) {
        errMsg += " - Authentication failed. Check your API key.";
      } else if (response.status === 403) {
        errMsg += " - Forbidden. Check API access permissions.";
      } else if (response.status === 429) {
        errMsg += " - Rate limited. Try again later.";
      } else if (response.status === 503) {
        errMsg += " - Service overloaded. Try again later.";
      } else if (response.status === 0 || errText.includes("Failed to fetch")) {
        errMsg = "Network error reaching the server API. Check that the API service is running.";
      } else {
        errMsg += `: ${errText.substring(0, 200)}`;
      }

      const errP = document.createElement("p");
      errP.style.color = "var(--error)";
      errP.textContent = errMsg;
      responseEl.appendChild(errP);
      statusEl.textContent = "Error";
      tab.aiStatus = "Error";
      return;
    }

    const reader = response.body.getReader();
    const decoder = new TextDecoder();
    let fullText = "";
    let reasoningBuffer = "";
    let buffer = "";

    const streamingEl = document.createElement("div");
    streamingEl.className = "ai-assistant-message streaming-response";
    streamingEl.innerHTML = `<span class="loading-spinner"></span>`;
    if (options.clearResponse !== false) {
      responseEl.innerHTML = "";
    }
    responseEl.appendChild(streamingEl);

    statusEl.textContent = "Streaming...";
    tab.aiStatus = "Streaming...";

    let streamIdleTimer = null;
    let streamedChunks = 0;
    const resetStreamIdleTimer = () => {
      if (streamIdleTimer) clearTimeout(streamIdleTimer);
      streamIdleTimer = setTimeout(() => {
        activeAbortReason = "Stream stalled for 30s";
        abortController.abort();
      }, STREAM_IDLE_TIMEOUT);
    };

    resetStreamIdleTimer();

    try {
      while (true) {
        const { done, value } = await reader.read();
        if (done) break;

        clearTimeout(streamIdleTimer);
        buffer += decoder.decode(value, { stream: true });
        const lines = buffer.split("\n");
        buffer = lines.pop() || "";

        for (const line of lines) {
          const trimmed = line.trim();
          if (!trimmed) continue;

          let dataStr = trimmed;
          if (trimmed.startsWith("data: ")) {
            dataStr = trimmed.slice(6);
          }
          if (dataStr === "[DONE]") break;

          try {
            const json = JSON.parse(dataStr);

            // Collect reasoning_content separately if model uses a reasoning model
            const reasoningContent =
              json.choices?.[0]?.delta?.reasoning_content ||
              json.choices?.[0]?.delta?.reasoning ||
              json.choices?.[0]?.delta?.reason ||
              "";
            if (reasoningContent) {
              reasoningBuffer += reasoningContent;
            }

            const delta =
              json.choices?.[0]?.delta?.content ||
              json.choices?.[0]?.delta?.text ||
              json.choices?.[0]?.text ||
              json.content ||
              json.response ||
              json.message?.content ||
              "";
            if (delta) {
              streamedChunks += 1;
              fullText += delta;
              if (streamedChunks % 50 === 0) {
                streamingEl.innerHTML = renderMarkdown(stripThinkingTags(fullText));
                responseEl.scrollTop = responseEl.scrollHeight;
              }
            }
          } catch {
            // Skip unparseable chunks
          }
        }

        resetStreamIdleTimer();
      }

      // Strip thinking tags from content
      let finalText = "";
      if (fullText) {
        finalText = stripThinkingTags(fullText);
      }

      // If regular content is empty but model produced reasoning, use reasoning as fallback
      if (!finalText && reasoningBuffer) {
        finalText = stripThinkingTags(reasoningBuffer);
      }

      if (finalText) {
        streamingEl.innerHTML = renderMarkdown(finalText);
        responseEl.scrollTop = responseEl.scrollHeight;
      }

      clearTimeout(streamIdleTimer);
    } catch (streamErr) {
      if (streamIdleTimer) clearTimeout(streamIdleTimer);

      if (streamErr.name === "AbortError") {
        let abortFinalText = "";
        if (fullText) {
          abortFinalText = stripThinkingTags(fullText);
        }
        // Fallback to reasoning content if regular content is empty
        if (!abortFinalText && reasoningBuffer) {
          abortFinalText = stripThinkingTags(reasoningBuffer);
        }
        if (abortFinalText) {
          streamingEl.innerHTML = renderMarkdown(abortFinalText);
          tab.aiStatus = activeAbortReason === "Stream stalled for 30s"
            ? "Streaming interrupted: no stream data for 30s. Partial result shown."
            : "Streaming interrupted: request timed out after 120s. Partial result shown.";
          statusEl.textContent = tab.aiStatus;
        } else {
          streamingEl.innerHTML = '<p style="color: var(--error);">' + escapeHtml(activeAbortReason === "Stream stalled for 30s"
            ? "No response data for 30s. Try again."
            : "Request timed out after 120s. Try again.") + '</p>';
          tab.aiStatus = "Error";
          statusEl.textContent = "Error";
        }
      } else {
        throw streamErr;
      }
    }

    if (abortController.signal.aborted) {
      return;
    }

    // Recompute finalText for post-stream checks (may have been set in catch block)
    let postStreamText = "";
    if (fullText) {
      postStreamText = stripThinkingTags(fullText);
    }
    if (!postStreamText && reasoningBuffer) {
      postStreamText = stripThinkingTags(reasoningBuffer);
    }

    if (!postStreamText) {
      console.warn("[ai] empty response after streaming", {
        streamedChunks,
        fullTextLength: fullText.length,
        reasoningBufferLength: reasoningBuffer.length,
        model: requestBody.model,
        endpoint: provider.endpoint
      });
      responseEl.innerHTML = '<p class="selection-hint">Received empty response from API. Check console for details.</p>';
    }

    if (postStreamText) {
      tab.chatHistory.push({ role: "assistant", content: postStreamText });
      if (tab.chatHistory.length > 20) {
        tab.chatHistory = tab.chatHistory.slice(-20);
      }
      tab.aiResponse = responseEl.innerHTML;
      tab.aiStatus = "Response ready";
      statusEl.textContent = "Response ready";
    }
  } catch (err) {
    const msg = err.message || "Unknown error";
    let displayMsg = `Request failed: ${msg}`;

    if (err.name === "AbortError") {
      displayMsg = "Request interrupted. Try again.";
    } else if (msg.includes("Failed to fetch") || msg.includes("NetworkError")) {
      displayMsg = `Network error reaching the server API. Check that the API service is running.`;
    }

    const errP = document.createElement("p");
    errP.style.color = "var(--error)";
    errP.textContent = displayMsg;
    responseEl.appendChild(errP);
    statusEl.textContent = "Error";
    tab.aiStatus = "Error";
  }
}

async function generateFollowUpQuestions(commentaryText, responseEl) {
  const modelConfig = getCommentaryModel();
  if (!modelConfig) return;

  const provider = modelConfig.provider;

  const prompt = `Read the following Bible commentary carefully. Generate exactly 3 thoughtful follow-up questions a reader might want to ask a theologian about this commentary. Output only the 3 questions, one per line, with no numbering, bullets, or extra text.\n\n${commentaryText}`;

  try {
    console.log("[followup] Generating follow-up questions", { model: modelConfig.modelId, commentaryLength: commentaryText.length });

    const res = await api.aiChatJson({
      providerId: provider.id,
      model: modelConfig.modelId,
      messages: [
        { role: "system", content: "You are a helpful Bible study assistant. Generate concise, thoughtful questions." },
        { role: "user", content: prompt }
      ],
      max_tokens: 1024,
      temperature: 0.3
    });

    if (!res.ok) {
      console.warn("[followup] HTTP error", { status: res.status, statusText: res.statusText });
      return;
    }

    const data = await res.json();
    let content = data.choices?.[0]?.message?.content || data.choices?.[0]?.text || "";
    if (!content) {
      console.warn("[followup] Empty response content", { choices: data.choices });
      return;
    }

    // Strip thinking/reasoning tags that some models output
    content = stripThinkingTags(content);

    // Parse: split by newlines, strip numbering/bullets, filter empty lines
    let rawLines = content
      .split("\n")
      .map(q => q.replace(/^[\d\-\*\•]+\s*/, "").trim())
      .filter(Boolean);

    console.log("[followup] Raw lines from model", { count: rawLines.length, lines: rawLines });

    // If we got fewer than 3 lines, try splitting on question marks to recover
    // questions that were output on a single line or in a paragraph format
    if (rawLines.length < 3) {
      const joined = rawLines.join(" ");
      rawLines = joined
        .split(/\?(?=\s*(?:[A-Z]|\d|\-|\*|$))/)
        .map(part => part.trim() + "?")
        .filter(Boolean);
      console.log("[followup] After question-mark split", { count: rawLines.length, lines: rawLines });
    }

    // Filter to only lines that look like questions (end with '?' or contain question words)
    const questions = rawLines
      .filter(line => line.endsWith("?") || /\b(why|how|what|who|when|where|which|could|would|should)\b/i.test(line))
      .slice(0, 3);

    console.log("[followup] Filtered questions", { count: questions.length, questions });

    if (questions.length === 0) {
      console.warn("[followup] No valid questions extracted from model response");
      return;
    }

    const container = document.createElement("div");
    container.className = "follow-up-questions";

    for (const q of questions) {
      const btn = document.createElement("button");
      btn.type = "button";
      btn.className = "follow-up-btn";
      btn.textContent = q;
      btn.addEventListener("click", () => {
        container.remove();
        handleFollowUpFromText(q);
      });
      container.appendChild(btn);
    }

    responseEl.appendChild(container);
    responseEl.scrollTop = responseEl.scrollHeight;
  } catch (err) {
    console.warn("[followup] Exception generating follow-up questions", err);
  }
}

// --- Thinking/Reasoning Tag Stripper ---

function stripThinkingTags(text) {
  if (!text) return text;
  let result = text;
  // DeepSeek R1 / OpenAI reasoning / various models use these tags
  result = result
    .replace(/<think[\s>][\s\S]*?<\/think>/gi, "")
    .replace(/<thinking[\s>][\s\S]*?<\/thinking>/gi, "")
    .replace(/<reasoning[\s>][\s\S]*?<\/reasoning>/gi, "")
    .replace(/<thought[\s>][\s\S]*?<\/thought>/gi, "")
    .replace(/<antThinking[\s>][\s\S]*?<\/antThinking>/gi, "")
    .replace(/<thinking_process[\s>][\s\S]*?<\/thinking_process>/gi, "")
    // Gemma reasoning models wrap thinking in explicit markers
    .replace(/%%THINKING%%[\s\S]*?%%THINKING%%/gi, "")
    .replace(/%%THOUGHT%%[\s\S]*?%%THOUGHT%%/gi, "")
  // Catch any <think...> or <reason...> or <thought...> variant
    .replace(/<think[-_\w]*[\s>][\s\S]*?<\/think[-_\w]*>/gi, "")
    .replace(/<reason[-_\w]*[\s>][\s\S]*?<\/reason[-_\w]*>/gi, "")
    .replace(/<thought[-_\w]*[\s>][\s\S]*?<\/thought[-_\w]*>/gi, "")
    .trim();
  return result;
}

// --- Markdown Renderer ---

function escapeHtml(text) {
  const div = document.createElement("div");
  div.textContent = text;
  return div.innerHTML;
}

function renderInlineMarkdown(text) {
  let out = escapeHtml(text);
  out = out.replace(/`([^`]+)`/g, "<code>$1</code>");
  out = out.replace(/\*\*\*(.+?)\*\*\*/g, "<strong><em>$1</em></strong>");
  out = out.replace(/\*\*(.+?)\*\*/g, "<strong>$1</strong>");
  out = out.replace(/\*(.+?)\*/g, "<em>$1</em>");
  return out;
}

function isHorizontalRule(line) {
  const trimmed = line.trim();
  const collapsed = trimmed.replace(/\s+/g, "");
  if (collapsed.length < 3) return false;
  const ch = collapsed[0];
  if (ch === "-" || ch === "*" || ch === "_") {
    return [...collapsed].every(c => c === ch);
  }
  return false;
}

function renderMarkdown(text) {
  if (!text) return "";

  const lines = text.replace(/\r\n/g, "\n").replace(/\r/g, "\n").split("\n");
  let html = "";
  let i = 0;
  let inFencedCode = false;
  let codeLang = "";
  let codeLines = [];
  let inUl = false;
  let inOl = false;

  function closeList() {
    if (inUl) { html += "</ul>"; inUl = false; }
    if (inOl) { html += "</ol>"; inOl = false; }
  }

  function closePara() {
    if (paraBuf) { html += "<p>" + paraBuf + "</p>"; paraBuf = ""; }
  }

  let paraBuf = "";

  function emitPara() { closePara(); }

  while (i < lines.length) {
    const line = lines[i];
    const trimmed = line.trim();

    if (inFencedCode) {
      if (trimmed.startsWith("```")) {
        codeLines.push("</code></pre>");
        const all = codeLines.join("");
        html += all;
        inFencedCode = false;
        codeLang = "";
        codeLines = [];
        closePara();
        i++;
        continue;
      }
      codeLines.push(escapeHtml(line) + "\n");
      i++;
      continue;
    }

    if (trimmed.startsWith("```")) {
      closePara();
      closeList();
      inFencedCode = true;
      codeLang = trimmed.slice(3).trim() || "";
      codeLines = [`<pre><code class="language-${escapeHtml(codeLang)}">`];
      i++;
      continue;
    }

    if (trimmed === "") {
      emitPara();
      closeList();
      i++;
      continue;
    }

    if (isHorizontalRule(line)) {
      emitPara();
      closeList();
      html += "<hr class=\"markdown-hr\">";
      i++;
      continue;
    }

    const headingMatch = trimmed.match(/^(#{1,3})\s+(.+)$/);
    if (headingMatch) {
      emitPara();
      closeList();
      const level = headingMatch[1].length;
      html += `<h${level}>${renderInlineMarkdown(headingMatch[2])}</h${level}>`;
      i++;
      continue;
    }

    const ulMatch = trimmed.match(/^[\-\*\+]\s+(.+)$/);
    if (ulMatch) {
      emitPara();
      if (inOl) { html += "</ol>"; inOl = false; }
      if (!inUl) { html += "<ul>"; inUl = true; }
      html += `<li>${renderInlineMarkdown(ulMatch[1])}</li>`;
      i++;
      continue;
    }

    const olMatch = trimmed.match(/^\d+\.\s+(.+)$/);
    if (olMatch) {
      emitPara();
      if (inUl) { html += "</ul>"; inUl = false; }
      if (!inOl) { html += "<ol>"; inOl = true; }
      html += `<li>${renderInlineMarkdown(olMatch[1])}</li>`;
      i++;
      continue;
    }

    closeList();
    if (paraBuf) paraBuf += "<br>";
    paraBuf += renderInlineMarkdown(trimmed);
    i++;
  }

  if (inFencedCode) {
    codeLines.push("</code></pre>");
    html += codeLines.join("");
  }

  emitPara();
  closeList();

  return sanitizeHtml(html);
}

function sanitizeHtml(html) {
  const div = document.createElement("div");
  div.innerHTML = html;

  const scripts = div.querySelectorAll("script");
  for (const script of scripts) {
    script.remove();
  }

  const allElements = div.querySelectorAll("*");
  for (const el of allElements) {
    const attrs = Array.from(el.attributes);
    for (const attr of attrs) {
      if (attr.name.startsWith("on")) {
        el.removeAttribute(attr.name);
      } else if (attr.name === "href" || attr.name === "src") {
        const val = attr.value;
        if (val && val.toLowerCase().startsWith("javascript:")) {
          el.removeAttribute(attr.name);
        }
      }
    }
  }

  return div.innerHTML;
}

// --- Shared rich text editor ---

function initRichEditor(textarea, onChange) {
  if (!textarea) return null;
  if (textarea.classList.contains("rich-editor")) return textarea;

  const editor = document.createElement("div");
  editor.id = textarea.id;
  editor.className = "rich-editor";
  editor.contentEditable = "true";
  editor.spellcheck = true;
  editor.dataset.placeholder = textarea.placeholder || "";
  textarea.replaceWith(editor);

  const toolbar = document.createElement("div");
  toolbar.className = "rich-editor-toolbar";
  const mobileQuery = window.matchMedia("(max-width: 768px)");
  toolbar.classList.toggle("rich-editor-toolbar--floating", mobileQuery.matches);
  toolbar.setAttribute("role", "toolbar");
  toolbar.setAttribute("aria-label", "Text formatting");
  editor.parentNode.insertBefore(toolbar, editor);

  let savedRange = null;
  const rememberSelection = () => {
    const selection = window.getSelection();
    if (selection.rangeCount > 0 && editor.contains(selection.anchorNode) && editor.contains(selection.focusNode)) {
      savedRange = selection.getRangeAt(0).cloneRange();
    }
  };
  const restoreSelection = () => {
    editor.focus();
    if (!savedRange || !editor.contains(savedRange.commonAncestorContainer)) return;
    const selection = window.getSelection();
    selection.removeAllRanges();
    selection.addRange(savedRange);
  };
  const runCommand = (command, value = null) => {
    rememberSelection();
    restoreSelection();
    document.execCommand(command, false, value);
    rememberSelection();
    scheduleFloatingUpdate();
  };

  // Wrap the current selection (or caret) in a <span style="font-size: Npt">.
  // execCommand("fontSize") only supports the legacy 1-7 scale, so pt sizes
  // need an explicit wrapper.
  const applyFontSize = (pt) => {
    rememberSelection();
    restoreSelection();
    const selection = window.getSelection();
    if (!selection.rangeCount) return;
    const range = selection.getRangeAt(0);
    const span = document.createElement("span");
    span.style.fontSize = pt + "pt";
    if (range.collapsed) {
      span.appendChild(document.createTextNode("\u200b"));
      range.insertNode(span);
      range.setStart(span.firstChild, 1);
      range.collapse(true);
      selection.removeAllRanges();
      selection.addRange(range);
    } else {
      try {
        range.surroundContents(span);
      } catch {
        span.appendChild(range.extractContents());
        range.insertNode(span);
      }
    }
    rememberSelection();
    scheduleFloatingUpdate();
  };

  const addButton = (label, command, glyph) => {
    const button = document.createElement("button");
    button.type = "button";
    button.className = "rich-editor-button";
    const fullLabel = document.createElement("span");
    fullLabel.className = "btn-full";
    fullLabel.textContent = label;
    const glyphLabel = document.createElement("span");
    glyphLabel.className = "btn-glyph";
    glyphLabel.textContent = glyph;
    glyphLabel.setAttribute("aria-hidden", "true");
    button.append(fullLabel, glyphLabel);
    button.title = label;
    button.setAttribute("aria-label", label);
    button.dataset.command = command;
    const run = () => runCommand(command);
    button.addEventListener("mousedown", (event) => {
      event.preventDefault();
      run();
    });
    button.addEventListener("click", (event) => {
      if (event.detail === 0) run();
    });
    toolbar.appendChild(button);
    return button;
  };
  addButton("Bold", "bold", "B");
  addButton("Italic", "italic", "I");
  addButton("Underline", "underline", "U");
  addButton("Bulleted list", "insertUnorderedList", "•");
  addButton("Numbered list", "insertOrderedList", "1.");
  addButton("Indent", "indent", "→");
  addButton("Outdent", "outdent", "←");

  const rowBreak = document.createElement("span");
  rowBreak.className = "rich-editor-row-break";
  rowBreak.setAttribute("aria-hidden", "true");
  toolbar.appendChild(rowBreak);

  addButton("Undo", "undo", "↩");
  addButton("Redo", "redo", "↪");
  addButton("Clear formatting", "removeFormat", "⌫");

  const headingSelect = document.createElement("select");
  headingSelect.className = "rich-editor-select rich-editor-heading";
  headingSelect.setAttribute("aria-label", "Heading");
  headingSelect.dataset.command = "formatBlock";
  for (const [value, label] of [["<p>", "Normal"], ["<h2>", "Heading 2"], ["<h3>", "Heading 3"]]) {
    const option = document.createElement("option");
    option.value = value;
    option.textContent = label;
    headingSelect.appendChild(option);
  }
  headingSelect.addEventListener("mousedown", (event) => {
    event.preventDefault();
    rememberSelection();
    if (typeof headingSelect.showPicker === "function") {
      try { headingSelect.showPicker(); } catch { /* Keyboard selection remains available. */ }
    }
  });
  headingSelect.addEventListener("change", () => {
    runCommand("formatBlock", headingSelect.value);
    headingSelect.value = "<p>";
  });
  toolbar.appendChild(headingSelect);

  const sizeSelect = document.createElement("select");
  sizeSelect.className = "rich-editor-select rich-editor-font-size";
  sizeSelect.setAttribute("aria-label", "Font size");
  sizeSelect.dataset.command = "fontSize";
  for (const size of [10, 11, 12, 13, 14, 16, 18, 20, 24, 28, 32, 36]) {
    const option = document.createElement("option");
    option.value = String(size);
    option.textContent = size + "pt";
    sizeSelect.appendChild(option);
  }
  sizeSelect.selectedIndex = -1;
  sizeSelect.addEventListener("mousedown", (event) => {
    event.preventDefault();
    rememberSelection();
    if (typeof sizeSelect.showPicker === "function") {
      try { sizeSelect.showPicker(); } catch { /* Keyboard selection remains available. */ }
    }
  });
  sizeSelect.addEventListener("change", () => {
    applyFontSize(sizeSelect.value);
    sizeSelect.selectedIndex = -1;
  });
  toolbar.appendChild(sizeSelect);

  const colorWrap = document.createElement("span");
  colorWrap.className = "rich-editor-color-wrap";
  const colorButton = document.createElement("button");
  colorButton.type = "button";
  colorButton.className = "rich-editor-button rich-editor-color-button";
  const colorFullLabel = document.createElement("span");
  colorFullLabel.className = "btn-full";
  colorFullLabel.textContent = "Font color";
  const colorGlyphLabel = document.createElement("span");
  colorGlyphLabel.className = "btn-glyph";
  colorGlyphLabel.textContent = "A";
  colorGlyphLabel.setAttribute("aria-hidden", "true");
  colorButton.append(colorFullLabel, colorGlyphLabel);
  colorButton.title = "Font color";
  colorButton.setAttribute("aria-label", "Font color");
  colorButton.setAttribute("aria-expanded", "false");
  colorButton.dataset.command = "foreColor";
  colorWrap.appendChild(colorButton);
  toolbar.appendChild(colorWrap);

  const palette = document.createElement("div");
  palette.className = "rich-editor-color-palette";
  palette.setAttribute("role", "group");
  palette.setAttribute("aria-label", "Font color palette");
  palette.hidden = true;
  document.body.appendChild(palette);

  const closePalette = () => {
    palette.hidden = true;
    colorButton.setAttribute("aria-expanded", "false");
  };
  const togglePalette = () => {
    if (!palette.hidden) {
      closePalette();
      return;
    }
    const rect = colorButton.getBoundingClientRect();
    palette.hidden = false;
    const paletteWidth = palette.getBoundingClientRect().width || 164;
    const viewport = window.visualViewport;
    const viewportLeft = viewport ? viewport.offsetLeft : 0;
    const viewportWidth = viewport ? viewport.width : window.innerWidth;
    const minLeft = viewportLeft + 8;
    const maxLeft = Math.max(minLeft, viewportLeft + viewportWidth - paletteWidth - 8);
    palette.style.left = `${Math.max(minLeft, Math.min(rect.left, maxLeft))}px`;
    palette.style.top = `${rect.bottom + 4}px`;
    colorButton.setAttribute("aria-expanded", "true");
  };
  colorButton.addEventListener("mousedown", (event) => {
    event.preventDefault();
    rememberSelection();
    togglePalette();
  });
  colorButton.addEventListener("click", (event) => {
    if (event.detail === 0) togglePalette();
  });

  const colors = [
    ["Black", "#000000"],
    ["Burgundy", "#8b1a1a"],
    ["Navy", "#1a2744"],
    ["Gold", "#b8860b"],
    ["Green", "#2d6b30"],
    ["Gray", "#808080"]
  ];
  for (const [name, color] of colors) {
    const swatch = document.createElement("button");
    swatch.type = "button";
    swatch.className = "rich-editor-color-swatch";
    swatch.style.backgroundColor = color;
    swatch.dataset.color = color;
    swatch.dataset.colorName = name.toLowerCase();
    swatch.title = name;
    swatch.setAttribute("aria-label", `Font color: ${name}`);
    const run = () => {
      runCommand("foreColor", color);
      closePalette();
    };
    swatch.addEventListener("mousedown", (event) => {
      event.preventDefault();
      run();
    });
    swatch.addEventListener("click", (event) => {
      if (event.detail === 0) run();
    });
    palette.appendChild(swatch);
  }
  document.addEventListener("click", (event) => {
    if (!palette.hidden && !colorWrap.contains(event.target) && !palette.contains(event.target)) {
      closePalette();
    }
  });

  let floatingDismissed = false;
  let floatingFrame = 0;
  let editorHasFocus = false;

  const floatingContextHasFocus = () => {
    const activeElement = document.activeElement;
    return editorHasFocus || toolbar.contains(activeElement) || palette.contains(activeElement);
  };
  const selectionIsInsideEditor = () => {
    const selection = window.getSelection();
    return selection.rangeCount > 0 &&
      editor.contains(selection.anchorNode) &&
      editor.contains(selection.focusNode);
  };
  const hideFloatingBar = () => {
    if (floatingFrame) {
      cancelAnimationFrame(floatingFrame);
      floatingFrame = 0;
    }
    toolbar.classList.remove("visible");
    toolbar.style.removeProperty("left");
    toolbar.style.removeProperty("top");
    closePalette();
  };
  const positionFloatingBar = () => {
    const selection = window.getSelection();
    let selectionRect = null;
    if (selection.rangeCount > 0 && selectionIsInsideEditor()) {
      const range = selection.getRangeAt(0);
      selectionRect = range.getBoundingClientRect();
      if (!selectionRect.width && !selectionRect.height) {
        selectionRect = range.getClientRects()[0] || selectionRect;
      }
    }
    if (!selectionRect || (!selectionRect.width && !selectionRect.height)) {
      selectionRect = editor.getBoundingClientRect();
    }

    toolbar.classList.add("visible");
    const toolbarRect = toolbar.getBoundingClientRect();
    const viewport = window.visualViewport;
    const viewportLeft = viewport ? viewport.offsetLeft : 0;
    const viewportTop = viewport ? viewport.offsetTop : 0;
    const viewportWidth = viewport ? viewport.width : window.innerWidth;
    const viewportHeight = viewport ? viewport.height : window.innerHeight;
    const margin = 8;
    const gap = 8;
    const minLeft = viewportLeft + margin;
    const maxLeft = Math.max(minLeft, viewportLeft + viewportWidth - toolbarRect.width - margin);
    const desiredLeft = selectionRect.left + selectionRect.width / 2 - toolbarRect.width / 2;
    const left = Math.max(minLeft, Math.min(desiredLeft, maxLeft));

    let top = selectionRect.top - toolbarRect.height - gap;
    if (top < viewportTop + margin) top = selectionRect.bottom + gap;
    const minTop = viewportTop + margin;
    const maxTop = Math.max(minTop, viewportTop + viewportHeight - toolbarRect.height - margin);
    top = Math.max(minTop, Math.min(top, maxTop));

    toolbar.style.left = `${left}px`;
    toolbar.style.top = `${top}px`;
  };
  const updateFloatingBar = () => {
    floatingFrame = 0;
    if (!mobileQuery.matches) {
      hideFloatingBar();
      return;
    }
    const selection = window.getSelection();
    const selectionInside = selectionIsInsideEditor();
    const hasSelection = selectionInside && !selection.isCollapsed;
    if (floatingDismissed || (!floatingContextHasFocus() && !hasSelection)) {
      hideFloatingBar();
      return;
    }
    positionFloatingBar();
  };
  const scheduleFloatingUpdate = () => {
    if (!mobileQuery.matches || floatingDismissed) return;
    if (floatingFrame) cancelAnimationFrame(floatingFrame);
    floatingFrame = requestAnimationFrame(updateFloatingBar);
  };
  const handleMobileChange = (event) => {
    toolbar.classList.toggle("rich-editor-toolbar--floating", event.matches);
    if (!event.matches) {
      floatingDismissed = true;
      hideFloatingBar();
      return;
    }
    floatingDismissed = false;
    scheduleFloatingUpdate();
  };
  if (typeof mobileQuery.addEventListener === "function") {
    mobileQuery.addEventListener("change", handleMobileChange);
  } else {
    mobileQuery.addListener(handleMobileChange);
  }

  editor.addEventListener("focus", () => {
    editorHasFocus = true;
    floatingDismissed = false;
    scheduleFloatingUpdate();
  });
  editor.addEventListener("blur", (event) => {
    editorHasFocus = false;
    const nextTarget = event.relatedTarget;
    if (!nextTarget || (!editor.contains(nextTarget) && !toolbar.contains(nextTarget) && !palette.contains(nextTarget))) {
      floatingDismissed = true;
      hideFloatingBar();
    }
  });
  toolbar.addEventListener("focusin", () => {
    if (selectionIsInsideEditor()) {
      floatingDismissed = false;
      scheduleFloatingUpdate();
    }
  });
  toolbar.addEventListener("focusout", (event) => {
    const nextTarget = event.relatedTarget;
    if (!nextTarget || (!editor.contains(nextTarget) && !toolbar.contains(nextTarget) && !palette.contains(nextTarget))) {
      floatingDismissed = true;
      hideFloatingBar();
    }
  });

  document.addEventListener("selectionchange", () => {
    if (!selectionIsInsideEditor()) {
      floatingDismissed = true;
      hideFloatingBar();
      return;
    }
    rememberSelection();
    if (floatingContextHasFocus()) floatingDismissed = false;
    scheduleFloatingUpdate();
  });
  editor.addEventListener("scroll", scheduleFloatingUpdate);
  window.addEventListener("resize", scheduleFloatingUpdate);
  if (window.visualViewport) {
    window.visualViewport.addEventListener("resize", scheduleFloatingUpdate);
  }

  editor.addEventListener("input", () => {
    rememberSelection();
    floatingDismissed = false;
    scheduleFloatingUpdate();
    if (onChange) onChange(editor);
  });
  editor.addEventListener("keyup", () => {
    rememberSelection();
    floatingDismissed = false;
    scheduleFloatingUpdate();
  });
  editor.addEventListener("mouseup", () => {
    rememberSelection();
    floatingDismissed = false;
    scheduleFloatingUpdate();
  });
  editor.addEventListener("keydown", (event) => {
    if (event.key !== "Tab") return;
    event.preventDefault();
    runCommand(event.shiftKey ? "outdent" : "indent");
  });
  editor.addEventListener("paste", (event) => {
    event.preventDefault();
    const plainText = event.clipboardData ? event.clipboardData.getData("text/plain") : "";
    document.execCommand("insertText", false, plainText);
  });

  return editor;
}

// Returns converted HTML when legacy Markdown was migrated so callers can save it back.
function loadEditorContent(editor, saved) {
  const value = typeof saved === "string" ? saved : "";
  if (!value.trim()) {
    editor.innerHTML = "";
    return null;
  }
  if (value.trim().startsWith("<")) {
    editor.innerHTML = sanitizeHtml(value);
    return null;
  }
  const html = sanitizeHtml(renderMarkdown(value));
  editor.innerHTML = html;
  return html;
}

// --- Service Worker ---

function registerServiceWorker() {
  if ("serviceWorker" in navigator) {
    navigator.serviceWorker.register("sw.js?v=35")
      .then((reg) => {
        console.log("Service worker registered:", reg.scope);
      })
      .catch((err) => {
        console.warn("Service worker registration failed:", err);
      });
  }
}

// --- Prayer Companion Mode ---

function switchMode(mode) {
  isPrayerMode = mode === "prayer";
  const bibleReader = document.getElementById("bible-reader");
  const splitter = document.getElementById("splitter");
  const navigationBar = document.getElementById("navigation-bar");
  const aiPanel = document.getElementById("ai-panel");
  const aiIntentBox = document.getElementById("ai-intent-box");
  const prayerEditor = document.getElementById("prayer-editor");
  const bibleTab = document.getElementById("mode-bible-tab");
  const prayerTab = document.getElementById("mode-prayer-tab");

  bibleTab.classList.toggle("active", mode === "bible");
  prayerTab.classList.toggle("active", mode === "prayer");

  const tabBar = document.getElementById("tab-bar");

  if (isPrayerMode) {
    bibleReader.classList.add("hidden");
    splitter.classList.add("hidden");
    navigationBar.classList.add("hidden");
    aiPanel.classList.add("hidden");
    if (aiIntentBox) aiIntentBox.classList.add("hidden");
    prayerEditor.classList.remove("hidden");
    tabBar.classList.remove("hidden");
    renderTabBar();
    restorePrayerText();
  } else {
    bibleReader.classList.remove("hidden");
    splitter.classList.remove("hidden");
    navigationBar.classList.remove("hidden");
    aiPanel.classList.remove("hidden");
    if (aiIntentBox) aiIntentBox.classList.remove("hidden");
    prayerEditor.classList.add("hidden");
    tabBar.classList.remove("hidden");
    renderTabBar();
    updateCopyChipVisibility();
  }
}

function savePrayerText() {
  const editor = document.getElementById("prayer-textarea");
  const tab = getActivePrayerTab();
  if (editor && editor.isContentEditable && tab) {
    tab.content = editor.innerHTML;
    savePrayerTabsToStorage();
  }
  showPrayerStatus("Saved");
}

function restorePrayerText() {
  const tab = getActivePrayerTab();
  const editor = document.getElementById("prayer-textarea");
  if (!tab || !editor || !editor.isContentEditable) return;
  const converted = loadEditorContent(editor, tab.content);
  if (converted !== null) {
    tab.content = converted;
    savePrayerTabsToStorage();
  }
}

function showPrayerStatus(msg) {
  let status = document.getElementById("prayer-status");
  if (!status) {
    status = document.createElement("span");
    status.id = "prayer-status";
    status.className = "prayer-status";
    status.textContent = msg;
    const toolbar = document.getElementById("prayer-toolbar");
    if (toolbar) {
      toolbar.parentElement.insertBefore(status, toolbar.nextSibling);
    }
  }
  status.textContent = msg;
  status.style.opacity = "1";
  clearTimeout(status._hideTimeout);
  status._hideTimeout = setTimeout(() => {
    status.style.opacity = "0";
  }, 1500);
}

/* --- Rich clipboard helpers --- */

// Legacy rich copy for non-secure contexts (e.g. http:// on a LAN host),
// where navigator.clipboard is unavailable. Selecting a contenteditable
// node and running execCommand('copy') puts both HTML and plain text on
// the clipboard, so email clients receive formatted content.
function legacyRichCopy(htmlContent) {
  const holder = document.createElement("div");
  holder.contentEditable = "true";
  holder.innerHTML = htmlContent;
  holder.style.position = "fixed";
  holder.style.left = "-9999px";
  holder.style.top = "0";
  document.body.appendChild(holder);
  const range = document.createRange();
  range.selectNodeContents(holder);
  const sel = window.getSelection();
  const prevRanges = [];
  for (let i = 0; i < sel.rangeCount; i++) prevRanges.push(sel.getRangeAt(i));
  sel.removeAllRanges();
  sel.addRange(range);
  let ok = false;
  try {
    ok = document.execCommand("copy");
  } catch {
    ok = false;
  }
  sel.removeAllRanges();
  for (const r of prevRanges) sel.addRange(r);
  document.body.removeChild(holder);
  return ok;
}

// Copy rich HTML + plain-text fallback. Returns a promise resolving to true on success.
async function richCopy(htmlContent, plainText) {
  if (navigator.clipboard && navigator.clipboard.write && typeof ClipboardItem !== "undefined") {
    try {
      const item = new ClipboardItem({
        "text/html": new Blob([htmlContent], { type: "text/html" }),
        "text/plain": new Blob([plainText], { type: "text/plain" })
      });
      await navigator.clipboard.write([item]);
      return true;
    } catch {
      // fall through to legacy copy
    }
  }
  return legacyRichCopy(htmlContent);
}

function buildEmailHtml(bodyHtml, signature, greeting) {
  let html = '<div style="font-family: Georgia, \'Times New Roman\', serif; font-size: 14px; line-height: 1.6;">';
  if (greeting) {
    html += '<p style="margin-bottom: 12px;">' + escapeHtml(greeting).replace(/\n/g, "<br>") + "</p>";
  }
  html += bodyHtml;
  if (signature) {
    html += '<p style="margin-top: 16px;">' + escapeHtml(signature).replace(/\n/g, "<br>") + "</p>";
  }
  html += "</div>";
  return html;
}

async function copyPrayerToClipboard() {
  const editor = document.getElementById("prayer-textarea");
  const plainFromInnerText = editor ? editor.innerText.trim() : "";
  if (!plainFromInnerText) {
    showPrayerStatus("Nothing to copy");
    return;
  }
  const signature = getPrayerSignature();
  const htmlContent = buildEmailHtml(sanitizeHtml(editor.innerHTML), signature, "");
  const plainText = plainFromInnerText + "\n\n" + signature;

  const ok = await richCopy(htmlContent, plainText);
  showPrayerStatus(ok ? "Copied" : "Copy failed");
}

let isEnhancingPrayer = false;

async function enhancePrayerWithAI() {
  if (isEnhancingPrayer) return;
  const editor = document.getElementById("prayer-textarea");
  const text = editor.innerText.trim();
  if (!text) {
    showPrayerStatus("Nothing to enhance");
    return;
  }
  const modelConfig = getCommentaryModel();
  if (!modelConfig) {
    showPrayerStatus("No model configured");
    return;
  }
  const provider = modelConfig.provider;

  const userPrompt = `PRAYER INPUT:\n\n${text}\n\nPRAY LIST:`;

  editor.dataset.originalHtml = editor.innerHTML;
  isEnhancingPrayer = true;
  showPrayerStatus("Enhancing with AI...");

  const requestBody = {
    model: modelConfig.modelId,
    messages: [
      { role: "system", content: PRAYER_SYSTEM_PROMPT },
      { role: "user", content: userPrompt }
    ],
    max_tokens: 12000,
    temperature: 0.3
  };

  console.log("[prayer] AI request body", {
    provider: provider.name,
    model: modelConfig.modelId,
    messageCount: requestBody.messages.length,
    systemPromptLength: requestBody.messages[0].content.length,
    userPromptLength: requestBody.messages[1].content.length,
    max_tokens: requestBody.max_tokens,
    stream: requestBody.stream
  });

  try {
    const REQUEST_TIMEOUT = 120000; // 120 seconds
    const STREAM_IDLE_TIMEOUT = 30000; // 30 seconds with no stream data
    const abortController = new AbortController();
    let activeAbortReason = "";
    const timeoutId = setTimeout(() => {
      activeAbortReason = "Request timed out after 120s";
      abortController.abort();
    }, REQUEST_TIMEOUT);

    console.log("[prayer] AI request started", { model: modelConfig.modelId, textLength: text.length });

    const response = await api.aiChat(
      { ...requestBody, providerId: provider.id, stream: true },
      { signal: abortController.signal }
    ).finally(() => clearTimeout(timeoutId));

    if (!response.ok) {
      const errText = await response.text();
      let errMsg = `API returned ${response.status}`;

      if (response.status === 401) {
        errMsg += " - Authentication failed. Check your API key.";
      } else if (response.status === 403) {
        errMsg += " - Forbidden. Check API access permissions.";
      } else if (response.status === 429) {
        errMsg += " - Rate limited. Try again later.";
      } else if (response.status === 503) {
        errMsg += " - Service overloaded. Try again later.";
      } else if (response.status === 0 || errText.includes("Failed to fetch")) {
        errMsg = "Network error. If your API endpoint is local, you may need a CORS proxy.";
      } else {
        errMsg += `: ${errText.substring(0, 200)}`;
      }

      showPrayerStatus(errMsg);
      return;
    }

    const contentType = response.headers.get("content-type") || "";
    const isStreamContentType = contentType.includes("text/event-stream")
      || contentType.includes("text/plain")
      || contentType.includes("application/x-ndjson");
    const isSSE = contentType.includes("text/event-stream");
    const isNDJSON = contentType.includes("application/x-ndjson");
    console.log("[prayer] response content-type:", contentType, { isSSE, isNDJSON });

    const reader = response.body.getReader();
    const decoder = new TextDecoder();
    let fullText = "";
    let buffer = "";

    showPrayerStatus("Streaming...");
    console.log("[prayer] stream started", { contentType });

    let streamIdleTimer = null;
    let streamedChunks = 0;
    const resetStreamIdleTimer = () => {
      if (streamIdleTimer) clearTimeout(streamIdleTimer);
      streamIdleTimer = setTimeout(() => {
        activeAbortReason = "Stream stalled for 30s";
        abortController.abort();
      }, STREAM_IDLE_TIMEOUT);
    };

    resetStreamIdleTimer();

    let reasoningBuffer = ""; // fallback: accumulate reasoning content if regular content is empty
    let finalText = ""; // used both inside stream loop and post-stream check

    try {
      while (true) {
        const { done, value } = await reader.read();
        if (done) break;

        clearTimeout(streamIdleTimer);
        buffer += decoder.decode(value, { stream: true });
        const lines = buffer.split("\n");
        buffer = lines.pop() || "";

        for (const line of lines) {
          const trimmed = line.trim();
          if (!trimmed) continue;

          let dataStr = trimmed;
          if (trimmed.startsWith("data: ")) {
            dataStr = trimmed.slice(6);
          }
          if (dataStr === "[DONE]") break;

          try {
            const json = JSON.parse(dataStr);

            // Collect reasoning_content separately if model uses a reasoning model
            const reasoningContent =
              json.choices?.[0]?.delta?.reasoning_content ||
              json.choices?.[0]?.delta?.reasoning ||
              json.choices?.[0]?.delta?.reason ||
              "";
            if (reasoningContent) {
              reasoningBuffer += reasoningContent;
            }

            const delta =
              json.choices?.[0]?.delta?.content ||
              json.choices?.[0]?.delta?.text ||
              json.choices?.[0]?.text ||
              json.content ||
              json.response ||
              json.message?.content ||
              "";
            if (delta) {
              streamedChunks += 1;
              fullText += delta;
              if (streamedChunks % 50 === 0) {
                editor.innerHTML = sanitizeHtml(stripThinkingTags(fullText));
              }
              if (streamedChunks % 100 === 0) console.log("[prayer] AI streamed", streamedChunks, "chunks");
            }
          } catch {
            // Skip unparseable chunks
          }
        }

        resetStreamIdleTimer();
      }

      // Strip thinking tags, use reasoning buffer as fallback if content is empty
      if (fullText) {
        finalText = stripThinkingTags(fullText);
      }

      // If regular content is empty but model produced reasoning, try extracting from reasoning
      if (!finalText && reasoningBuffer) {
        finalText = stripThinkingTags(reasoningBuffer);
      }

      if (finalText) {
        editor.innerHTML = sanitizeHtml(finalText);
        const tab = getActivePrayerTab();
        if (tab) {
          tab.content = editor.innerHTML;
          savePrayerTabsToStorage();
        }
      } else {
        console.warn("[prayer] fullText is empty after streaming — model may have output only thinking tokens");
      }

      clearTimeout(streamIdleTimer);
    } catch (streamErr) {
      if (streamIdleTimer) clearTimeout(streamIdleTimer);

      if (streamErr.name === "AbortError") {
        let abortFinalText = "";
        if (fullText) {
          abortFinalText = stripThinkingTags(fullText);
        }
        // Fallback to reasoning content if regular content is empty
        if (!abortFinalText && reasoningBuffer) {
          abortFinalText = stripThinkingTags(reasoningBuffer);
        }
        if (abortFinalText) {
          editor.innerHTML = sanitizeHtml(abortFinalText);
          const tab = getActivePrayerTab();
          if (tab) {
            tab.content = editor.innerHTML;
            savePrayerTabsToStorage();
          }
          updateUndoButton();
          if (activeAbortReason === "Stream stalled for 30s") {
            showPrayerStatus("Streaming interrupted: no stream data for 30s. Partial result shown.");
          } else {
            showPrayerStatus("Streaming interrupted: request timed out after 120s. Partial result shown.");
          }
        } else {
          if (activeAbortReason === "Stream stalled for 30s") {
            showPrayerStatus("No response data for 30s. Try again with a shorter input.");
          } else {
            showPrayerStatus("Request timed out after 120s. Try again with a shorter input.");
          }
        }
      } else {
        throw streamErr;
      }
    }

    if (abortController.signal.aborted) {
      return;
    }

    if (!finalText) {
      console.warn("[prayer] empty response after streaming", {
        streamedChunks,
        fullTextLength: fullText.length,
        reasoningBufferLength: reasoningBuffer.length,
        model: modelConfig.modelId,
        endpoint: provider.endpoint,
        contentType
      });
      if (reasoningBuffer) {
        showPrayerStatus("Model output only reasoning/thinking content. Check console for details.");
      } else {
        showPrayerStatus("Received empty response from API.");
      }
    } else {
      updateUndoButton();
      showPrayerStatus("Enhanced");
    }

  } catch (err) {
    const msg = err.message || "Unknown error";
    let displayMsg = `Enhancement failed: ${msg}`;

    if (err.name === "AbortError") {
      if (activeAbortReason === "Stream stalled for 30s") {
        displayMsg = "Stream stalled for 30s. Try again with a shorter input.";
      } else {
        displayMsg = "Request timed out after 120s. Try again with a shorter input.";
      }
    } else if (msg.includes("Failed to fetch") || msg.includes("NetworkError")) {
      displayMsg = "Network error. This is likely a CORS restriction. Try running through a local proxy.";
    }

    showPrayerStatus(displayMsg);
  } finally {
    isEnhancingPrayer = false;
  }
}




function undoPrayerEnhancement() {
  const editor = document.getElementById("prayer-textarea");
  const original = editor.dataset.originalHtml;
  if (original === undefined) {
    showPrayerStatus("Nothing to undo");
    return;
  }
  editor.innerHTML = original;
  delete editor.dataset.originalHtml;
  const tab = getActivePrayerTab();
  if (tab) {
    tab.content = editor.innerHTML;
    savePrayerTabsToStorage();
  }
  updateUndoButton();
  showPrayerStatus("Reverted to original");
}

function updateUndoButton() {
  const editor = document.getElementById("prayer-textarea");
  const undoBtn = document.getElementById("undo-prayer-btn");
  if (!undoBtn) return;
  undoBtn.disabled = !editor || editor.dataset.originalHtml === undefined;
}

async function sendPrayerEmail() {
  const tab = getActivePrayerTab();
  if (!tab || !tab.recipients || !tab.recipients.trim()) {
    showPrayerStatus("No recipients configured");
    return;
  }

  const editor = document.getElementById("prayer-textarea");
  const plainFromInnerText = editor ? editor.innerText.trim() : "";
  if (!plainFromInnerText) {
    showPrayerStatus("Nothing to copy");
    return;
  }
  const signature = getPrayerSignature();
  const greeting = getEmailGreeting();
  const subject = getEmailSubject();

  const htmlContent = buildEmailHtml(editor.innerHTML, signature, greeting);
  const plainText = (greeting ? greeting + "\n\n" : "") + plainFromInnerText + "\n\n" + signature;

  try {
    const ok = await richCopy(htmlContent, plainText);
    if (!ok) showPrayerStatus("Copy failed");
  } catch {
    showPrayerStatus("Copy failed");
  }

  const mailtoUrl = `mailto:${encodeURIComponent(tab.recipients)}?subject=${encodeURIComponent(subject)}&body=${encodeURIComponent(plainText)}`;
  window.open(mailtoUrl, "_blank");
  showPrayerStatus("Prayer list copied to clipboard. Opening email...");
}

/* --- Review Mode --- */

function parseVerseRange(rangeStr) {
  const parts = rangeStr.split(",");
  const verses = new Set();
  for (const part of parts) {
    const trimmed = part.trim();
    if (trimmed.includes("-")) {
      const [startStr, endStr] = trimmed.split("-");
      const start = parseInt(startStr, 10);
      const end = parseInt(endStr, 10);
      if (!isNaN(start) && !isNaN(end) && start > 0 && end >= start) {
        for (let v = start; v <= end; v++) {
          verses.add(v);
        }
      }
    } else {
      const num = parseInt(trimmed, 10);
      if (!isNaN(num) && num > 0) {
        verses.add(num);
      }
    }
  }
  return Array.from(verses).sort((a, b) => a - b);
}

function renderReviewSetup() {
  const setupEl = document.getElementById("review-setup");
  const quizEl = document.getElementById("review-quiz");
  if (!setupEl || !quizEl) return;

  if (quizQuestions.length > 0 && currentQuestionIndex < quizQuestions.length) {
    setupEl.style.display = "none";
    quizEl.style.display = "block";
    renderQuiz();
    return;
  }

  setupEl.style.display = "block";
  quizEl.style.display = "none";

  renderPassageSlots();
  updateGenerateButtonState();
}

function renderPassageSlots() {
  const container = document.getElementById("passage-slots");
  if (!container) return;
  container.innerHTML = "";

  if (reviewPassages.length === 0) {
    reviewPassages.push({ book: "", chapter: "", verses: "" });
  }

  reviewPassages.forEach((passage, index) => {
    const slot = createPassageSlot(passage, index);
    container.appendChild(slot);
  });
}

function parseVersesToRange(str) {
  const m = String(str || "").trim().match(/^(\d+)(?:\s*-\s*(\d+))?$/);
  if (!m) return { start: "", end: "" };
  return { start: m[1], end: m[2] || m[1] };
}

function createPassageSlot(passage, index) {
  const slot = document.createElement("div");
  slot.className = "passage-entry";

  // Row 1: book select + remove
  const bookSelect = document.createElement("select");
  bookSelect.className = "passage-book-select";
  bookSelect.innerHTML = '<option value="">Book</option>';
  for (const book of getBooks()) {
    const opt = document.createElement("option");
    opt.value = book;
    opt.textContent = book;
    if (passage.book === book) opt.selected = true;
    bookSelect.appendChild(opt);
  }

  const removeBtn = document.createElement("button");
  removeBtn.type = "button";
  removeBtn.className = "btn-secondary passage-remove-btn";
  removeBtn.textContent = "✕";
  removeBtn.title = "Remove this passage";
  removeBtn.addEventListener("click", () => {
    reviewPassages.splice(index, 1);
    if (reviewPassages.length === 0) {
      reviewPassages.push({ book: "", chapter: "", verses: "" });
    }
    renderPassageSlots();
    updateGenerateButtonState();
  });

  // Row 2: chapter + verse start/end (declared before handlers reference them)
  const rowRange = document.createElement("div");
  rowRange.className = "passage-row-range";

  const chapterSelect = document.createElement("select");
  chapterSelect.className = "passage-chapter-select";
  chapterSelect.innerHTML = '<option value="">Chapter</option>';
  if (passage.book) {
    const maxCh = getChaptersForBook(passage.book);
    for (let c = 1; c <= maxCh; c++) {
      const opt = document.createElement("option");
      opt.value = c;
      opt.textContent = c;
      if (passage.chapter === String(c)) opt.selected = true;
      chapterSelect.appendChild(opt);
    }
  }

  const initRange = parseVersesToRange(passage.verses);
  const startInput = document.createElement("input");
  startInput.type = "number";
  startInput.className = "passage-verse-input";
  startInput.min = "1";
  startInput.placeholder = "Start";
  startInput.value = initRange.start;

  const dash = document.createElement("span");
  dash.className = "passage-range-dash";
  dash.textContent = "–";

  const endInput = document.createElement("input");
  endInput.type = "number";
  endInput.className = "passage-verse-input";
  endInput.min = "1";
  endInput.placeholder = "End";
  endInput.value = initRange.end;

  const syncRange = () => {
    const p = reviewPassages[index];
    const start = parseInt(startInput.value, 10);
    const endRaw = parseInt(endInput.value, 10);
    if (isNaN(start)) {
      p.verses = "";
      updateGenerateButtonState();
      return;
    }
    const end = (isNaN(endRaw) || endRaw < start) ? start : endRaw;
    p.verses = start === end ? String(start) : `${start}-${end}`;
    updateGenerateButtonState();
  };
  startInput.addEventListener("input", syncRange);
  endInput.addEventListener("input", syncRange);

  bookSelect.addEventListener("change", () => {
    const p = reviewPassages[index];
    p.book = bookSelect.value;
    p.chapter = "";
    p.verses = "";
    chapterSelect.value = "";
    startInput.value = "";
    endInput.value = "";
    updateChapterOptions(p.book, chapterSelect);
    updateVerseRangeHint(chapterSelect, startInput, endInput);
    updateGenerateButtonState();
  });

  chapterSelect.addEventListener("change", () => {
    reviewPassages[index].chapter = chapterSelect.value;
    updateVerseRangeHint(chapterSelect, startInput, endInput);
    updateGenerateButtonState();
  });

  rowRange.appendChild(chapterSelect);
  rowRange.appendChild(startInput);
  rowRange.appendChild(dash);
  rowRange.appendChild(endInput);

  slot.appendChild(bookSelect);
  slot.appendChild(removeBtn);
  slot.appendChild(rowRange);

  updateVerseRangeHint(chapterSelect, startInput, endInput);

  return slot;
}

function updateChapterOptions(book, chapterSelect) {
  chapterSelect.innerHTML = '<option value="">Chapter</option>';
  if (!book) return;
  const maxCh = getChaptersForBook(book);
  for (let c = 1; c <= maxCh; c++) {
    const opt = document.createElement("option");
    opt.value = c;
    opt.textContent = c;
    chapterSelect.appendChild(opt);
  }
}

async function updateVerseRangeHint(chapterSelect, startInput, endInput) {
  const entry = chapterSelect.closest(".passage-entry");
  const bookSelect = entry ? entry.querySelector(".passage-book-select") : null;
  const book = bookSelect ? bookSelect.value : "";
  const chapter = chapterSelect.value;
  let hint = "Verse numbers";
  if (book && chapter) {
    const chapterNum = parseInt(chapter, 10);
    try {
      const verses = await getChapter(book, chapterNum);
      if (bookSelect.value !== book || chapterSelect.value !== chapter) return;
      if (verses && verses.length > 0) {
        hint = `Verses 1–${verses.length}`;
        startInput.max = String(verses.length);
        endInput.max = String(verses.length);
      }
    } catch (err) {
      if (bookSelect.value !== book || chapterSelect.value !== chapter) return;
      console.error("Error loading Bible data:", err);
      hint = `Could not load ${book} chapter ${chapterNum}.`;
    }
  }
  startInput.title = hint;
  endInput.title = hint;
}

function updateGenerateButtonState() {
  const btn = document.getElementById("generate-quiz-btn");
  if (!btn) return;
  const valid = reviewPassages.some(p => p.book && p.chapter && p.verses);
  btn.disabled = !valid;
}

async function validatePassages() {
  const errorEl = document.getElementById("review-error");
  if (errorEl) errorEl.style.display = "none";

  const validated = [];
  for (const p of reviewPassages) {
    if (!p.book || !p.chapter || !p.verses) continue;
    const chapterNum = parseInt(p.chapter, 10);
    const verses = parseVerseRange(p.verses);
    if (verses.length === 0) {
      showReviewError(`Invalid verse range "${p.verses}" for ${p.book} ${p.chapter}.`);
      return null;
    }
    let chapterVerses;
    try {
      chapterVerses = await getChapter(p.book, chapterNum);
    } catch (err) {
      console.error("Error loading Bible data:", err);
      showReviewError(`Could not load ${p.book} chapter ${chapterNum}.`);
      return null;
    }
    if (!chapterVerses) {
      showReviewError(`Could not load ${p.book} chapter ${chapterNum}.`);
      return null;
    }
    const maxVerse = chapterVerses.length;
    const clamped = verses.filter(v => v <= maxVerse).slice(0, 100);
    if (clamped.length === 0) {
      showReviewError(`No valid verses in range "${p.verses}" for ${p.book} ${p.chapter} (max verse: ${maxVerse}).`);
      return null;
    }
    validated.push({ book: p.book, chapter: chapterNum, verses: clamped });
  }

  if (validated.length === 0) {
    showReviewError("Please select at least one valid passage.");
    return null;
  }
  return validated;
}

function showReviewError(msg) {
  const errorEl = document.getElementById("review-error");
  if (errorEl) {
    errorEl.textContent = msg;
    errorEl.style.display = "block";
  }
}

async function buildPassageText(validated) {
  const parts = [];
  for (const p of validated) {
    let verses;
    try {
      verses = await getChapter(p.book, p.chapter);
    } catch (err) {
      console.error("Error loading Bible data:", err);
      showReviewError(`Could not load ${p.book} chapter ${p.chapter}.`);
      return null;
    }
    if (!verses) continue;
    const verseMap = {};
    for (const v of verses) {
      verseMap[v.number] = v.text;
    }
    const ref = formatReference(p.book, p.chapter, "");
    parts.push(`=== ${ref} ===`);
    for (const vNum of p.verses) {
      const text = verseMap[vNum];
      if (text) {
        parts.push(`Verse ${vNum}: ${text}`);
      }
    }
    parts.push("");
  }
  return parts.join("\n");
}

async function generateQuiz() {
  const validated = await validatePassages();
  if (!validated) return;

  const passageText = await buildPassageText(validated);
  if (passageText === null) return;
  const commentaryConfig = getCommentaryModel();
  if (!commentaryConfig) {
    showReviewError("Commentary model not configured. Please set a Commentary Model in Settings.");
    return;
  }

  const provider = commentaryConfig.provider;

  const mcInput = document.getElementById("quiz-mc-input");
  const shortInput = document.getElementById("quiz-short-input");
  const mcCount = Math.min(Math.max(parseInt(mcInput?.value || "5", 10) || 5, 0), 50);
  const shortCount = Math.min(Math.max(parseInt(shortInput?.value || "2", 10) || 2, 0), 20);
  const totalCount = mcCount + shortCount;

  if (totalCount === 0) {
    showReviewError("Please set at least 1 question (MC or short-form).");
    return;
  }

  const promptParts = [];
  promptParts.push(`Generate exactly ${mcCount} multiple-choice questions and ${shortCount} short-form questions based on these Bible passages.`);
  promptParts.push("");
  promptParts.push("MULTIPLE-CHOICE FORMAT:");
  promptParts.push("Q: [question text]");
  promptParts.push("A: [choice 1 text]");
  promptParts.push("B: [choice 2 text]");
  promptParts.push("C: [choice 3 text]");
  promptParts.push("D: [choice 4 text]");
  promptParts.push("ANSWER: [single letter A, B, C, or D indicating the correct choice]");
  promptParts.push("");
  promptParts.push("SHORT-FORM FORMAT:");
  promptParts.push("Q: [question text]");
  promptParts.push("ANSWER: [concise ideal answer, 1-3 sentences]");
  promptParts.push("");
  promptParts.push("List all multiple-choice questions first, then all short-form questions. Do not label which type each question is — the format makes it clear (4 choices = MC, single ANSWER = short-form).");
  promptParts.push("");
  promptParts.push("Do not include any extra text, numbering, or explanation. Make the wrong choices plausible but clearly incorrect based on the passages.");
  promptParts.push("");
  promptParts.push("PASSAGES:");
  promptParts.push(passageText);

  const prompt = promptParts.join("\n");

  const generateBtn = document.getElementById("generate-quiz-btn");
  if (generateBtn) {
    generateBtn.disabled = true;
    generateBtn.textContent = "Generating...";
  }

  try {
    const res = await api.aiChatJson({
      providerId: provider.id,
      model: commentaryConfig.modelId,
      messages: [
        { role: "system", content: "You are a Bible quiz generator. Generate multiple-choice questions (Q/A/B/C/D/ANSWER) and short-form questions (Q/ANSWER). Output in the specified format only." },
        { role: "user", content: prompt }
      ],
      max_tokens: 8192,
      temperature: 0.5
    });

    if (!res.ok) {
      throw new Error(`HTTP ${res.status}: ${res.statusText}`);
    }

    const data = await res.json();
    let content = data.choices?.[0]?.message?.content || data.choices?.[0]?.text || "";
    content = stripThinkingTags(content);

    const parsed = parseQuizResponse(content);

    if (parsed.length < totalCount) {
      if (parsed.length > 0) {
        if (!confirm(`Only ${parsed.length} of ${totalCount} questions generated. Continue anyway?`)) {
          return;
        }
      } else {
        showReviewError("Failed to generate quiz questions. Please try again.");
        return;
      }
    }

    quizQuestions = parsed;
    currentQuestionIndex = 0;
    quizAnswers = {};
    quizScore = { correct: 0, total: 0 };
    saveReviewState();
    renderQuiz();
  } catch (err) {
    showReviewError(`Quiz generation failed: ${err.message}`);
  } finally {
    if (generateBtn) {
      generateBtn.disabled = false;
      generateBtn.textContent = "Generate Quiz";
    }
  }
}

function parseQuizResponse(content) {
  const questions = [];
  const lines = content.split("\n");
  let currentQuestion = null;

  for (const line of lines) {
    const trimmed = line.trim();
    if (trimmed.startsWith("Q:") || trimmed.startsWith("Q: ")) {
      if (currentQuestion && isQuestionValid(currentQuestion)) {
        questions.push(currentQuestion);
      }
      currentQuestion = {
        question: trimmed.replace(/^Q:\s*/, ""),
        choices: [],
        correctIndex: null,
        referenceAnswer: null
      };
    } else if (trimmed.startsWith("A:") || trimmed.startsWith("A: ")) {
      if (currentQuestion && currentQuestion.choices.length < 4) {
        currentQuestion.choices.push(trimmed.replace(/^A:\s*/, ""));
      }
    } else if (trimmed.startsWith("B:") || trimmed.startsWith("B: ")) {
      if (currentQuestion && currentQuestion.choices.length < 4) {
        currentQuestion.choices.push(trimmed.replace(/^B:\s*/, ""));
      }
    } else if (trimmed.startsWith("C:") || trimmed.startsWith("C: ")) {
      if (currentQuestion && currentQuestion.choices.length < 4) {
        currentQuestion.choices.push(trimmed.replace(/^C:\s*/, ""));
      }
    } else if (trimmed.startsWith("D:") || trimmed.startsWith("D: ")) {
      if (currentQuestion && currentQuestion.choices.length < 4) {
        currentQuestion.choices.push(trimmed.replace(/^D:\s*/, ""));
      }
    } else if ((trimmed.startsWith("ANSWER:") || trimmed.startsWith("ANSWER: ")) && currentQuestion) {
      const answerText = trimmed.replace(/^ANSWER:\s*/, "").trim();
      if (currentQuestion.choices.length === 4) {
        const letter = answerText.toUpperCase();
        const idx = letter.charCodeAt(0) - 65;
        if (idx >= 0 && idx <= 3) {
          currentQuestion.correctIndex = idx;
        }
        currentQuestion.type = "mc";
      } else if (currentQuestion.choices.length === 0) {
        currentQuestion.referenceAnswer = answerText;
        currentQuestion.type = "short";
      }
    } else if (currentQuestion && currentQuestion.choices.length < 4) {
      const lastChoice = currentQuestion.choices[currentQuestion.choices.length - 1];
      if (lastChoice) {
        currentQuestion.choices[currentQuestion.choices.length - 1] += " " + trimmed;
      } else {
        currentQuestion.question += " " + trimmed;
      }
    }
  }

  if (currentQuestion && isQuestionValid(currentQuestion)) {
    questions.push(currentQuestion);
  }

  return questions;
}

function isQuestionValid(q) {
  if (!q || !q.question) return false;
  if (q.type === "short") {
    return q.referenceAnswer && q.referenceAnswer.length > 0;
  }
  return q.choices && q.choices.length === 4 && q.correctIndex !== null;
}

function renderQuiz() {
  const setupEl = document.getElementById("review-setup");
  const quizEl = document.getElementById("review-quiz");
  if (!setupEl || !quizEl) return;

  setupEl.style.display = "none";
  quizEl.style.display = "block";

  const progressEl = document.getElementById("quiz-progress");
  if (progressEl) {
    progressEl.textContent = `Question ${currentQuestionIndex + 1} of ${quizQuestions.length}`;
  }

  const questionEl = document.getElementById("quiz-question");
  if (questionEl) {
    questionEl.textContent = quizQuestions[currentQuestionIndex].question;
  }

  const q = quizQuestions[currentQuestionIndex];
  const isShort = q.type === "short";

  const choicesContainer = document.getElementById("quiz-choices");
  const shortAnswerEl = document.getElementById("quiz-short-answer");
  const textarea = document.getElementById("short-answer-textarea");

  if (isShort) {
    if (choicesContainer) choicesContainer.style.display = "none";
    if (shortAnswerEl) {
      shortAnswerEl.style.display = "block";
      if (textarea) {
        textarea.value = "";
        textarea.disabled = false;
      }
    }
  } else {
    if (shortAnswerEl) shortAnswerEl.style.display = "none";
    if (choicesContainer) {
      const labels = ["A", "B", "C", "D"];
      choicesContainer.innerHTML = "";
      choicesContainer.style.display = "block";
      choicesContainer.disabled = false;

      q.choices.forEach((choice, idx) => {
        const btn = document.createElement("button");
        btn.type = "button";
        btn.className = "quiz-choice-btn";
        btn.textContent = `${labels[idx]}. ${choice}`;
        btn.dataset.index = idx;
        btn.addEventListener("click", () => selectChoice(idx));
        choicesContainer.appendChild(btn);
      });
    }
  }

  const resultEl = document.getElementById("quiz-result");
  if (resultEl) resultEl.style.display = "none";

  const submitBtn = document.getElementById("quiz-submit-btn");
  if (submitBtn) {
    submitBtn.style.display = "inline-block";
    submitBtn.disabled = true;
    submitBtn.textContent = "Submit Answer";
  }

  const nextBtn = document.getElementById("quiz-next-btn");
  if (nextBtn) nextBtn.style.display = "none";

  const restartBtn = document.getElementById("quiz-restart-btn");
  if (restartBtn) restartBtn.style.display = "none";

  const resetBtn = document.getElementById("quiz-reset-btn");
  if (resetBtn) resetBtn.style.display = "inline-block";

  const scoreSummary = document.getElementById("quiz-score-summary");
  if (scoreSummary) scoreSummary.style.display = "none";

  selectedChoiceIndex = null;

  if (isShort && textarea) {
    const handler = () => {
      if (submitBtn) submitBtn.disabled = !textarea.value.trim();
    };
    textarea.removeEventListener("input", textarea._shortInputHandler);
    textarea._shortInputHandler = handler;
    textarea.addEventListener("input", handler);
    handler();
  }
}

function selectChoice(idx) {
  const choicesContainer = document.getElementById("quiz-choices");
  if (!choicesContainer) return;

  selectedChoiceIndex = idx;

  const buttons = choicesContainer.querySelectorAll(".quiz-choice-btn");
  buttons.forEach((btn, i) => {
    btn.classList.toggle("selected", i === idx);
  });

  const submitBtn = document.getElementById("quiz-submit-btn");
  if (submitBtn) {
    submitBtn.style.display = "inline-block";
    submitBtn.disabled = false;
  }
}

function submitQuizAnswer() {
  const q = quizQuestions[currentQuestionIndex];
  const resultEl = document.getElementById("quiz-result");
  const nextBtn = document.getElementById("quiz-next-btn");
  const submitBtn = document.getElementById("quiz-submit-btn");

  if (q.type === "short") {
    const textarea = document.getElementById("short-answer-textarea");
    if (!textarea || !textarea.value.trim()) return;
    evaluateShortAnswerSubmission(textarea.value.trim(), q, resultEl, nextBtn, submitBtn);
  } else {
    if (selectedChoiceIndex === null) return;
    submitMcAnswer(resultEl, nextBtn, submitBtn);
  }
}

function submitMcAnswer(resultEl, nextBtn, submitBtn) {
  const choicesContainer = document.getElementById("quiz-choices");

  const q = quizQuestions[currentQuestionIndex];
  quizAnswers[currentQuestionIndex] = { type: "mc", value: selectedChoiceIndex };

  const correct = selectedChoiceIndex === q.correctIndex;
  if (correct) {
    quizScore.correct++;
  }
  quizScore.total++;

  const buttons = choicesContainer.querySelectorAll(".quiz-choice-btn");
  buttons.forEach((btn, i) => {
    btn.disabled = true;
    if (i === q.correctIndex) {
      btn.classList.add("correct");
    } else if (i === selectedChoiceIndex && !correct) {
      btn.classList.add("incorrect");
    }
  });
  choicesContainer.disabled = true;

  if (resultEl) {
    resultEl.style.display = "block";
    resultEl.className = `quiz-result ${correct ? "correct" : "incorrect"}`;
    const labels = ["A", "B", "C", "D"];
    resultEl.innerHTML = `<div class="result-status">${correct ? "Correct!" : "Incorrect"}</div>
      <div class="result-answer">Answer: ${labels[q.correctIndex]}. ${escapeHtml(q.choices[q.correctIndex])}</div>
      ${!correct ? `<div class="result-user">Your answer: ${labels[selectedChoiceIndex]}. ${escapeHtml(q.choices[selectedChoiceIndex])}</div>` : ""}`;
  }

  if (submitBtn) submitBtn.style.display = "none";
  if (nextBtn) nextBtn.style.display = "inline-block";

  saveReviewState();
}

async function evaluateShortAnswerSubmission(userAnswer, q, resultEl, nextBtn, submitBtn) {
  const shortAnswerEl = document.getElementById("quiz-short-answer");
  const textarea = document.getElementById("short-answer-textarea");

  if (textarea) textarea.disabled = true;
  if (submitBtn) {
    submitBtn.disabled = true;
    submitBtn.style.display = "none";
  }

  const evaluatingEl = document.createElement("div");
  evaluatingEl.className = "quiz-evaluating";
  evaluatingEl.textContent = "Evaluating your answer...";
  if (resultEl) {
    resultEl.style.display = "none";
  }
  if (shortAnswerEl) {
    shortAnswerEl.parentNode.insertBefore(evaluatingEl, shortAnswerEl.nextSibling);
  }

  try {
    const evaluation = await evaluateShortAnswer(userAnswer, q.referenceAnswer, q.question);
    evaluatingEl.remove();

    quizAnswers[currentQuestionIndex] = {
      type: "short",
      value: userAnswer,
      evaluation
    };

    if (evaluation.correct) {
      quizScore.correct++;
    }
    quizScore.total++;

    if (resultEl) {
      resultEl.style.display = "block";
      resultEl.className = `quiz-evaluation-result ${evaluation.correct ? "correct" : "incorrect"}`;
      resultEl.innerHTML = `<span class="eval-badge ${evaluation.correct ? "correct" : "incorrect"}">${evaluation.correct ? "Correct" : "Incorrect"}</span>
        <div class="eval-explanation">${escapeHtml(evaluation.explanation)}</div>
        <div class="eval-reference">Reference: ${escapeHtml(q.referenceAnswer)}</div>`;
    }

    if (nextBtn) nextBtn.style.display = "inline-block";
    saveReviewState();
  } catch (err) {
    evaluatingEl.remove();
    if (resultEl) {
      resultEl.style.display = "block";
      resultEl.className = "quiz-evaluation-result incorrect";
      resultEl.innerHTML = `<span class="eval-badge incorrect">Evaluation Failed</span>
        <div class="eval-explanation">Could not evaluate answer: ${escapeHtml(err.message)}. Please try again.</div>`;
    }
    if (textarea) textarea.disabled = false;
    if (submitBtn) {
      submitBtn.style.display = "inline-block";
      submitBtn.disabled = false;
    }
  }
}

async function evaluateShortAnswer(userAnswer, referenceAnswer, question) {
  const commentaryConfig = getCommentaryModel();
  if (!commentaryConfig) {
    throw new Error("Commentary model not configured.");
  }

  const provider = commentaryConfig.provider;

  const prompt = `You are evaluating a student's answer to a Bible study question.

QUESTION: ${question}
REFERENCE ANSWER: ${referenceAnswer}
STUDENT ANSWER: ${userAnswer}

Evaluate whether the student's answer is correct. The student does not need to match the reference answer exactly — they just need to demonstrate understanding of the key concept.

Respond in this exact format:
CORRECT: [yes or no]
EXPLANATION: [1-2 sentences explaining why, and what the key points should have been]`;

  const res = await api.aiChatJson({
    providerId: provider.id,
    model: commentaryConfig.modelId,
    messages: [
      { role: "system", content: "You are a Bible study evaluator. Output CORRECT: and EXPLANATION: format only." },
      { role: "user", content: prompt }
    ],
    max_tokens: 512,
    temperature: 0.3
  });

  if (!res.ok) {
    throw new Error(`HTTP ${res.status}: ${res.statusText}`);
  }

  const data = await res.json();
  const content = stripThinkingTags(data.choices?.[0]?.message?.content || "");

  const correctMatch = content.match(/CORRECT:\s*(yes|no)/i);
  const explanationMatch = content.match(/EXPLANATION:\s*([\s\S]*)/i);

  return {
    correct: correctMatch ? correctMatch[1].toLowerCase() === "yes" : false,
    explanation: explanationMatch ? explanationMatch[1].trim() : "No explanation provided."
  };
}

function nextQuizQuestion() {
  currentQuestionIndex++;

  if (currentQuestionIndex >= quizQuestions.length) {
    showScoreSummary();
  } else {
    renderQuiz();
  }
}

function showScoreSummary() {
  const progressEl = document.getElementById("quiz-progress");
  const questionEl = document.getElementById("quiz-question");
  const choicesContainer = document.getElementById("quiz-choices");
  const resultEl = document.getElementById("quiz-result");
  const submitBtn = document.getElementById("quiz-submit-btn");
  const nextBtn = document.getElementById("quiz-next-btn");
  const restartBtn = document.getElementById("quiz-restart-btn");
  const resetBtn = document.getElementById("quiz-reset-btn");
  const scoreSummary = document.getElementById("quiz-score-summary");

  if (progressEl) progressEl.textContent = "Quiz Complete";
  if (questionEl) questionEl.textContent = "";
  if (choicesContainer) choicesContainer.style.display = "none";
  const shortAnswerEl = document.getElementById("quiz-short-answer");
  if (shortAnswerEl) shortAnswerEl.style.display = "none";
  if (resultEl) resultEl.style.display = "none";
  if (submitBtn) submitBtn.style.display = "none";
  if (nextBtn) nextBtn.style.display = "none";
  if (restartBtn) restartBtn.style.display = "inline-block";
  if (resetBtn) resetBtn.style.display = "inline-block";

  if (scoreSummary) {
    const pct = quizScore.total > 0 ? Math.round((quizScore.correct / quizScore.total) * 100) : 0;
    const labels = ["A", "B", "C", "D"];
    scoreSummary.style.display = "block";
    scoreSummary.innerHTML = `<h3>Quiz Results</h3>
      <p class="score-number">${quizScore.correct} / ${quizScore.total} (${pct}%)</p>
      <div class="score-details">
        ${quizQuestions.map((q, i) => {
          const answer = quizAnswers[i];
          if (q.type === "short") {
            const eval_ = answer?.evaluation;
            const wasCorrect = eval_?.correct || false;
            return `<div class="score-item ${wasCorrect ? "correct" : "incorrect"}">
              <span class="score-icon">${wasCorrect ? "\u2713" : "\u2717"}</span>
              <span class="score-q">${escapeHtml(q.question)}</span>
              <span class="score-a">${wasCorrect ? "" : `<div class="eval-explanation">${escapeHtml(eval_?.explanation || "")}</div><div class="eval-reference">Reference: ${escapeHtml(q.referenceAnswer)}</div>`}</span>
            </div>`;
          } else {
            const userChoice = answer?.value;
            const wasCorrect = userChoice !== null && userChoice === q.correctIndex;
            return `<div class="score-item ${wasCorrect ? "correct" : "incorrect"}">
              <span class="score-icon">${wasCorrect ? "\u2713" : "\u2717"}</span>
              <span class="score-q">${escapeHtml(q.question)}</span>
              <span class="score-a">${wasCorrect ? "" : `Correct: ${labels[q.correctIndex]}. ${escapeHtml(q.choices[q.correctIndex])}`}</span>
            </div>`;
          }
        }).join("")}
      </div>`;
  }

  saveReviewState();
}

function resetQuiz() {
  reviewPassages = [];
  quizQuestions = [];
  currentQuestionIndex = 0;
  quizAnswers = {};
  quizScore = { correct: 0, total: 0 };
  selectedChoiceIndex = null;
  clearReviewState();
  renderReviewSetup();
}

/* --- Review Mode Persistence --- */

function saveReviewState() {
  try {
    const state = {
      passages: reviewPassages,
      questions: quizQuestions,
      currentIndex: currentQuestionIndex,
      answers: quizAnswers,
      score: quizScore
    };
    api.saveReview(state);
  } catch (e) {
    console.warn("Failed to save review state:", e);
  }
}

function hydrateReviewStateFromServer() {
  const state = (serverState && serverState.review) || {};
  reviewPassages = state.passages || [];
  quizQuestions = state.questions || [];
  currentQuestionIndex = state.currentIndex || 0;
  quizAnswers = state.answers || {};
  quizScore = state.score || { correct: 0, total: 0 };
  return quizQuestions.length > 0;
}

function clearReviewState() {
  api.saveReview({});
}

/* --- Review Mode --- */

function initReviewMode() {
  const addPassageBtn = document.getElementById("add-passage-btn");
  const generateQuizBtn = document.getElementById("generate-quiz-btn");
  const submitBtn = document.getElementById("quiz-submit-btn");
  const nextBtn = document.getElementById("quiz-next-btn");
  const restartBtn = document.getElementById("quiz-restart-btn");

  if (addPassageBtn) {
    addPassageBtn.addEventListener("click", () => {
      if (reviewPassages.length < 10) {
        reviewPassages.push({ book: "", chapter: "", verses: "" });
        renderPassageSlots();
        updateGenerateButtonState();
      }
    });
  }

  if (generateQuizBtn) {
    generateQuizBtn.addEventListener("click", generateQuiz);
  }

  const useSelectionBtn = document.getElementById("review-use-selection-btn");
  if (useSelectionBtn) {
    useSelectionBtn.addEventListener("click", useSelectedVersesForReview);
  }

  if (submitBtn) {
    submitBtn.addEventListener("click", submitQuizAnswer);
  }

  if (nextBtn) {
    nextBtn.addEventListener("click", nextQuizQuestion);
  }

  if (restartBtn) {
    restartBtn.addEventListener("click", resetQuiz);
  }

  const resetBtn = document.getElementById("quiz-reset-btn");
  if (resetBtn) {
    resetBtn.addEventListener("click", resetQuiz);
  }

  document.addEventListener("keydown", (e) => {
    // Quiz shortcuts must not fire while typing in any input field
    const tag = (e.target && e.target.tagName ? e.target.tagName : "").toLowerCase();
    if (tag === "input" || tag === "textarea" || (e.target && e.target.isContentEditable)) return;
    if (isReviewMode && quizQuestions.length > 0 && currentQuestionIndex < quizQuestions.length) {
      const resultEl = document.getElementById("quiz-result");
      const answered = resultEl && resultEl.style.display !== "none";
      const q = quizQuestions[currentQuestionIndex];
      const key = e.key.toLowerCase();

      if (q.type === "mc" && !answered && ["a", "b", "c", "d"].includes(key)) {
        e.preventDefault();
        const idx = key.charCodeAt(0) - 97;
        selectChoice(idx);
        submitQuizAnswer();
      } else if (answered && (e.key === "Enter" || e.key === " ")) {
        e.preventDefault();
        nextQuizQuestion();
      }
    }
  });

  const hasActiveQuiz = hydrateReviewStateFromServer();
  if (hasActiveQuiz) {
    // Quiz was in progress, will restore when user switches to review mode
  }
}

function initPrayerMode() {
  const bibleTab = document.getElementById("mode-bible-tab");
  const prayerTab = document.getElementById("mode-prayer-tab");
  const prayerTextarea = document.getElementById("prayer-textarea");
  const prayerCopyBtn = document.getElementById("prayer-copy-btn");
  const prayerSaveBtn = document.getElementById("prayer-save-btn");
  const prayerSendEmailBtn = document.getElementById("prayer-send-email-btn");
  const enhanceBtn = document.getElementById("enhance-prayer-btn");
  const undoBtn = document.getElementById("undo-prayer-btn");

  bibleTab.addEventListener("click", () => switchMode("bible"));
  prayerTab.addEventListener("click", () => switchMode("prayer"));
  initReviewMode();
  prayerCopyBtn.addEventListener("click", copyPrayerToClipboard);
  prayerSaveBtn.addEventListener("click", savePrayerText);
  if (prayerSendEmailBtn) prayerSendEmailBtn.addEventListener("click", sendPrayerEmail);
  if (enhanceBtn) enhanceBtn.addEventListener("click", enhancePrayerWithAI);
  if (undoBtn) undoBtn.addEventListener("click", undoPrayerEnhancement);

  let saveTimeout = null;
  const prayerEditor = initRichEditor(prayerTextarea, () => {
    const tab = getActivePrayerTab();
    if (tab) tab.content = prayerEditor.innerHTML;
    clearTimeout(saveTimeout);
    saveTimeout = setTimeout(() => {
      if (!isEnhancingPrayer) savePrayerText();
    }, 800);
  });

  hydratePrayerTabsFromState(serverState ? (serverState.prayerTabs || serverState.prayer) : null);
  restorePrayerText();
  updateRecipientsButton();
  updatePrayerSignatureDisplay();
  initRecipients();
}

function updatePrayerSignatureDisplay() {
  const el = document.getElementById("prayer-signature");
  if (el) el.textContent = getPrayerSignature();
}

window.updatePrayerSignatureDisplay = updatePrayerSignatureDisplay;
window.handleFollowUpFromText = handleFollowUpFromText;

/* --- Recipients --- */

// Recipients are stored two ways, kept in sync:
//   tab.recipientList — [{name, email}, ...] the structured source of truth
//   tab.recipients    — comma-separated email string (legacy field; used by
//                       the mailto flow and kept for backward compatibility)

function parseRecipientString(str) {
  if (!str || !str.trim()) return [];
  return str.split(",").map(e => e.trim()).filter(e => e)
    .map(email => ({ name: "", email }));
}

function recipientListToEmails(list) {
  return (Array.isArray(list) ? list : [])
    .map(r => ((r && r.email) || "").trim())
    .filter(e => e)
    .join(", ");
}

function normalizePrayerTabRecipients(tab) {
  let list = tab.recipientList;
  if (typeof list === "string") {
    try { list = JSON.parse(list); } catch { list = []; }
  }
  if (!Array.isArray(list) || list.length === 0) {
    const derived = parseRecipientString(tab.recipients || "");
    list = derived.length > 0 ? derived : (Array.isArray(list) ? list : []);
  }
  tab.recipientList = list
    .filter(r => r && (r.email || "").trim())
    .map(r => ({ name: (r.name || "").trim(), email: (r.email || "").trim() }));
  tab.recipients = recipientListToEmails(tab.recipientList);
  return tab;
}

function getRecipientsCount(recipientsStr) {
  if (!recipientsStr || !recipientsStr.trim()) return 0;
  return recipientsStr.split(",").filter(e => e.trim()).length;
}

function updateRecipientsButton() {
  const btn = document.getElementById("prayer-recipients-btn");
  if (!btn) return;
  const tab = getActivePrayerTab();
  const count = tab ? getRecipientsCount(tab.recipients) : 0;
  const span = btn.querySelector("span");
  if (span) {
    span.textContent = count > 0 ? `Recipients (${count})` : "Recipients";
  }
}

let modalRecipients = [];

function renderRecipientRows() {
  const rowsEl = document.getElementById("recipients-rows");
  if (!rowsEl) return;
  rowsEl.innerHTML = "";
  modalRecipients.forEach((r, index) => {
    const row = document.createElement("div");
    row.className = "recipient-row";

    const nameInput = document.createElement("input");
    nameInput.type = "text";
    nameInput.className = "recipient-name-input";
    nameInput.placeholder = "Name";
    nameInput.value = r.name || "";
    nameInput.setAttribute("aria-label", "Recipient name");
    nameInput.addEventListener("input", () => { r.name = nameInput.value; });

    const emailInput = document.createElement("input");
    emailInput.type = "email";
    emailInput.className = "recipient-email-input";
    emailInput.placeholder = "name@example.com";
    emailInput.value = r.email || "";
    emailInput.setAttribute("aria-label", "Recipient email");
    emailInput.addEventListener("input", () => { r.email = emailInput.value; });

    const removeBtn = document.createElement("button");
    removeBtn.type = "button";
    removeBtn.className = "icon-btn recipient-remove";
    removeBtn.setAttribute("aria-label", "Remove recipient");
    removeBtn.innerHTML = '<svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><line x1="18" y1="6" x2="6" y2="18"></line><line x1="6" y1="6" x2="18" y2="18"></line></svg>';
    removeBtn.addEventListener("click", () => {
      modalRecipients.splice(index, 1);
      renderRecipientRows();
    });

    row.appendChild(nameInput);
    row.appendChild(emailInput);
    row.appendChild(removeBtn);
    rowsEl.appendChild(row);
  });
}

function addSingleEmail() {
  const input = document.getElementById("recipients-single-input");
  if (!input) return;
  const raw = input.value.trim();
  if (!raw) return;
  const emails = raw.split(",").map(e => e.trim()).filter(e => e);
  for (const email of emails) {
    const dupe = modalRecipients.some(r => (r.email || "").toLowerCase() === email.toLowerCase());
    if (!dupe) modalRecipients.push({ name: "", email });
  }
  input.value = "";
  renderRecipientRows();
  input.focus();
}

function openRecipientsModal() {
  const modal = document.getElementById("recipients-modal");
  if (!modal) return;
  const tab = getActivePrayerTab();
  modalRecipients = tab
    ? (tab.recipientList || []).map(r => ({ ...r }))
    : [];
  if (modalRecipients.length === 0 && tab) {
    modalRecipients = parseRecipientString(tab.recipients);
  }
  const errEl = document.getElementById("recipients-error");
  if (errEl) { errEl.textContent = ""; errEl.className = "status-message"; }
  const input = document.getElementById("recipients-single-input");
  if (input) input.value = "";
  renderRecipientRows();
  modal.classList.add("active");
}

function closeRecipientsModal() {
  const modal = document.getElementById("recipients-modal");
  if (modal) modal.classList.remove("active");
}

function saveRecipients() {
  const tab = getActivePrayerTab();
  if (!tab) return;
  const errEl = document.getElementById("recipients-error");
  const setError = (msg) => {
    if (errEl) { errEl.textContent = msg; errEl.className = "status-message error"; }
  };

  // Read the latest values straight from the DOM
  const rowsEl = document.getElementById("recipients-rows");
  if (rowsEl) {
    modalRecipients = Array.from(rowsEl.querySelectorAll(".recipient-row")).map(row => ({
      name: row.querySelector(".recipient-name-input").value.trim(),
      email: row.querySelector(".recipient-email-input").value.trim()
    }));
  }

  // Drop completely empty rows, then dedupe by email (first wins)
  modalRecipients = modalRecipients.filter(r => r.name || r.email);
  const seen = new Set();
  modalRecipients = modalRecipients.filter(r => {
    const key = r.email.toLowerCase();
    if (seen.has(key)) return false;
    seen.add(key);
    return true;
  });

  for (const r of modalRecipients) {
    if (!r.email) {
      setError("Every recipient needs an email address — or remove the empty row.");
      return;
    }
    if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(r.email)) {
      setError(`\u201C${r.email}\u201D doesn't look like a valid email address.`);
      return;
    }
  }

  tab.recipientList = modalRecipients;
  tab.recipients = recipientListToEmails(modalRecipients);
  savePrayerTabsToStorage();
  updateRecipientsButton();
  closeRecipientsModal();
}

function initRecipients() {
  const openBtn = document.getElementById("prayer-recipients-btn");
  const closeBtn = document.getElementById("close-recipients");
  const saveBtn = document.getElementById("recipients-save-btn");
  const cancelBtn = document.getElementById("recipients-cancel-btn");
  const addBtn = document.getElementById("recipients-add-btn");
  const modal = document.getElementById("recipients-modal");

  if (openBtn) openBtn.addEventListener("click", openRecipientsModal);
  if (closeBtn) closeBtn.addEventListener("click", closeRecipientsModal);
  if (saveBtn) saveBtn.addEventListener("click", saveRecipients);
  if (cancelBtn) cancelBtn.addEventListener("click", closeRecipientsModal);
  if (addBtn) addBtn.addEventListener("click", addSingleEmail);
  if (modal) {
    modal.querySelector(".modal-overlay").addEventListener("click", closeRecipientsModal);
  }
}

/* --- Notes Mode --- */

function showNotesStatus(msg) {
  const status = document.getElementById("notes-status");
  if (!status) return;
  status.textContent = msg;
  status.style.opacity = "1";
  if (msg) {
    clearTimeout(status._hideTimer);
    status._hideTimer = setTimeout(() => {
      status.style.opacity = "0";
      setTimeout(() => { status.textContent = ""; }, 400);
    }, 2500);
  }
}

function saveNotesText() {
  const editor = document.getElementById("notes-textarea");
  if (editor && editor.isContentEditable) {
    const html = editor.innerHTML;
    if (serverState) serverState.notes = html;
    api.saveNotes(html);
  }
  showNotesStatus("Saved");
}

function restoreNotesText() {
  const editor = document.getElementById("notes-textarea");
  if (!editor || !editor.isContentEditable) return;
  const converted = loadEditorContent(editor, (serverState && serverState.notes) || "");
  if (converted !== null) {
    if (serverState) serverState.notes = converted;
    api.saveNotes(converted);
  }
}

let isEnhancingNotes = false;

const NOTES_ENHANCE_SYSTEM = "You are a helpful writing assistant. Polish and enhance the user's notes — improve clarity, grammar, and flow while preserving the original meaning, facts, and structure. Return the enhanced text as simple HTML using paragraphs, headings, lists, <strong>, and <em>. Do not add commentary or explanations — just output the improved HTML.";

async function enhanceNotesWithAI() {
  if (isEnhancingNotes) return;
  const editor = document.getElementById("notes-textarea");
  const text = editor.innerText.trim();
  if (!text) {
    showNotesStatus("Nothing to enhance");
    return;
  }
  const modelConfig = getCommentaryModel();
  if (!modelConfig) {
    showNotesStatus("No model configured");
    return;
  }
  const provider = modelConfig.provider;

  editor.dataset.originalHtml = editor.innerHTML;
  isEnhancingNotes = true;
  showNotesStatus("Enhancing with AI...");

  const requestBody = {
    model: modelConfig.modelId,
    messages: [
      { role: "system", content: NOTES_ENHANCE_SYSTEM },
      { role: "user", content: text }
    ],
    max_tokens: 12000,
    temperature: 0.3
  };

  try {
    const REQUEST_TIMEOUT = 120000;
    const STREAM_IDLE_TIMEOUT = 30000;
    const abortController = new AbortController();
    let activeAbortReason = "";
    const timeoutId = setTimeout(() => {
      activeAbortReason = "Request timed out after 120s";
      abortController.abort();
    }, REQUEST_TIMEOUT);

    const response = await api.aiChat(
      { ...requestBody, providerId: provider.id, stream: true },
      { signal: abortController.signal }
    ).finally(() => clearTimeout(timeoutId));

    if (!response.ok) {
      const errText = await response.text();
      let errMsg = `API returned ${response.status}`;
      if (response.status === 401) errMsg += " - Authentication failed.";
      else if (response.status === 429) errMsg += " - Rate limited.";
      else if (response.status === 0 || errText.includes("Failed to fetch")) errMsg = "Network error.";
      else errMsg += `: ${errText.substring(0, 200)}`;
      showNotesStatus(errMsg);
      return;
    }

    const reader = response.body.getReader();
    const decoder = new TextDecoder();
    let fullText = "";
    let buffer = "";

    showNotesStatus("Streaming...");
    let streamIdleTimer = null;
    const resetStreamIdleTimer = () => {
      if (streamIdleTimer) clearTimeout(streamIdleTimer);
      streamIdleTimer = setTimeout(() => {
        activeAbortReason = "Stream stalled for 30s";
        abortController.abort();
      }, STREAM_IDLE_TIMEOUT);
    };
    resetStreamIdleTimer();

    while (true) {
      const { done, value } = await reader.read();
      if (done) break;

      buffer += decoder.decode(value, { stream: true });
      const lines = buffer.split("\n");
      buffer = lines.pop() || "";

      for (const line of lines) {
        const trimmed = line.trim();
        if (!trimmed || trimmed === "data: [DONE]") {
          resetStreamIdleTimer();
          continue;
        }
        if (trimmed.startsWith("data: ")) {
          try {
            const json = JSON.parse(trimmed.slice(6));
            const delta = json.choices?.[0]?.delta?.content || "";
            if (delta) {
              fullText += delta;
              resetStreamIdleTimer();
            }
          } catch (e) { /* skip parse errors */ }
        }
      }
    }

    if (fullText) {
      const html = sanitizeHtml(fullText);
      editor.innerHTML = html;
      if (serverState) serverState.notes = html;
      const undoBtn = document.getElementById("undo-notes-btn");
      if (undoBtn) undoBtn.disabled = false;
      showNotesStatus("Enhanced");
      api.saveNotes(html);
    } else {
      showNotesStatus("AI returned no content");
    }
  } catch (e) {
    if (e.name === "AbortError") {
      if (fullText) {
        const html = sanitizeHtml(fullText);
        editor.innerHTML = html;
        if (serverState) serverState.notes = html;
        const undoBtn = document.getElementById("undo-notes-btn");
        if (undoBtn) undoBtn.disabled = false;
        showNotesStatus("Streaming interrupted. Partial result shown.");
        api.saveNotes(html);
      } else {
        showNotesStatus("Request aborted.");
      }
    } else {
      showNotesStatus("Enhance failed: " + e.message);
    }
  } finally {
    isEnhancingNotes = false;
  }
}

function undoNotesEnhancement() {
  const editor = document.getElementById("notes-textarea");
  const original = editor.dataset.originalHtml;
  if (original === undefined) {
    showNotesStatus("Nothing to undo");
    return;
  }
  editor.innerHTML = original;
  delete editor.dataset.originalHtml;
  const undoBtn = document.getElementById("undo-notes-btn");
  if (undoBtn) undoBtn.disabled = true;
  if (serverState) serverState.notes = original;
  showNotesStatus("Undo");
  api.saveNotes(original);
}

async function copyNotesToClipboard() {
  const editor = document.getElementById("notes-textarea");
  const plainText = editor ? editor.innerText.trim() : "";
  if (!plainText) {
    showNotesStatus("Nothing to copy");
    return;
  }
  const ok = await richCopy(sanitizeHtml(editor.innerHTML), plainText);
  showNotesStatus(ok ? "Copied to clipboard" : "Copy failed");
}

function exportNotesAsHtml() {
  const editor = document.getElementById("notes-textarea");
  if (!editor || !editor.innerText.trim()) {
    showNotesStatus("Nothing to export");
    return;
  }
  const html = `<!DOCTYPE html>
<html lang="en">
<head><meta charset="UTF-8"><meta name="viewport" content="width=device-width, initial-scale=1.0"><title>Bible Notes</title></head>
<body>${sanitizeHtml(editor.innerHTML)}</body>
</html>`;
  const blob = new Blob([html], { type: "text/html" });
  const url = URL.createObjectURL(blob);
  const a = document.createElement("a");
  a.href = url;
  a.download = `bible-notes-${new Date().toISOString().slice(0, 10)}.html`;
  document.body.appendChild(a);
  a.click();
  document.body.removeChild(a);
  URL.revokeObjectURL(url);
  showNotesStatus("Exported");
}

function initNotesMode() {
  const notesTextarea = document.getElementById("notes-textarea");
  const notesSaveBtn = document.getElementById("notes-save-btn");
  const notesCopyBtn = document.getElementById("notes-copy-btn");
  const notesExportBtn = document.getElementById("notes-export-btn");
  const enhanceBtn = document.getElementById("enhance-notes-btn");
  const undoBtn = document.getElementById("undo-notes-btn");

  if (notesSaveBtn) notesSaveBtn.addEventListener("click", saveNotesText);
  if (notesCopyBtn) notesCopyBtn.addEventListener("click", copyNotesToClipboard);
  if (notesExportBtn) notesExportBtn.addEventListener("click", exportNotesAsHtml);
  if (enhanceBtn) enhanceBtn.addEventListener("click", enhanceNotesWithAI);
  if (undoBtn) undoBtn.addEventListener("click", undoNotesEnhancement);

  let saveTimeout = null;
  const notesEditor = initRichEditor(notesTextarea, () => {
    if (serverState) serverState.notes = notesEditor.innerHTML;
    clearTimeout(saveTimeout);
    saveTimeout = setTimeout(() => {
      if (!isEnhancingNotes) {
        api.saveNotes(notesEditor.innerHTML);
        showNotesStatus("Auto-saved");
      }
    }, 800);
  });
  restoreNotesText();
}

window.copyNotesToClipboard = copyNotesToClipboard;
window.saveNotesText = saveNotesText;

bootstrap();
