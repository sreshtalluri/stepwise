import next from "./.open-next/worker.js";
import { SAMPLE_FILM, sampleResponse } from "./lib/sampleVideo.ts";
export * from "./.open-next/worker.js";

export default {
  fetch(request, env, ctx) {
    if (new URL(request.url).pathname === SAMPLE_FILM &&
        (request.method === "GET" || request.method === "HEAD")) {
      return sampleResponse(request, env.ASSETS);
    }
    return next.fetch(request, env, ctx);
  }
};
