function silenceBrowserAudio() {
  const connect = AudioNode.prototype.connect;
  const disconnect = AudioNode.prototype.disconnect;
  const outputs = new WeakMap();

  AudioNode.prototype.connect = function (destination, ...ports) {
    const context = this.context;
    if (!(context instanceof AudioContext) || destination !== context.destination) {
      return connect.call(this, destination, ...ports);
    }

    let output = outputs.get(context);
    if (!output) {
      // Keep the real-time graph rendering and silence only the speaker feed.
      output = context.createGain();
      output.gain.value = 0;
      connect.call(output, destination);
      outputs.set(context, output);
    }
    connect.call(this, output, ...ports);
    return destination;
  };

  AudioNode.prototype.disconnect = function (...args) {
    const output = outputs.get(this.context);
    if (output && args[0] === this.context.destination) args[0] = output;
    return disconnect.apply(this, args);
  };

  const media = HTMLMediaElement.prototype;
  const volume = Object.getOwnPropertyDescriptor(media, "volume");
  const play = media.play;
  const silence = (element) => {
    volume.set.call(element, 0);
    if (volume.get.call(element) !== 0) {
      element.muted = true;
      throw new Error("This browser cannot silence media without changing native mute behavior.");
    }
  };

  // Lock output volume independently of the app's muted state and playback rate.
  Object.defineProperty(media, "volume", {
    ...volume,
    set() { silence(this); },
  });
  media.play = function () {
    silence(this);
    return play.call(this);
  };

  // Parser-created and inserted elements can autoplay without calling play().
  const silenceMediaIn = (node) => {
    if (node instanceof HTMLMediaElement) silence(node);
    node.querySelectorAll?.("audio, video").forEach(silence);
  };
  new MutationObserver((records) => {
    for (const { addedNodes } of records) {
      for (const node of addedNodes) silenceMediaIn(node);
    }
  }).observe(document, { childList: true, subtree: true });
  silenceMediaIn(document);
  document.addEventListener("loadstart", (event) => {
    if (event.target instanceof HTMLMediaElement) silence(event.target);
  }, true);
}

export async function installSilentAudio(context, instrument) {
  // A deployment smoke test should not count as a learner session.
  await context.addInitScript(() => {
    Object.defineProperty(navigator, "doNotTrack", { configurable: true, value: "1" });
  });
  await context.route(/^https:\/\/[^/]*\.sentry\.io\//, route => route.fulfill({ status: 200, body: "{}" }));
  // Install probes outside the output wrapper so they can identify the original
  // connections to the destination and measure the signals before the zero gain.
  const probeScript = instrument ? `(${instrument})();` : "";
  await context.addInitScript(`(${silenceBrowserAudio})();\n${probeScript}`);
}
