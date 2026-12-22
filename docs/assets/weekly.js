for (const player of document.querySelectorAll('.weekly-player')) {
  const video = player.querySelector('video');
  const speed = player.querySelector('#video-speed');
  const key = 'tnp-video-playback-rate';
  const hasRate = rate => Array.from(speed.options).some(option => option.value === rate);

  try {
    const saved = localStorage.getItem(key);
    if (hasRate(saved)) speed.value = saved;
  } catch (error) { console.debug('Video preference unavailable', error.name); }

  function applySpeed() {
    video.defaultPlaybackRate = Number(speed.value);
    video.playbackRate = video.defaultPlaybackRate;
  }

  applySpeed();
  speed.addEventListener('change', applySpeed);
  video.addEventListener('ratechange', () => {
    // The browser's own speed menu can offer other rates.
    const rate = String(video.playbackRate);
    if (!hasRate(rate)) speed.add(new Option(rate + '×', rate));
    speed.value = rate;
    try {
      localStorage.setItem(key, rate);
    } catch (error) { console.debug('Video preference unavailable', error.name); }
  });
  speed.closest('label').hidden = false;
}
