# Archive Direct Player

A minimal Firefox extension that replaces the Archive.org audio player on item pages with a direct MP3 playlist player.

## What it does

- scans Archive item pages for MP3 file URLs
- hides the built-in page player UI where possible
- inserts a simple HTML5 audio player with playlist controls
- retries failed tracks up to 2 times, then skips forward
- saves current track and playback position per item page

## Install temporarily in Firefox

1. Open `about:debugging`
2. Click `This Firefox`
3. Click `Load Temporary Add-on...`
4. Select the `manifest.json` file from this folder

## Notes

- This bypasses the Archive page player but still depends on the underlying MP3 URLs being reachable.
- It only targets Archive `details` pages.
- Track extraction uses several fallbacks, but Archive page structures vary, so some pages may need scraper tweaks.
