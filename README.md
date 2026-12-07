# YTMBlock

A lightweight Manifest V3 Chrome extension for **YouTube Mobile** (`m.youtube.com`) that lets you block channels, videos, title keywords, and YouTube Shorts.

## Features

- **Native 3-Dot Menu Actions**: Adds **Block channel** and **Block video** options directly to YouTube Mobile's bottom-sheet action menu, with instant hiding and an **Undo** snackbar.
- **Channel & Keyword Blocking**:
  - Exact channel name matching (case-insensitive)
  - Substring video title keyword matching (case-insensitive)
  - Regular expression support by wrapping rules in `/regex/` (e.g., `/breaking news|live/i`)
- **Bulk Entry**: Add multiple channels, keywords, or video URLs/IDs at once in the popup textbox separated by commas or newlines (`Ctrl+Enter` to submit).
- **Block Shorts**: Hides Shorts shelves, the Shorts bottom navigation tab, Shorts filter chips, and Shorts cards, and redirects `/shorts/...` URLs back to Home.
- **Import / Export**: Back up and restore your blocklists and settings as JSON.

## Project Structure

```text
ytmblock/
├── .gitignore
├── README.md
└── src/                # Load this folder as an unpacked extension in Chrome
    ├── manifest.json
    ├── content.js
    ├── content.css
    ├── popup.html
    ├── popup.css
    ├── popup.js
    └── icons/
        ├── icon16.png
        ├── icon48.png
        └── icon128.png
```

## Installation (Load Unpacked)

1. Clone or download this repository.
2. Open Chrome and navigate to `chrome://extensions`.
3. Enable **Developer mode** in the top-right corner.
4. Click **Load unpacked** and select the `src` folder inside this repository.
5. Open or reload [https://m.youtube.com](https://m.youtube.com).

## Usage

- **From YouTube Mobile**: Tap the 3-dot menu (`⋮`) on any video card and choose **Block channel** or **Block video**.
- **From the Extension Popup**: Click the **YTMBlock** toolbar icon to toggle blocking or **Block Shorts**, bulk-add/remove channels, keywords, or videos, and export/import your rules.
