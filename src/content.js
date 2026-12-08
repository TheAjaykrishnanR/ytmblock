(() => {
  'use strict';

  const DEFAULT_SETTINGS = {
    enabled: true,
    blockShorts: true,
    hideBottomBar: false,
    hideCategoryBar: false,
    hideCommunityPosts: false,
    blockedChannels: [],
    blockedKeywords: [],
    blockedVideos: [],
  };

  const CARD_SELECTORS = [
    'ytm-rich-item-renderer',
    'ytm-video-with-context-renderer',
    'ytm-compact-video-renderer',
    'ytm-playlist-video-renderer',
    'ytm-shorts-lockup-view-model',
    'ytm-reel-item-renderer',
  ].join(', ');

  const MENU_BUTTON_SELECTORS = [
    '.ytLockupMetadataViewModelMenuButton',
    'yt-overflow-menu-button-view-model',
    'ytm-bottom-sheet-renderer.media-item-menu',
    '.media-item-menu',
    'button[aria-label="More actions"]',
    'button[aria-label="Action menu"]',
  ].join(', ');

  let settings = { ...DEFAULT_SETTINGS };
  let compiledChannels = [];
  let compiledKeywords = [];
  let blockedVideoIdSet = new Set();

  let lastMenuContext = null;
  let toastTimer = null;
  let scanScheduled = false;
  let lastUrl = location.href;
  let stoppedPageLoad = false;

  // --- Rule Compilation & Matching ---

  function normalizeText(str) {
    return (str || '').replace(/\s+/g, ' ').trim().toLowerCase();
  }

  function compileRule(raw) {
    const trimmed = (raw || '').trim();
    if (!trimmed) return null;
    const regexMatch = trimmed.match(/^\/(.+)\/([gimsuy]*)$/);
    if (regexMatch) {
      try {
        const flags = regexMatch[2].includes('i') ? regexMatch[2] : regexMatch[2] + 'i';
        return { type: 'regex', regex: new RegExp(regexMatch[1], flags), raw: trimmed };
      } catch {
        // Fallback to plain text if invalid regex
      }
    }
    return { type: 'text', value: normalizeText(trimmed), raw: trimmed };
  }

  function rebuildCompiledRules() {
    compiledChannels = (settings.blockedChannels || []).map(compileRule).filter(Boolean);
    compiledKeywords = (settings.blockedKeywords || []).map(compileRule).filter(Boolean);
    blockedVideoIdSet = new Set(
      (settings.blockedVideos || []).map((v) => (typeof v === 'string' ? v : v.id)).filter(Boolean)
    );
  }

  function findMatchingChannelRule(channelName) {
    if (!channelName || !compiledChannels.length) return null;
    const norm = normalizeText(channelName);
    for (const rule of compiledChannels) {
      if (rule.type === 'regex') {
        if (rule.regex.test(channelName)) return rule;
      } else if (norm === rule.value) {
        return rule;
      }
    }
    return null;
  }

  function isChannelBlocked(channelName) {
    return Boolean(findMatchingChannelRule(channelName));
  }

  function findMatchingKeywordRule(title) {
    if (!title || !compiledKeywords.length) return null;
    const norm = normalizeText(title);
    for (const rule of compiledKeywords) {
      if (rule.type === 'regex') {
        if (rule.regex.test(title)) return rule;
      } else if (rule.value && norm.includes(rule.value)) {
        return rule;
      }
    }
    return null;
  }

  function isTitleBlocked(title) {
    return Boolean(findMatchingKeywordRule(title));
  }

  function isVideoIdBlocked(videoId) {
    return Boolean(videoId && blockedVideoIdSet.has(videoId));
  }

  // --- Metadata Extraction ---

  function extractVideoIdFromUrl(href) {
    if (!href) return '';
    try {
      const url = new URL(href, location.origin);
      if (url.pathname === '/watch') {
        return url.searchParams.get('v') || '';
      }
      const shortsMatch = url.pathname.match(/^\/shorts\/([a-zA-Z0-9_-]{6,})/);
      if (shortsMatch) return shortsMatch[1];
    } catch {
      // Fallback regex
      const vMatch = href.match(/[?&]v=([a-zA-Z0-9_-]{6,})/);
      if (vMatch) return vMatch[1];
      const sMatch = href.match(/\/shorts\/([a-zA-Z0-9_-]{6,})/);
      if (sMatch) return sMatch[1];
    }
    return '';
  }

  function extractVideoMetadata(card) {
    if (!card) return { videoId: '', title: '', channelName: '' };

    // 1. Video ID
    let videoId = '';
    const linkEl = card.querySelector('a[href*="/watch?v="], a[href*="/shorts/"]');
    if (linkEl) {
      videoId = extractVideoIdFromUrl(linkEl.getAttribute('href'));
    }
    if (!videoId) {
      const contentIdHost = card.querySelector('[class*="content-id-"]');
      if (contentIdHost) {
        const m = contentIdHost.className.match(/content-id-([a-zA-Z0-9_-]{6,})/);
        if (m) videoId = m[1];
      }
    }

    // 2. Title
    let title = '';
    const h3Title = card.querySelector('h3.ytLockupMetadataViewModelHeadingReset[title]');
    if (h3Title) {
      title = h3Title.getAttribute('title') || '';
    }
    if (!title) {
      const titleEl = card.querySelector(
        'a.ytLockupMetadataViewModelTitle span.ytAttributedStringHost, ' +
          'a.ytLockupMetadataViewModelTitle, ' +
          '.media-item-headline, ' +
          '.shortsLockupViewModelHostMetadataTitle, ' +
          'h3, h4'
      );
      if (titleEl) {
        title = (titleEl.textContent || '').trim();
      }
    }

    // 3. Channel Name
    let channelName = '';
    // Modern yt-lockup-view-model: avatar aria-label="Go to channel <Name>"
    const avatarBtn = card.querySelector('[aria-label^="Go to channel "]');
    if (avatarBtn) {
      channelName = (avatarBtn.getAttribute('aria-label') || '')
        .slice('Go to channel '.length)
        .trim();
    }

    // Fallback: first metadata text in yt-content-metadata-view-model
    if (!channelName) {
      const metaTexts = card.querySelectorAll(
        'yt-content-metadata-view-model .ytContentMetadataViewModelMetadataText'
      );
      for (const el of metaTexts) {
        const txt = (el.textContent || '').trim();
        if (!txt) continue;
        // Skip obvious non-channel metadata if channel is missing
        if (/^(\d[\d.,]*[KMB]?\s+views?|Sponsored|Ad)$/i.test(txt)) continue;
        channelName = txt;
        break;
      }
    }

    // Legacy ytm-media-item / ytm-video-with-context-renderer
    if (!channelName) {
      const byline = card.querySelector(
        'ytm-badge-and-byline-renderer .ytm-badge-and-byline-item-byline'
      );
      if (byline) {
        channelName = (byline.textContent || '').trim();
      }
    }

    return {
      videoId: videoId.trim(),
      title: title.replace(/\s+/g, ' ').trim(),
      channelName: channelName.replace(/\s+/g, ' ').trim(),
    };
  }

  function isChannelPageUrl() {
    return /^\/(@[^/]+|channel\/[^/]+|c\/[^/]+|user\/[^/]+)/i.test(location.pathname);
  }

  function extractChannelPageCandidates() {
    const candidates = [];
    const seen = new Set();
    const push = (val) => {
      const clean = (val || '').replace(/\s+/g, ' ').trim();
      if (!clean) return;
      const key = clean.toLowerCase();
      if (!seen.has(key)) {
        seen.add(key);
        candidates.push(clean);
      }
    };

    // 1. URL handle (/ @handle, /c/name, /user/name)
    const handleMatch = location.pathname.match(/^\/(@[^/]+)/i);
    if (handleMatch) {
      try {
        const decoded = decodeURIComponent(handleMatch[1]);
        push(decoded); // e.g. @ChannelName
        push(decoded.slice(1)); // e.g. ChannelName
      } catch {
        push(handleMatch[1]);
        push(handleMatch[1].slice(1));
      }
    }
    const namedMatch = location.pathname.match(/^\/(?:c|user)\/([^/]+)/i);
    if (namedMatch) {
      try {
        push(decodeURIComponent(namedMatch[1]));
      } catch {
        push(namedMatch[1]);
      }
    }

    // 2. Channel page header DOM (check all known header selectors)
    const headerSelectors = [
      'yt-page-header-view-model h1 .ytAttributedStringHost',
      'yt-page-header-view-model h1',
      '.ytPageHeaderViewModelHeadline',
      'yt-dynamic-text-view-model h1',
      'ytm-c4-tabbed-header-renderer .c4-tabbed-header-title',
      'h1.c4-tabbed-header-title',
      'meta[property="og:title"]',
    ];
    for (const sel of headerSelectors) {
      const el = document.querySelector(sel);
      if (!el) continue;
      const val = el.tagName === 'META' ? el.getAttribute('content') : el.textContent;
      push(val);
    }

    // 3. Document title
    if (document.title) {
      const cleaned = document.title.replace(/\s*-\s*YouTube$/i, '').trim();
      if (cleaned && cleaned.toLowerCase() !== 'youtube') {
        push(cleaned);
      }
    }

    return candidates;
  }

  function extractWatchPageMetadata() {
    const videoId = extractVideoIdFromUrl(location.href);

    let title = '';
    const titleEl = document.querySelector(
      'yt-video-metadata-view-model h2.ytVideoMetadataViewModelTitle, ' +
        'ytm-slim-video-information-renderer h2, ' +
        'h2.slim-video-information-title'
    );
    if (titleEl) {
      title = (titleEl.textContent || '').trim();
    } else if (document.title) {
      title = document.title.replace(/\s*-\s*YouTube$/i, '').trim();
    }

    let channelName = '';
    const channelHeader = document.querySelector('yt-channel-bar-header-view-model[aria-label]');
    if (channelHeader) {
      const aria = (channelHeader.getAttribute('aria-label') || '').trim();
      channelName = aria.replace(/\s+[\d.,]+\s*[KMB]?\s+subscribers?$/i, '').trim();
    }
    if (!channelName) {
      const ownerName = document.querySelector(
        'ytm-slim-owner-renderer .slim-owner-channel-name, ' +
          'ytm-video-owner-renderer .slim-owner-channel-name, ' +
          'yt-video-subtitle-view-model .ytVideoSubtitleViewModelBoldSubstring'
      );
      if (ownerName) {
        channelName = (ownerName.textContent || '').trim();
      }
    }

    return {
      videoId: videoId.trim(),
      title: title.replace(/\s+/g, ' ').trim(),
      channelName: channelName.replace(/\s+/g, ' ').trim(),
    };
  }

  function isChannelPageUrl() {
    return /^\/(@[^/]+|channel\/[^/]+|c\/[^/]+|user\/[^/]+)/i.test(location.pathname);
  }

  function extractChannelPageCandidates() {
    const candidates = [];
    const seen = new Set();
    const push = (val) => {
      const clean = (val || '').replace(/\s+/g, ' ').trim();
      if (!clean) return;
      const key = clean.toLowerCase();
      if (!seen.has(key)) {
        seen.add(key);
        candidates.push(clean);
      }
    };

    // 1. URL handle (/ @handle, /c/name, /user/name)
    const handleMatch = location.pathname.match(/^\/(@[^/]+)/i);
    if (handleMatch) {
      try {
        const decoded = decodeURIComponent(handleMatch[1]);
        push(decoded); // e.g. @ChannelName
        push(decoded.slice(1)); // e.g. ChannelName
      } catch {
        push(handleMatch[1]);
        push(handleMatch[1].slice(1));
      }
    }
    const namedMatch = location.pathname.match(/^\/(?:c|user)\/([^/]+)/i);
    if (namedMatch) {
      try {
        push(decodeURIComponent(namedMatch[1]));
      } catch {
        push(namedMatch[1]);
      }
    }

    // 2. Channel page header DOM (check all known header selectors)
    const headerSelectors = [
      'yt-page-header-view-model h1 .ytAttributedStringHost',
      'yt-page-header-view-model h1',
      '.ytPageHeaderViewModelHeadline',
      'yt-dynamic-text-view-model h1',
      'ytm-c4-tabbed-header-renderer .c4-tabbed-header-title',
      'h1.c4-tabbed-header-title',
      'meta[property="og:title"]',
    ];
    for (const sel of headerSelectors) {
      const el = document.querySelector(sel);
      if (!el) continue;
      const val = el.tagName === 'META' ? el.getAttribute('content') : el.textContent;
      push(val);
    }

    // 3. Document title
    if (document.title) {
      const cleaned = document.title.replace(/\s*-\s*YouTube$/i, '').trim();
      if (cleaned && cleaned.toLowerCase() !== 'youtube') {
        push(cleaned);
      }
    }

    return candidates;
  }

  // --- DOM Filtering ---

  function applyDisplayClasses() {
    const enabled = Boolean(settings.enabled);
    const shouldHideShorts = enabled && Boolean(settings.blockShorts);
    const root = document.documentElement;

    root.classList.toggle('ytmblock-hide-shorts', shouldHideShorts);
    root.classList.toggle('ytmblock-hide-bottom-bar', enabled && Boolean(settings.hideBottomBar));
    root.classList.toggle('ytmblock-hide-category-bar', enabled && Boolean(settings.hideCategoryBar));
    root.classList.toggle(
      'ytmblock-hide-community-posts',
      enabled && Boolean(settings.hideCommunityPosts)
    );

    if (shouldHideShorts && location.pathname.startsWith('/shorts/')) {
      location.replace('https://m.youtube.com/');
    }
  }

  function removePageBlocker() {
    document.documentElement.classList.remove('ytmblock-page-blocked');
    const existing = document.getElementById('ytmblock-page-blocker');
    if (existing) existing.remove();
  }

  function pauseActiveVideo() {
    document.querySelectorAll('video').forEach((vid) => {
      try {
        if (!vid.paused) vid.pause();
      } catch {
        // Ignore playback pause errors
      }
    });
  }

  function showPageBlocker(titleText, reasonText, onUnblock) {
    document.documentElement.classList.add('ytmblock-page-blocked');
    pauseActiveVideo();

    // Halt initial document loading so blocked channel/watch HTML & media don't load
    if (document.readyState === 'loading') {
      try {
        window.stop();
        stoppedPageLoad = true;
      } catch {
        // Ignore
      }
    }

    let overlay = document.getElementById('ytmblock-page-blocker');
    if (!overlay) {
      overlay = document.createElement('div');
      overlay.id = 'ytmblock-page-blocker';

      const card = document.createElement('div');
      card.className = 'ytmblock-blocker-card';

      const iconWrap = document.createElement('div');
      iconWrap.className = 'ytmblock-blocker-icon';
      iconWrap.appendChild(createSvgIcon(PATH_BLOCK_CHANNEL));

      const heading = document.createElement('h2');
      heading.className = 'ytmblock-blocker-title';

      const reason = document.createElement('p');
      reason.className = 'ytmblock-blocker-reason';

      const actions = document.createElement('div');
      actions.className = 'ytmblock-blocker-actions';

      const homeBtn = document.createElement('button');
      homeBtn.type = 'button';
      homeBtn.className = 'ytmblock-blocker-btn ytmblock-blocker-btn-primary';
      homeBtn.textContent = 'Go Home';
      homeBtn.addEventListener('click', () => {
        location.href = 'https://m.youtube.com/';
      });

      const unblockBtn = document.createElement('button');
      unblockBtn.type = 'button';
      unblockBtn.className = 'ytmblock-blocker-btn ytmblock-blocker-btn-secondary';
      unblockBtn.textContent = 'Unblock';

      actions.appendChild(homeBtn);
      actions.appendChild(unblockBtn);

      card.appendChild(iconWrap);
      card.appendChild(heading);
      card.appendChild(reason);
      card.appendChild(actions);
      overlay.appendChild(card);

      (document.body || document.documentElement).appendChild(overlay);
    }

    overlay.querySelector('.ytmblock-blocker-title').textContent = titleText;
    overlay.querySelector('.ytmblock-blocker-reason').textContent = reasonText;

    const unblockBtn = overlay.querySelector('.ytmblock-blocker-btn-secondary');
    if (onUnblock) {
      unblockBtn.style.display = '';
      unblockBtn.onclick = () => {
        onUnblock();
        removePageBlocker();
        if (stoppedPageLoad) {
          stoppedPageLoad = false;
          location.reload();
        }
      };
    } else {
      unblockBtn.style.display = 'none';
      unblockBtn.onclick = null;
    }
  }

  function enforceCurrentPageBlock() {
    if (!settings.enabled) {
      removePageBlocker();
      return;
    }

    // 1. Watch page (/watch?v=...)
    if (location.pathname === '/watch') {
      const { videoId, title, channelName } = extractWatchPageMetadata();

      if (isVideoIdBlocked(videoId)) {
        showPageBlocker(
          'Video blocked',
          title ? `"${title}" is in your blocked videos list.` : 'This video is blocked.',
          () => unblockVideo(videoId)
        );
        return;
      }

      const channelRule = findMatchingChannelRule(channelName);
      if (channelRule) {
        showPageBlocker(
          'Channel blocked',
          `Videos from "${channelName}" are blocked by YTMBlock.`,
          () => unblockChannelRule(channelRule.raw, channelName)
        );
        return;
      }

      const keywordRule = findMatchingKeywordRule(title);
      if (keywordRule) {
        showPageBlocker(
          'Video blocked by keyword',
          `Title matched blocked keyword "${keywordRule.raw}".`,
          () => unblockKeywordRule(keywordRule.raw)
        );
        return;
      }

      removePageBlocker();
      return;
    }

    // 2. Channel page (/@handle, /channel/..., /c/..., /user/...)
    if (isChannelPageUrl()) {
      const candidates = extractChannelPageCandidates();
      for (const candidate of candidates) {
        const channelRule = findMatchingChannelRule(candidate);
        if (channelRule) {
          showPageBlocker(
            'Channel blocked',
            `"${candidate}" is in your blocked channels list.`,
            () => unblockChannelRule(channelRule.raw, candidate)
          );
          return;
        }
      }
      removePageBlocker();
      return;
    }

    removePageBlocker();
  }

  function scanAndFilterPage() {
    scanScheduled = false;
    applyDisplayClasses();
    enforceCurrentPageBlock();

    // Filter Shorts chip in filter bar
    const shouldHideShorts = Boolean(settings.enabled && settings.blockShorts);
    document.querySelectorAll('ytm-chip-cloud-chip-renderer').forEach((chip) => {
      const text = normalizeText(chip.textContent);
      if (text === 'shorts') {
        chip.classList.toggle('ytmblock-hidden', shouldHideShorts);
      }
    });

    // Filter video cards
    const cards = document.querySelectorAll(CARD_SELECTORS);
    cards.forEach((card) => {
      // Avoid double-hiding nested cards; act on the outermost matching card container
      const parentCard = card.parentElement ? card.parentElement.closest(CARD_SELECTORS) : null;
      if (parentCard) return;

      if (!settings.enabled) {
        if (card.classList.contains('ytmblock-hidden')) {
          card.classList.remove('ytmblock-hidden');
          card.removeAttribute('data-ytmblock-reason');
        }
        return;
      }

      const { videoId, title, channelName } = extractVideoMetadata(card);
      let reason = '';

      if (isVideoIdBlocked(videoId)) {
        reason = 'video';
      } else if (isChannelBlocked(channelName)) {
        reason = 'channel';
      } else if (isTitleBlocked(title)) {
        reason = 'keyword';
      }

      if (reason) {
        card.classList.add('ytmblock-hidden');
        card.setAttribute('data-ytmblock-reason', reason);
      } else if (card.classList.contains('ytmblock-hidden')) {
        card.classList.remove('ytmblock-hidden');
        card.removeAttribute('data-ytmblock-reason');
      }
    });
  }

  function scheduleScan() {
    if (scanScheduled) return;
    scanScheduled = true;
    requestAnimationFrame(scanAndFilterPage);
  }

  // --- Storage Helpers ---

  function saveSettings(partial) {
    settings = { ...settings, ...partial };
    rebuildCompiledRules();
    scheduleScan();
    return new Promise((resolve) => {
      chrome.storage.local.set(partial, resolve);
    });
  }

  function unblockChannelRule(ruleRaw, displayName) {
    const targetNorm = normalizeText(ruleRaw);
    const next = settings.blockedChannels.filter((c) => normalizeText(c) !== targetNorm);
    saveSettings({ blockedChannels: next });
    showToast(`Unblocked channel "${displayName || ruleRaw}"`);
  }

  function unblockVideo(videoId) {
    const cleanId = (videoId || '').trim();
    if (!cleanId) return;
    const next = settings.blockedVideos.filter(
      (v) => (typeof v === 'string' ? v : v.id) !== cleanId
    );
    saveSettings({ blockedVideos: next });
    showToast('Unblocked video');
  }

  function unblockKeywordRule(ruleRaw) {
    const targetNorm = normalizeText(ruleRaw);
    const next = settings.blockedKeywords.filter((k) => normalizeText(k) !== targetNorm);
    saveSettings({ blockedKeywords: next });
    showToast(`Removed blocked keyword "${ruleRaw}"`);
  }

  function blockChannel(channelName) {
    const clean = (channelName || '').trim();
    if (!clean) return;
    const norm = normalizeText(clean);
    const exists = settings.blockedChannels.some((c) => normalizeText(c) === norm);
    if (!exists) {
      const next = [clean, ...settings.blockedChannels];
      saveSettings({ blockedChannels: next });
      showToast(`Blocked channel "${clean}"`, () => {
        const reverted = settings.blockedChannels.filter((c) => normalizeText(c) !== norm);
        saveSettings({ blockedChannels: reverted });
      });
    } else {
      showToast(`Channel "${clean}" is already blocked`);
    }
  }

  function blockVideo(videoId, title, channelName) {
    const cleanId = (videoId || '').trim();
    if (!cleanId) return;
    const exists = blockedVideoIdSet.has(cleanId);
    if (!exists) {
      const entry = {
        id: cleanId,
        title: title || cleanId,
        channel: channelName || '',
        addedAt: Date.now(),
      };
      const next = [entry, ...settings.blockedVideos];
      saveSettings({ blockedVideos: next });
      showToast(`Blocked video`, () => {
        const reverted = settings.blockedVideos.filter(
          (v) => (typeof v === 'string' ? v : v.id) !== cleanId
        );
        saveSettings({ blockedVideos: reverted });
      });
    } else {
      showToast(`Video is already blocked`);
    }
  }

  // --- Toast Notification ---

  function showToast(message, onUndo) {
    let toast = document.getElementById('ytmblock-toast');
    if (!toast) {
      toast = document.createElement('div');
      toast.id = 'ytmblock-toast';

      const msgSpan = document.createElement('span');
      msgSpan.className = 'ytmblock-toast-msg';

      const undoButton = document.createElement('button');
      undoButton.type = 'button';
      undoButton.className = 'ytmblock-toast-undo';
      undoButton.textContent = 'Undo';

      toast.appendChild(msgSpan);
      toast.appendChild(undoButton);
      (document.body || document.documentElement).appendChild(toast);
    }

    const msgEl = toast.querySelector('.ytmblock-toast-msg');
    const undoBtn = toast.querySelector('.ytmblock-toast-undo');
    msgEl.textContent = message;

    if (onUndo) {
      undoBtn.style.display = '';
      undoBtn.onclick = () => {
        onUndo();
        toast.classList.remove('ytmblock-toast-visible');
        if (toastTimer) clearTimeout(toastTimer);
      };
    } else {
      undoBtn.style.display = 'none';
      undoBtn.onclick = null;
    }

    toast.classList.add('ytmblock-toast-visible');
    if (toastTimer) clearTimeout(toastTimer);
    toastTimer = setTimeout(() => {
      toast.classList.remove('ytmblock-toast-visible');
    }, 4000);
  }

  // --- Bottom Sheet Menu Injection ---

  function closeBottomSheet(sheetContainer) {
    const scrimBtn =
      (sheetContainer && sheetContainer.querySelector('ytw-scrim button, .ytWebScrimHiddenButton')) ||
      document.querySelector(
        'bottom-sheet-container:not([hidden]) ytw-scrim button, .menu-container ytw-scrim button'
      );
    if (scrimBtn) {
      scrimBtn.click();
      return;
    }
    const scrim =
      (sheetContainer && sheetContainer.querySelector('ytw-scrim, .bottom-sheet-overlay')) ||
      document.querySelector(
        'bottom-sheet-container:not([hidden]) ytw-scrim, .menu-container ytw-scrim'
      );
    if (scrim) {
      scrim.click();
      return;
    }
    if (location.hash === '#bottom-sheet' || location.hash === '#menu') {
      history.back();
    }
  }

  const PATH_BLOCK_CHANNEL =
    'M12 2C6.48 2 2 6.48 2 12s4.48 10 10 10 10-4.48 10-10S17.52 2 12 2Zm0 2c1.85 0 3.55.63 4.9 1.69L5.69 16.9A7.902 7.902 0 0 1 4 12c0-4.42 3.58-8 8-8Zm0 16c-1.85 0-3.55-.63-4.9-1.69L18.31 7.1A7.902 7.902 0 0 1 20 12c0 4.42-3.58 8-8 8Z';

  const PATH_BLOCK_VIDEO =
    'M2.81 2.81 1.39 4.22 3.17 6H3a2 2 0 0 0-2 2v8a2 2 0 0 0 2 2h12.17l4.61 4.61 1.41-1.41L2.81 2.81ZM3 16V8h2.17l8 8H3Zm18-8v8c0 .34-.09.66-.24.94l-1.5-1.5A.98.98 0 0 0 19 15V9H9.83l-2-2H19a2 2 0 0 1 2 2Z';

  function createSvgIcon(pathData) {
    const svgNS = 'http://www.w3.org/2000/svg';
    const svg = document.createElementNS(svgNS, 'svg');
    svg.setAttribute('height', '24');
    svg.setAttribute('width', '24');
    svg.setAttribute('viewBox', '0 0 24 24');
    svg.setAttribute('focusable', 'false');
    svg.setAttribute('aria-hidden', 'true');
    svg.style.pointerEvents = 'none';
    svg.style.display = 'block';
    svg.style.width = '24px';
    svg.style.height = '24px';

    const path = document.createElementNS(svgNS, 'path');
    path.setAttribute('d', pathData);
    svg.appendChild(path);
    return svg;
  }

  function createModernMenuItem(label, subtitle, pathData, onClick) {
    const item = document.createElement('yt-list-item-view-model');
    item.className = 'ytListItemViewModelHost ytmblock-menu-item';
    item.setAttribute('role', 'presentation');

    const layoutWrapper = document.createElement('div');
    layoutWrapper.className =
      'ytListItemViewModelLayoutWrapper ytListItemViewModelContainer ytListItemViewModelTappable ytListItemViewModelInPopup ytListItemViewModelNoTrailingText';

    const mainContainer = document.createElement('div');
    mainContainer.className = 'ytListItemViewModelMainContainer';

    const imgContainer = document.createElement('div');
    imgContainer.className = 'ytListItemViewModelImageContainer ytListItemViewModelLeading';
    imgContainer.setAttribute('aria-hidden', 'true');

    const c3Icon = document.createElement('c3-icon');
    c3Icon.className = 'ytListItemViewModelAccessory ytListItemViewModelImage';
    c3Icon.setAttribute('role', 'img');
    c3Icon.setAttribute('fill-icon', 'false');
    c3Icon.setAttribute('aria-hidden', 'true');

    const iconShape = document.createElement('span');
    iconShape.className = 'yt-icon-shape ytSpecIconShapeHost';

    const iconFillDiv = document.createElement('div');
    iconFillDiv.style.width = '100%';
    iconFillDiv.style.height = '100%';
    iconFillDiv.style.display = 'block';
    iconFillDiv.style.fill = 'currentcolor';
    iconFillDiv.appendChild(createSvgIcon(pathData));

    iconShape.appendChild(iconFillDiv);
    c3Icon.appendChild(iconShape);
    imgContainer.appendChild(c3Icon);

    const btn = document.createElement('button');
    btn.type = 'button';
    btn.className =
      'ytButtonOrAnchorHost ytButtonOrAnchorButton ytListItemViewModelButtonOrAnchor ytListItemViewModelTextWrapper';
    btn.setAttribute('role', 'menuitem');

    const btnInner = document.createElement('div');
    const titleWrapper = document.createElement('div');
    titleWrapper.className = 'ytListItemViewModelTitleWrapper';

    const titleSpan = document.createElement('span');
    titleSpan.className =
      'ytAttributedStringHost ytListItemViewModelTitle ytAttributedStringWhiteSpacePreWrap';
    titleSpan.setAttribute('role', 'text');
    titleSpan.textContent = label;
    titleWrapper.appendChild(titleSpan);

    if (subtitle) {
      const subSpan = document.createElement('span');
      subSpan.className = 'ytmblock-menu-subtitle';
      subSpan.textContent = subtitle;
      titleWrapper.appendChild(subSpan);
    }

    btnInner.appendChild(titleWrapper);
    btn.appendChild(btnInner);

    mainContainer.appendChild(imgContainer);
    mainContainer.appendChild(btn);
    layoutWrapper.appendChild(mainContainer);
    item.appendChild(layoutWrapper);

    item.addEventListener('click', (e) => {
      e.preventDefault();
      e.stopPropagation();
      onClick();
    });

    return item;
  }

  function createLegacyMenuItem(label, subtitle, pathData, onClick) {
    const renderer = document.createElement('ytm-menu-service-item-renderer');
    renderer.className = 'ytmblock-menu-item';

    const menuItem = document.createElement('ytm-menu-item');
    const btn = document.createElement('button');
    btn.type = 'button';
    btn.className = 'menu-item-button';

    const c3Icon = document.createElement('c3-icon');
    c3Icon.setAttribute('fill-icon', 'false');
    c3Icon.setAttribute('aria-hidden', 'true');

    const iconShape = document.createElement('span');
    iconShape.className = 'yt-icon-shape ytSpecIconShapeHost ytmblock-icon-box';

    const iconFillDiv = document.createElement('div');
    iconFillDiv.className = 'ytmblock-icon-box';
    iconFillDiv.style.fill = 'currentcolor';
    iconFillDiv.appendChild(createSvgIcon(pathData));

    iconShape.appendChild(iconFillDiv);
    c3Icon.appendChild(iconShape);

    const textWrap = document.createElement('span');
    textWrap.className = 'ytmblock-legacy-text';

    const labelSpan = document.createElement('span');
    labelSpan.className = 'ytAttributedStringHost';
    labelSpan.setAttribute('role', 'text');
    labelSpan.textContent = label;
    textWrap.appendChild(labelSpan);

    if (subtitle) {
      const subSpan = document.createElement('span');
      subSpan.className = 'ytmblock-menu-subtitle';
      subSpan.textContent = subtitle;
      textWrap.appendChild(subSpan);
    }

    btn.appendChild(c3Icon);
    btn.appendChild(textWrap);
    menuItem.appendChild(btn);
    renderer.appendChild(menuItem);

    btn.addEventListener('click', (e) => {
      e.preventDefault();
      e.stopPropagation();
      onClick();
    });
    return renderer;
  }

  function isWatchOverflowSheet(sheetEl) {
    if (location.pathname !== '/watch' || !sheetEl) return false;
    const text = normalizeText(sheetEl.textContent);
    const hasWatchAction = text.includes('report') || text.includes('save');
    const isCardMenu =
      text.includes('save to watch later') ||
      text.includes('not interested') ||
      text.includes("don't recommend channel");
    return hasWatchAction && !isCardMenu;
  }

  function tryInjectMenuOptions() {
    const openSheet =
      document.querySelector('bottom-sheet-container:not([hidden])') ||
      document.querySelector('.menu-container');
    if (!openSheet) return;
    if (openSheet.querySelector('.ytmblock-menu-item')) return;

    let ctx =
      lastMenuContext && Date.now() - lastMenuContext.timestamp <= 4000 ? lastMenuContext : null;

    // Fallback for mobile watch-page overflow menu if touch/click target wasn't captured
    if (!ctx && isWatchOverflowSheet(openSheet)) {
      const watchMeta = extractWatchPageMetadata();
      if (watchMeta.channelName || watchMeta.videoId) {
        ctx = watchMeta;
      }
    }

    if (!ctx) return;

    const { videoId, title, channelName } = ctx;
    if (!channelName && !videoId) return;

    const matchedChannelRule = channelName ? findMatchingChannelRule(channelName) : null;
    const videoAlreadyBlocked = Boolean(videoId && isVideoIdBlocked(videoId));

    const channelLabel = matchedChannelRule ? 'Unblock channel' : 'Block channel';
    const channelAction = () => {
      closeBottomSheet(openSheet);
      if (matchedChannelRule) {
        unblockChannelRule(matchedChannelRule.raw, channelName);
      } else {
        blockChannel(channelName);
      }
    };

    const videoLabel = videoAlreadyBlocked ? 'Unblock video' : 'Block video';
    const videoAction = () => {
      closeBottomSheet(openSheet);
      if (videoAlreadyBlocked) {
        unblockVideo(videoId);
      } else {
        blockVideo(videoId, title, channelName);
      }
    };

    // 1. Modern yt-list-view-model bottom sheet
    const modernList = openSheet.querySelector('yt-list-view-model[role="menu"], yt-list-view-model');
    if (modernList) {
      openSheet.classList.add('ytmblock-enhanced');

      if (channelName) {
        modernList.appendChild(
          createModernMenuItem(channelLabel, channelName, PATH_BLOCK_CHANNEL, channelAction)
        );
      }

      if (videoId) {
        modernList.appendChild(
          createModernMenuItem(videoLabel, title || '', PATH_BLOCK_VIDEO, videoAction)
        );
      }
      return;
    }

    // 2. Legacy bottom-sheet-media-menu-item / desktop-mobile menu-content popup
    const legacyMenu = openSheet.querySelector('.bottom-sheet-media-menu-item, .menu-content');
    if (legacyMenu) {
      openSheet.classList.add('ytmblock-enhanced');
      if (channelName) {
        legacyMenu.appendChild(
          createLegacyMenuItem(channelLabel, channelName, PATH_BLOCK_CHANNEL, channelAction)
        );
      }
      if (videoId) {
        legacyMenu.appendChild(
          createLegacyMenuItem(videoLabel, title || '', PATH_BLOCK_VIDEO, videoAction)
        );
      }
    }
  }

  // --- Event Listeners ---

  function captureMenuTrigger(event) {
    const target = event.target;
    if (!(target instanceof Element)) return;

    const menuBtn = target.closest(MENU_BUTTON_SELECTORS);
    if (!menuBtn) return;

    const card = menuBtn.closest(CARD_SELECTORS);
    let meta = null;
    if (card) {
      meta = extractVideoMetadata(card);
    } else if (
      location.pathname === '/watch' &&
      menuBtn.closest(
        'yt-overflow-menu-button-view-model, yt-compactify-video-action-bar-view-model, ytm-slim-video-action-bar-renderer, ytm-slim-video-metadata-section-renderer, ytm-watch-metadata'
      )
    ) {
      meta = extractWatchPageMetadata();
    }

    if (meta && (meta.channelName || meta.videoId)) {
      lastMenuContext = {
        ...meta,
        timestamp: Date.now(),
      };
    }
  }

  document.addEventListener('touchstart', captureMenuTrigger, { capture: true, passive: true });
  document.addEventListener('pointerdown', captureMenuTrigger, true);
  document.addEventListener('click', captureMenuTrigger, true);

  // Prevent blocked watch-page videos from autoplaying behind the blocker overlay
  document.addEventListener(
    'play',
    (e) => {
      if (document.getElementById('ytmblock-page-blocker') && e.target instanceof HTMLMediaElement) {
        try {
          e.target.pause();
        } catch {
          // Ignore pause errors
        }
      }
    },
    true
  );

  // Observe DOM for new video cards and newly opened bottom sheets
  const observer = new MutationObserver((mutations) => {
    if (location.href !== lastUrl) {
      lastUrl = location.href;
      applyDisplayClasses();
    }

    let checkSheet = false;
    for (const m of mutations) {
      if (m.addedNodes.length > 0 || m.attributeName === 'hidden') {
        checkSheet = true;
        break;
      }
    }

    if (checkSheet) {
      tryInjectMenuOptions();
    }
    scheduleScan();
  });

  function startObserver() {
    observer.observe(document.documentElement, {
      childList: true,
      subtree: true,
      attributes: true,
      attributeFilter: ['hidden'],
    });
  }

  // Listen for SPA navigation events
  window.addEventListener('popstate', () => {
    applyDisplayClasses();
    scheduleScan();
  });
  window.addEventListener('hashchange', () => {
    tryInjectMenuOptions();
  });
  window.addEventListener('yt-navigate-finish', () => {
    applyDisplayClasses();
    scheduleScan();
  });

  // Listen for settings changes from popup
  chrome.storage.onChanged.addListener((changes, areaName) => {
    if (areaName !== 'local') return;
    let updated = false;
    for (const key of Object.keys(DEFAULT_SETTINGS)) {
      if (changes[key]) {
        settings[key] = changes[key].newValue;
        updated = true;
      }
    }
    if (updated) {
      rebuildCompiledRules();
      scanAndFilterPage();
    }
  });

  // Respond to popup stats requests (only videos hidden by channel/keyword/video filter lists)
  chrome.runtime.onMessage.addListener((msg, _sender, sendResponse) => {
    if (msg && msg.type === 'GET_STATS') {
      scanAndFilterPage();
      const hiddenCount = document.querySelectorAll('.ytmblock-hidden[data-ytmblock-reason]').length;
      sendResponse({ hiddenCount });
    }
  });

  // Initialize
  chrome.storage.local.get(DEFAULT_SETTINGS, (stored) => {
    settings = { ...DEFAULT_SETTINGS, ...stored };
    rebuildCompiledRules();
    applyDisplayClasses();
    enforceCurrentPageBlock();
    startObserver();
    if (document.readyState === 'loading') {
      document.addEventListener('DOMContentLoaded', scanAndFilterPage, { once: true });
    } else {
      scanAndFilterPage();
    }
  });
})();
