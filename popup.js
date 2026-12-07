(() => {
  'use strict';

  const DEFAULT_SETTINGS = {
    enabled: true,
    blockShorts: true,
    blockedChannels: [],
    blockedKeywords: [],
    blockedVideos: [],
  };

  let state = { ...DEFAULT_SETTINGS };
  let activeTab = 'channels';

  const toggleEnabled = document.getElementById('toggle-enabled');
  const toggleShorts = document.getElementById('toggle-shorts');
  const pageStats = document.getElementById('page-stats');
  const countChannels = document.getElementById('count-channels');
  const countKeywords = document.getElementById('count-keywords');
  const countVideos = document.getElementById('count-videos');
  const tabs = document.querySelectorAll('.tab');
  const addForm = document.getElementById('add-form');
  const ruleInput = document.getElementById('rule-input');
  const tabHint = document.getElementById('tab-hint');
  const ruleList = document.getElementById('rule-list');
  const emptyState = document.getElementById('empty-state');
  const btnExport = document.getElementById('btn-export');
  const btnImport = document.getElementById('btn-import');
  const importFile = document.getElementById('import-file');
  const btnClear = document.getElementById('btn-clear');

  function normalizeText(str) {
    return (str || '').replace(/\s+/g, ' ').trim().toLowerCase();
  }

  function savePartial(partial) {
    state = { ...state, ...partial };
    chrome.storage.local.set(partial);
    render();
  }

  function updateTabMeta() {
    if (activeTab === 'channels') {
      addForm.hidden = false;
      ruleInput.placeholder = 'Channel name or /regex/';
      tabHint.innerHTML = 'Exact channel name (case-insensitive) or wrap in <code>/regex/</code>';
    } else if (activeTab === 'keywords') {
      addForm.hidden = false;
      ruleInput.placeholder = 'Video title keyword or /regex/';
      tabHint.innerHTML = 'Matches any video title containing the keyword or <code>/regex/</code>';
    } else {
      addForm.hidden = false;
      ruleInput.placeholder = 'YouTube video ID or URL (e.g. dQw4w9WgXcQ)';
      tabHint.textContent = 'Videos blocked via the 3-dot menu or added by ID/URL';
    }
  }

  function render() {
    toggleEnabled.checked = Boolean(state.enabled);
    toggleShorts.checked = Boolean(state.blockShorts);

    countChannels.textContent = String(state.blockedChannels.length);
    countKeywords.textContent = String(state.blockedKeywords.length);
    countVideos.textContent = String(state.blockedVideos.length);

    tabs.forEach((t) => {
      const isActive = t.dataset.tab === activeTab;
      t.classList.toggle('active', isActive);
      t.setAttribute('aria-selected', String(isActive));
    });

    updateTabMeta();
    ruleList.innerHTML = '';

    let items = [];
    if (activeTab === 'channels') items = state.blockedChannels;
    else if (activeTab === 'keywords') items = state.blockedKeywords;
    else items = state.blockedVideos;

    emptyState.hidden = items.length > 0;

    items.forEach((item, index) => {
      const li = document.createElement('li');
      li.className = 'rule-item';

      const textWrap = document.createElement('div');
      textWrap.className = 'rule-text';

      const main = document.createElement('span');
      main.className = 'rule-main';

      if (activeTab === 'videos') {
        const videoObj = typeof item === 'string' ? { id: item, title: item, channel: '' } : item;
        main.textContent = videoObj.title || videoObj.id;
        main.title = videoObj.title || videoObj.id;
        textWrap.appendChild(main);

        const sub = document.createElement('span');
        sub.className = 'rule-sub';
        sub.textContent = videoObj.channel ? `${videoObj.channel} • ${videoObj.id}` : videoObj.id;
        textWrap.appendChild(sub);
      } else {
        main.textContent = item;
        main.title = item;
        textWrap.appendChild(main);
      }

      const removeBtn = document.createElement('button');
      removeBtn.type = 'button';
      removeBtn.className = 'rule-remove';
      removeBtn.title = 'Remove';
      removeBtn.textContent = '×';
      removeBtn.addEventListener('click', () => removeItem(index));

      li.appendChild(textWrap);
      li.appendChild(removeBtn);
      ruleList.appendChild(li);
    });
  }

  function removeItem(index) {
    if (activeTab === 'channels') {
      const next = state.blockedChannels.filter((_, i) => i !== index);
      savePartial({ blockedChannels: next });
    } else if (activeTab === 'keywords') {
      const next = state.blockedKeywords.filter((_, i) => i !== index);
      savePartial({ blockedKeywords: next });
    } else {
      const next = state.blockedVideos.filter((_, i) => i !== index);
      savePartial({ blockedVideos: next });
    }
  }

  function parseVideoId(input) {
    const trimmed = input.trim();
    const vMatch = trimmed.match(/[?&]v=([a-zA-Z0-9_-]{6,})/);
    if (vMatch) return vMatch[1];
    const shortMatch = trimmed.match(/(?:youtu\.be\/|\/shorts\/)([a-zA-Z0-9_-]{6,})/);
    if (shortMatch) return shortMatch[1];
    return trimmed;
  }

  addForm.addEventListener('submit', (e) => {
    e.preventDefault();
    const val = ruleInput.value.trim();
    if (!val) return;

    if (activeTab === 'channels') {
      const norm = normalizeText(val);
      if (!state.blockedChannels.some((c) => normalizeText(c) === norm)) {
        savePartial({ blockedChannels: [val, ...state.blockedChannels] });
      }
    } else if (activeTab === 'keywords') {
      const norm = normalizeText(val);
      if (!state.blockedKeywords.some((k) => normalizeText(k) === norm)) {
        savePartial({ blockedKeywords: [val, ...state.blockedKeywords] });
      }
    } else {
      const id = parseVideoId(val);
      const exists = state.blockedVideos.some((v) => (typeof v === 'string' ? v : v.id) === id);
      if (!exists && id) {
        savePartial({
          blockedVideos: [{ id, title: id, channel: '', addedAt: Date.now() }, ...state.blockedVideos],
        });
      }
    }

    ruleInput.value = '';
    ruleInput.focus();
  });

  tabs.forEach((t) => {
    t.addEventListener('click', () => {
      activeTab = t.dataset.tab;
      render();
    });
  });

  toggleEnabled.addEventListener('change', () => {
    savePartial({ enabled: toggleEnabled.checked });
  });

  toggleShorts.addEventListener('change', () => {
    savePartial({ blockShorts: toggleShorts.checked });
  });

  btnClear.addEventListener('click', () => {
    if (activeTab === 'channels' && state.blockedChannels.length) {
      savePartial({ blockedChannels: [] });
    } else if (activeTab === 'keywords' && state.blockedKeywords.length) {
      savePartial({ blockedKeywords: [] });
    } else if (activeTab === 'videos' && state.blockedVideos.length) {
      savePartial({ blockedVideos: [] });
    }
  });

  btnExport.addEventListener('click', () => {
    const blob = new Blob([JSON.stringify(state, null, 2)], { type: 'application/json' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = 'ytmblock-backup.json';
    a.click();
    URL.revokeObjectURL(url);
  });

  btnImport.addEventListener('click', () => importFile.click());

  importFile.addEventListener('change', () => {
    const file = importFile.files && importFile.files[0];
    if (!file) return;
    const reader = new FileReader();
    reader.onload = () => {
      try {
        const parsed = JSON.parse(String(reader.result));
        const next = {
          enabled: typeof parsed.enabled === 'boolean' ? parsed.enabled : state.enabled,
          blockShorts:
            typeof parsed.blockShorts === 'boolean' ? parsed.blockShorts : state.blockShorts,
          blockedChannels: Array.isArray(parsed.blockedChannels)
            ? parsed.blockedChannels.filter((x) => typeof x === 'string')
            : state.blockedChannels,
          blockedKeywords: Array.isArray(parsed.blockedKeywords)
            ? parsed.blockedKeywords.filter((x) => typeof x === 'string')
            : state.blockedKeywords,
          blockedVideos: Array.isArray(parsed.blockedVideos)
            ? parsed.blockedVideos
            : state.blockedVideos,
        };
        savePartial(next);
      } catch {
        pageStats.textContent = 'Invalid JSON file';
      }
    };
    reader.readAsText(file);
    importFile.value = '';
  });

  // Load state & query current tab stats
  chrome.storage.local.get(DEFAULT_SETTINGS, (stored) => {
    state = { ...DEFAULT_SETTINGS, ...stored };
    render();
  });

  chrome.tabs.query({ active: true, currentWindow: true }, (activeTabs) => {
    const tab = activeTabs && activeTabs[0];
    if (!tab || !tab.id || !tab.url || !tab.url.startsWith('https://m.youtube.com')) return;
    chrome.tabs.sendMessage(tab.id, { type: 'GET_STATS' }, (res) => {
      if (chrome.runtime.lastError || !res) return;
      pageStats.textContent = `${res.hiddenCount} hidden on this page`;
    });
  });
})();
