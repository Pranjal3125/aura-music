// Run the fixture in the same browsing context that hosts the real YouTube API.
window.YT = {
  Player: class {
    constructor(target, { videoId, events }) {
      const durations = { jOF8gqpoPgs: 222, '3_g2un5M350': 231, NJAv_7lHUIU: 269, fsiPzT50ZiM: 262 };
      this.frame = document.createElement('iframe');
      this.frame.title = 'YouTube test player';
      target.replaceWith(this.frame);
      this.audio = new Audio('/mock-audio.wav?duration=' + durations[videoId]);
      this.state = -1;
      const update = state => {
        this.state = state;
        events.onStateChange({ data: state, target: this });
      };
      this.audio.onplaying = () => update(1);
      this.audio.onpause = () => { if (!this.audio.ended) update(2); };
      this.audio.onended = () => update(0);
      setTimeout(() => events.onReady({ target: this }), 15);
    }
    playVideo() { void this.audio.play().catch(() => {}); }
    pauseVideo() { this.audio.pause(); }
    seekTo(seconds) { this.audio.currentTime = seconds; }
    setVolume(percent) { this.audio.volume = percent / 100; }
    mute() { this.audio.muted = true; }
    unMute() { this.audio.muted = false; }
    getCurrentTime() { return this.audio.currentTime; }
    getDuration() { return this.audio.duration; }
    getPlayerState() { return this.state; }
    destroy() {
      this.audio.onplaying = this.audio.onpause = this.audio.onended = null;
      this.audio.pause();
      this.audio.removeAttribute('src');
      this.audio.load();
      this.frame.remove();
    }
  },
};
