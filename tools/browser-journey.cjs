const { chromium } = require('playwright');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { createHash } = require('node:crypto');
// The checked-in October 29 edition is the fixed regression fixture.
const TARGET_URL = process.env.TNP_TEST_URL;
if (!TARGET_URL) throw new Error('Set TNP_TEST_URL to the site root, including its trailing slash');
const ARTIFACTS = process.env.TNP_TEST_ARTIFACTS || path.resolve('.cache/browser-journey');

(async () => {
  fs.mkdirSync(ARTIFACTS, { recursive: true });
  const browser = await chromium.launch({ headless: false, args: ['--mute-audio'] });
  const page = await browser.newPage({ viewport: { width: 1380, height: 980 } });
  const errors = [];
  async function checkPlaybackSpeed(player) {
    // Measure a sustained stretch so startup buffering does not dominate the sample.
    const actualRate = await player.evaluate(async media => {
      const start = media.currentTime;
      const clock = performance.now();
      while (media.currentTime - start < 4.5 && performance.now() - clock < 8000) {
        await new Promise(resolve => setTimeout(resolve, 50));
      }
      return (media.currentTime - start) / ((performance.now() - clock) / 1000);
    });
    assert.ok(actualRate > 1.25 && actualRate < 1.75, `Expected actual 1.5× playback, observed ${actualRate}`);
  }
  async function watchSunday() {
    const video = page.locator('#watch video');
    if (!await video.count()) return;
    await page.locator('.watch-link').click();
    await video.scrollIntoViewIfNeeded();
    assert.ok(await video.evaluate(v => v.paused && v.controls && v.playsInline));
    const speed = page.getByRole('combobox', { name: 'Video speed' });
    assert.ok(await speed.isVisible());
    assert.equal(await speed.inputValue(), '1');
    await speed.selectOption('1.5');
    assert.ok(await video.evaluate(v => v.paused && v.playbackRate === 1.5));
    await video.focus();
    await page.keyboard.press('Space');
    await page.waitForFunction(() => {
      const v = document.querySelector('#watch video');
      return v.currentTime > 0.2 && v.videoWidth && v.textTracks[0]?.cues?.length;
    }, null, { timeout: 15000 });
    await checkPlaybackSpeed(video);
    for (const value of ['0.5', '0.75', '1', '1.25', '1.75', '2']) {
      await speed.selectOption(value);
      assert.equal(await video.evaluate(v => v.playbackRate), Number(value));
    }
    await video.evaluate(v => { v.pause(); v.playbackRate = 1.5; });
    await page.waitForFunction(() => document.querySelector('#video-speed').value === '1.5');
    await page.reload();
    assert.equal(await speed.inputValue(), '1.5');
    assert.ok(await video.evaluate(v => v.paused && v.playbackRate === 1.5));
    await speed.selectOption('1');
    await page.locator('#watch').screenshot({ path: path.join(ARTIFACTS, `watch-${page.viewportSize().width}.png`) });
  }
  page.on('pageerror', error => errors.push(error.message));
  try {
    await page.goto(TARGET_URL);
    await page.getByRole('heading', { name: 'Early signals. Useful details.' }).waitFor();
    const operationalStatus = /launch checklist|launch preview|private producer|pending approval|coming soon/i;
    assert.doesNotMatch(await page.locator('footer').innerText(), operationalStatus);
    await page.evaluate(() => document.fonts.ready);
    assert.ok(await page.evaluate(() => [...document.fonts].some(font => font.family.includes('Pixelify Sans') && font.status === 'loaded')));
    await page.screenshot({ path: path.join(ARTIFACTS, 'home-desktop.png'), fullPage: true });
    await watchSunday();
    await page.locator('.archive').getByRole('link', { name: /October 29, 2026/ }).click();
    await page.getByRole('search', { name: 'Search this episode', exact: true }).waitFor({ timeout: 5000 });
    const episodeSearch = page.getByRole('searchbox', { name: 'Search this episode', exact: true });
    const originalText = await page.locator('.stories').textContent();
    const originalLinks = await page.locator('.stories a').evaluateAll(links => links.map(a => a.getAttribute('href')));
    const filterPlacement = await page.locator('[data-filter]').evaluate(form => form.nextElementSibling.id);
    assert.equal(filterPlacement, 'episode-stories', 'Episode search belongs immediately above story contents');
    const searchRequests = [];
    page.on('request', request => {
      if (['fetch', 'xhr'].includes(request.resourceType())) searchRequests.push(request.url());
    });
    await episodeSearch.fill('MEMORY redox');
    assert.equal(await page.locator('.story:visible').count(), 1);
    assert.match(await page.locator('.story:visible h2').innerText(), /Redox/);
    assert.ok(await page.locator('.story:visible mark[data-episode-match]').count() >= 2);
    assert.equal(await page.getByRole('status').innerText(), '1 of 20 stories');
    await page.locator('[data-filter]').scrollIntoViewIfNeeded();
    await page.screenshot({ path: path.join(ARTIFACTS, 'episode-search-desktop.png'), fullPage: true });
    await episodeSearch.press('Escape');
    assert.equal(await episodeSearch.inputValue(), '');
    assert.equal(await page.locator('.story:visible').count(), 20);
    assert.equal(await page.locator('mark[data-episode-match]').count(), 0);
    assert.equal(await page.locator('.stories').textContent(), originalText);
    assert.deepEqual(await page.locator('.stories a').evaluateAll(links => links.map(a => a.getAttribute('href'))), originalLinks);
    await episodeSearch.fill('BooBench');
    assert.equal(await page.locator('.story:visible').count(), 1);
    assert.match(await page.locator('.story:visible h2 mark').innerText(), /Boo Bench/i);
    await episodeSearch.fill('not-a-real-topic-unique-20393');
    assert.equal(await page.locator('.story:visible').count(), 0);
    await page.getByRole('button', { name: 'Reset', exact: true }).click();
    await page.getByLabel('Topic', { exact: true }).selectOption('Systems & infrastructure');
    await episodeSearch.fill('redox');
    assert.equal(await page.locator('.story:visible').count(), 1);
    await page.getByRole('button', { name: 'Reset', exact: true }).click();
    await episodeSearch.fill('<img src=x onerror=alert(1)>');
    assert.equal(await page.locator('.story:visible').count(), 0);
    assert.equal(await page.locator('img[src="x"]').count(), 0);
    await page.getByRole('button', { name: 'Reset', exact: true }).click();
    assert.deepEqual(searchRequests, [], 'In-episode search must not fetch or send the query');
    assert.ok(page.url().includes('/2026/10/29/'));
    await page.goto(new URL('2026/10/29/#3', TARGET_URL).href);
    await page.waitForFunction(() => { const el=document.getElementById('3'); return el && el.getBoundingClientRect().top >= 0 && el.getBoundingClientRect().top < 100; });
    assert.match(await page.locator('.story:target h2').innerText(), /Redox/);
    assert.equal(await page.getByText('Why picked', { exact: true }).count(), 20);
    await page.reload();
    assert.match(await page.locator('.story:target h2').innerText(), /Redox/);
    assert.doesNotMatch(await page.locator('footer').innerText(), operationalStatus);
    await episodeSearch.fill('BooBench');
    await page.getByText('Jump to a story', { exact: false }).click();
    await page.getByRole('link', { name: /03Redox|03 Redox/ }).click();
    assert.equal(await page.locator('.story:visible').count(), 20, 'A same-fragment link must recover a filtered-out story');
    assert.match(await page.locator('.story:target h2').innerText(), /Redox/);
    await page.getByText('Jump to a story', { exact: false }).click();
    assert.equal(await page.locator('.story:visible').count(), 20);
    assert.match(await page.locator('.story').first().innerText(), /Odysseys/);
    assert.match(await page.locator('.story').last().innerText(), /Boo ?Bench/);
    const player = page.locator('audio');
    await page.waitForFunction(() => Number.isFinite(document.querySelector('audio')?.duration));
    const duration = await player.evaluate(element => element.duration);
    assert.ok(duration > 400 && duration < 660);
    await page.emulateMedia({ reducedMotion: 'no-preference' });
    const speed = page.getByRole('combobox', { name: 'Playback speed' });
    await speed.focus();
    assert.ok(await speed.evaluate(el => el === document.activeElement));
    // macOS native popup menus are outside Playwright's keyboard event target.
    await speed.selectOption('1.5');
    assert.equal(await player.evaluate(a => a.playbackRate), 1.5);
    await page.getByRole('button', { name: 'Play episode', exact: true }).press('Space');
    await page.waitForFunction(() => { const audio = document.querySelector('audio'); return !audio.paused && audio.currentTime > 0; });
    await checkPlaybackSpeed(player);
    for (const value of ['0.75', '1', '1.25', '1.75', '2', '1.5']) {
      await speed.selectOption(value);
      assert.equal(await player.evaluate(a => a.playbackRate), Number(value));
    }
    const rotation = await page.locator('.reel').first().evaluate(el => getComputedStyle(el).transform);
    const started = await player.evaluate(a => a.currentTime);
    await page.waitForFunction(t => document.querySelector('audio').currentTime > t + .5, started);
    assert.notEqual(await page.locator('.reel').first().evaluate(el => getComputedStyle(el).transform), rotation);
    const seek = page.getByRole('slider', { name: 'Seek through episode' });
    await seek.press('Home');
    for (let i = 0; i < 6; i++) await seek.press('ArrowRight');
    await page.waitForFunction(() => document.querySelector('audio').currentTime > 5);
    await page.getByRole('button', { name: 'Pause episode', exact: true }).press('Space');
    assert.ok(await player.evaluate(element => element.paused));
    // Wait for the pause event to update the UI and WebKit's final media clock.
    await page.waitForFunction(() => document.querySelector('[data-play]').getAttribute('aria-label') === 'Play episode' && document.querySelector('.cassette').style.getPropertyValue('--rotation') === `${(document.querySelector('audio').currentTime * 300) % 360}deg`);
    const pausedRotation = await page.locator('.reel').first().evaluate(el => getComputedStyle(el).transform);
    await page.evaluate(() => new Promise(resolve => { let frames = 0; const tick = () => ++frames === 8 ? resolve() : requestAnimationFrame(tick); requestAnimationFrame(tick); }));
    assert.equal(await page.locator('.reel').first().evaluate(el => getComputedStyle(el).transform), pausedRotation);

    await page.getByRole('button', { name: 'Mute', exact: true }).click();
    assert.ok(await player.evaluate(element => element.muted));
    await page.getByRole('button', { name: 'Unmute', exact: true }).click();
    assert.ok(await player.evaluate(element => !element.muted));
    const volume = page.getByRole('slider', { name: 'Volume', exact: true });
    await volume.press('End');
    assert.equal(await player.evaluate(element => element.volume), 1);
    await volume.press('ArrowLeft');
    assert.ok(await player.evaluate(element => element.volume < 1));
    await page.getByRole('button', { name: 'Restart episode', exact: true }).click();
    assert.equal(await player.evaluate(element => element.currentTime), 0);
    await page.emulateMedia({ reducedMotion: 'reduce' });
    // Playback-driven motion matches Kitchen, including Reduce Motion devices.
    await page.reload();
    assert.equal(await speed.inputValue(), '1.5');
    assert.equal(await player.evaluate(a => a.playbackRate), 1.5);
    await page.getByRole('button', { name: 'Play episode', exact: true }).click();
    await page.waitForFunction(() => document.querySelector('audio').currentTime > 1);
    const reducedRotation = await page.locator('.reel').first().evaluate(el => getComputedStyle(el).transform);
    const reducedTime = await player.evaluate(a => a.currentTime);
    await page.waitForFunction(t => document.querySelector('audio').currentTime > t + .15, reducedTime);
    assert.notEqual(await page.locator('.reel').first().evaluate(el => getComputedStyle(el).transform), reducedRotation);
    await page.getByRole('button', { name: 'Pause episode', exact: true }).click();
    await page.locator('.listen').screenshot({ path: path.join(ARTIFACTS, 'cassette-desktop.png') });
    await page.locator('.story').first().getByText('Dated signal snapshots').click();
    await page.locator('.story').first().getByRole('heading', { name: 'Our snapshot' }).waitFor();
    assert.match(await page.locator('.story').first().innerText(), /143 likes/);
    assert.equal(await page.locator('.story').first().locator('.sources a').first().getAttribute('href'), 'https://odysseysbench.com/v2');
    await episodeSearch.fill('BooBench');
    assert.equal(await page.locator('.story:visible').count(), 1);
    assert.ok(await page.locator('.story:visible mark[data-episode-match]').count() > 0);
    assert.equal(await page.getByRole('status').innerText(), '1 of 20 stories');
    await page.getByRole('link', { name: 'Permalink to story 20' }).click();
    const permalink = page.url();
    await page.reload();
    assert.equal(page.url(), permalink);
    assert.equal(await page.locator('.story:visible').count(), 20);
    assert.equal(await page.locator('.story:target h2').count(), 1);
    const legacyId = await page.locator('.story').nth(2).getAttribute('data-story-id');
    await page.goto(new URL('episodes/2026-10-29/#' + legacyId, TARGET_URL).href);
    assert.match(await page.locator('.story:has(.legacy-anchor:target) h2').innerText(), /Redox/);
    await page.goto(permalink);
    await episodeSearch.fill('not-a-real-topic-unique-20393');
    assert.equal(await page.locator('.story:visible').count(), 0);
    await page.getByText('No stories match. Try another search or reset the filters.').waitFor();
    await page.getByRole('button', { name: 'Reset', exact: true }).click();
    assert.equal(await page.locator('.story:visible').count(), 20);
    await page.getByLabel('Topic', { exact: true }).selectOption('Local AI');
    assert.equal(await page.locator('.story:visible').count(), 2);
    await page.getByRole('button', { name: 'Reset', exact: true }).click();
    await page.getByRole('link', { name: 'Story data' }).click();
    await page.waitForURL('**/data/2026-10-29.json');
    const record = JSON.parse(await page.locator('body').innerText());
    assert.equal(record.stories.length, 20);
    assert.equal(record.audio.embedded_chapters, 23);
    assert.match(new URL(record.audio.url).pathname, /^\/audio\/trending-not-peak-2026-10-29-[^/]+\.mp3$/);
    assert.ok(Math.abs(record.audio.duration_seconds - duration) < 0.1);
    assert.equal(record.stories[0].observations[0].community.score, 143);
    assert.equal(record.production, undefined);
    await page.goto(permalink.split('#')[0]);
    const downloadReady = page.waitForEvent('download');
    await page.getByRole('link', { name: 'Download the MP3' }).click();
    const download = await downloadReady;
    const mp3Path = path.join(ARTIFACTS, download.suggestedFilename());
    await download.saveAs(mp3Path);
    const mp3 = fs.readFileSync(mp3Path);
    assert.equal(mp3.length, record.audio.bytes);
    assert.equal(createHash('sha256').update(mp3).digest('hex'), record.audio.sha256);
    await page.getByRole('link', { name: 'Transcript', exact: false }).click();
    await page.waitForURL('**/transcripts/2026-10-29.txt');
    const transcript = await page.locator('body').innerText();
    assert.match(transcript, /Boo ?Bench/);
    assert.ok(transcript.trim().endsWith('trending not peak dot com.'));
    assert.ok(transcript.indexOf(record.stories[9].script) < transcript.indexOf(record.interlude.script));
    assert.ok(transcript.indexOf(record.interlude.script) < transcript.indexOf(record.stories[10].script));
    assert.doesNotMatch(transcript, /synthetic narration/);
    for (const width of [320, 390, 768]) {
      await page.setViewportSize({ width, height: 844 });
      await page.goto(TARGET_URL);
      assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth));
      await page.screenshot({ path: path.join(ARTIFACTS, `home-${width}.png`), fullPage: true });
      if (width === 390) await watchSunday();
      await page.locator('.archive').getByRole('link', { name: /October 29, 2026/ }).click();
      assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth));
      await page.getByRole('button', { name: 'Play episode', exact: true }).click();
      await page.waitForFunction(() => !document.querySelector('audio').paused);
      await page.getByRole('button', { name: 'Pause episode', exact: true }).click();
      await page.locator('.listen').screenshot({ path: path.join(ARTIFACTS, `cassette-${width}.png`) });
      await episodeSearch.fill('BooBench');
      assert.equal(await page.locator('.story:visible').count(), 1);
      assert.ok(await page.locator('.story:visible mark[data-episode-match]').count() > 0);
      await page.locator('[data-filter]').scrollIntoViewIfNeeded();
      assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth));
      await page.locator('.story:visible').getByText('Dated signal snapshots').click();
      await page.locator('.story:visible').getByRole('heading', { name: 'Our snapshot' }).waitFor();
      await page.screenshot({ path: path.join(ARTIFACTS, `story-${width}.png`), fullPage: true });
    }
    const direct = await browser.newPage({ viewport: { width: 390, height: 844 } });
    await direct.goto(new URL('2026/10/29#3', TARGET_URL).href);
    await direct.evaluate(() => document.fonts.ready);
    await direct.waitForFunction(() => { const el = document.getElementById('3'); return el && el.getBoundingClientRect().top >= 0 && el.getBoundingClientRect().top < 100; });
    assert.match(await direct.locator('.story:target h2').innerText(), /Redox/);
    await direct.screenshot({ path: path.join(ARTIFACTS, 'direct-story-3.png') });
    await direct.close();
    const fallback = await browser.newPage({ javaScriptEnabled: false });
    await fallback.goto(TARGET_URL);
    if (await fallback.locator('#watch').count()) {
      assert.ok(await fallback.locator('#watch video[controls]').isVisible());
      assert.ok(await fallback.locator('#video-speed').isHidden());
    }
    await fallback.goto(new URL('2026/10/29/', TARGET_URL).href);
    assert.ok(await fallback.locator('audio[controls]').isVisible());
    assert.ok(await fallback.locator('.cassette').isHidden());
    assert.ok(await fallback.locator('[data-filter]').isHidden());
    assert.equal(await fallback.locator('.story:visible').count(), 20);
    await fallback.close();
    const failed = await browser.newPage();
    await failed.route('**/*.mp3', route => route.abort('failed'));
    await failed.goto(new URL('2026/10/29/', TARGET_URL).href);
    await failed.getByRole('alert').waitFor();
    assert.match(await failed.getByRole('alert').innerText(), /could not load/);
    assert.ok(await failed.getByRole('link', { name: 'Download the MP3' }).isVisible());
    await failed.close();
    const logo = await browser.newPage({ viewport: { width: 256, height: 256 } });
    await logo.goto(new URL('assets/mark.svg', TARGET_URL).href);
    await logo.screenshot({ path: path.join(ARTIFACTS, 'logo-256.png') });
    await logo.setViewportSize({ width: 32, height: 32 });
    await logo.screenshot({ path: path.join(ARTIFACTS, 'logo-32.png') });
    await logo.close();
    assert.deepEqual(errors, []);
    const result = { result: 'passed', url: TARGET_URL, stories: record.stories.length,
      episodeSearch: ['directly-above-stories', 'multiword-case-insensitive', 'text-node-highlights', 'punctuation-insensitive-project-names', 'no-query-fetch', 'escape-reset', 'original-text-and-links-restored', 'category-combination', 'safe-query-text', 'mobile-highlights', 'no-js-stories-visible'],
      views: [1380, 320, 390, 768], audio_seconds: duration, checks: ['cassette-volume-mute-restart', 'automatic-reel-motion', 'speed-focus-and-persistence', 'playback-motion-with-reduced-motion', 'no-js-audio-fallback', 'audio-error-feedback', 'public-footer-copy', 'pixel-font', 'calendar-route', 'direct-story-three', 'legacy-route-hash', 'same-fragment-filter-recovery', 'visible-selection-notes', 'home-to-edition', 'audio-keyboard-play-seek-pause', 'source-provenance', 'search', 'category', 'empty-reset', 'permalink-reload', 'public-json', 'mp3-download-hash', 'transcript-midpoint-credit', 'mobile-overflow'], errors };
    fs.writeFileSync(path.join(ARTIFACTS, 'journey.json'), JSON.stringify(result, null, 2));
    console.log(JSON.stringify(result));
  } catch (error) {
    await page.screenshot({ path: path.join(ARTIFACTS, 'failure.png'), fullPage: true });
    throw error;
  } finally {
    await browser.close();
  }
})().catch(error => { console.error(error); process.exitCode = 1; });
