"use client";

import { useEffect } from "react";
import { toast } from "sonner";

import {
  getRateLimitedUntil,
  subscribeRateLimit,
} from "@/lib/soundcloud-rate-limit";

const TOAST_ID = "soundcloud-rate-limit";

/** Shows a countdown toast while SoundCloud requests are paused by a 429. */
export function SoundCloudRateLimitListener() {
  useEffect(() => {
    let timer: ReturnType<typeof setInterval> | undefined;

    function render() {
      const remainingS = Math.ceil((getRateLimitedUntil() - Date.now()) / 1000);
      if (remainingS <= 0) {
        toast.dismiss(TOAST_ID);
        clearInterval(timer);
        timer = undefined;
        return;
      }
      toast.warning("SoundCloud rate limit reached", {
        id: TOAST_ID,
        description: `Resuming in ${remainingS}s…`,
        duration: Infinity,
      });
    }

    const unsubscribe = subscribeRateLimit(() => {
      render();
      timer ??= setInterval(render, 1000);
    });
    return () => {
      unsubscribe();
      clearInterval(timer);
    };
  }, []);

  return null;
}
