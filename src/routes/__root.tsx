import { createRootRoute, HeadContent, Outlet, Scripts } from "@tanstack/react-router";
import appCss from "../styles.css?url";
import { useEffect } from "react";

function ClickSound() {
  useEffect(() => {
    const audio = new Audio(`${import.meta.env.BASE_URL}click.mp3`);
    audio.preload = "auto";

    const handleClick = (event: MouseEvent) => {
      const target = event.target;
      if (!(target instanceof Element)) return;

      const button = target.closest(
        'button, [role="button"], input[type="button"], input[type="submit"], input[type="reset"]',
      );

      if (!button) return;
      if (button.matches(":disabled") || button.getAttribute("aria-disabled") === "true") return;

      const sound = audio.cloneNode(true) as HTMLAudioElement;
      sound.volume = audio.volume;
      sound.play().catch(() => {});
    };

    document.addEventListener("click", handleClick, true);
    return () => document.removeEventListener("click", handleClick, true);
  }, []);

  return null;
}

const THEME_BOOT = `try{if(localStorage.getItem("uac-theme")==="light")document.documentElement.classList.add("light")}catch(e){}`;

export const Route = createRootRoute({
  head: () => ({
    meta: [
      { charSet: "utf-8" },
      { name: "viewport", content: "width=device-width, initial-scale=1, viewport-fit=cover" },
      { title: "thisisummam" },
      {
        name: "description",
        content:
          "Change audio playback speed from -5.0x to +5.0x and download as MP3, WAV, or OGG. Runs in the browser, including offline.",
      },
      { name: "theme-color", content: "#000000" },
    ],
    links: [
      { rel: "icon", type: "image/svg+xml", href: "/audioplaybackspeed/favicon.svg" },
      { rel: "stylesheet", href: appCss },
    ],
  }),
  component: () => (
    <html lang="en" suppressHydrationWarning>
      <head>
        <script dangerouslySetInnerHTML={{ __html: THEME_BOOT }} />
        <HeadContent />
      </head>
      <body>
        <ClickSound />
        <Outlet />
        <Scripts />
      </body>
    </html>
  ),
});
